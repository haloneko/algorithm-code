use std::{
    env, fs,
    io::{self, Read, Seek, Write},
    mem,
    path::{Path, PathBuf},
    process::{Command, ExitStatus, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

#[cfg(unix)]
use crate::editor::process::stop_process_group;
use crate::editor::{
    process::{hidden_command, stop_child},
    toolchain::{find_cpp, find_python},
    EditorLanguage, MAX_SOURCE_BYTES,
};
use serde::Serialize;
use tauri::{ipc::Channel, State};

mod cpp_fault;

const MAX_INPUT_BYTES: usize = 256 * 1024;
const MAX_OUTPUT_BYTES: usize = 256 * 1024;
const COMPILE_TIMEOUT: Duration = Duration::from_secs(15);
const RUN_TIMEOUT: Duration = Duration::from_secs(5);
const INTERACTIVE_RUN_TIMEOUT: Duration = Duration::from_secs(300);
static RUNNING: Mutex<()> = Mutex::new(());
// Capture this before queuing a batch so even a stop during startup takes effect.
static SAMPLE_CANCELLATIONS: AtomicU64 = AtomicU64::new(0);

struct CppRunCache {
    _directory: tempfile::TempDir,
    compiler: PathBuf,
    source: String,
    binary: PathBuf,
}

// Switching between the terminal and CPH should keep both build variants warm.
static CPP_RUN_CACHE: Mutex<[Option<CppRunCache>; 2]> = Mutex::new([None, None]);

fn cached_cpp_binary(compiler: &Path, source: &str, capture_faults: bool) -> Option<PathBuf> {
    let cache = CPP_RUN_CACHE.lock().ok()?;
    let cached = cache[usize::from(capture_faults)].as_ref()?;
    (cached.compiler == compiler && cached.source == source && cached.binary.is_file())
        .then(|| cached.binary.clone())
}

fn remember_cpp_binary(
    compiler: &Path,
    source: &str,
    binary: &Path,
    capture_faults: bool,
) -> Option<PathBuf> {
    let directory = tempfile::tempdir().ok()?;
    let cached_binary = directory.path().join(binary.file_name()?);
    fs::copy(binary, &cached_binary).ok()?;
    let mut cache = CPP_RUN_CACHE.lock().ok()?;
    cache[usize::from(capture_faults)] = Some(CppRunCache {
        _directory: directory,
        compiler: compiler.to_path_buf(),
        source: source.to_owned(),
        binary: cached_binary.clone(),
    });
    Some(cached_binary)
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum RunStatus {
    Success,
    CompileError,
    RuntimeError,
    CompileTimeout,
    RuntimeTimeout,
    OutputLimit,
    Stopped,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunResult {
    status: RunStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    fault_line: Option<u32>,
    stdout: String,
    stderr: String,
    duration_ms: u64,
    exit_code: Option<i32>,
}

#[derive(Debug, Serialize)]
pub(crate) struct RunError {
    pub(crate) code: &'static str,
    pub(crate) message: String,
}

impl RunError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl From<io::Error> for RunError {
    fn from(error: io::Error) -> Self {
        Self::new("run_failed", error.to_string())
    }
}

type Result<T> = std::result::Result<T, RunError>;

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum InteractiveRunEvent {
    Ready,
    Output { stream: &'static str, text: String },
    Finished { result: RunResult },
    Failed { error: RunError },
}

#[derive(Default)]
pub(crate) struct InteractiveRunState {
    next_id: AtomicU64,
    current: Mutex<Option<Arc<InteractiveRunSession>>>,
}

struct InteractiveRunSession {
    id: u64,
    input: Mutex<Option<ProgramInput>>,
    cancelled: AtomicBool,
}

struct ProgramInput {
    sender: mpsc::Sender<String>,
    bytes: usize,
}

impl ProgramInput {
    fn start(mut writer: impl Write + Send + 'static) -> Self {
        let (sender, receiver) = mpsc::channel::<String>();
        // A full pipe must never hold the session lock or block the UI. Dropping
        // the sole sender delivers EOF after the queued input has been written.
        thread::spawn(move || {
            for text in receiver {
                if writer.write_all(text.as_bytes()).is_err() || writer.flush().is_err() {
                    break;
                }
            }
        });
        Self { sender, bytes: 0 }
    }

    fn enqueue(&mut self, text: String) -> Result<()> {
        if text.is_empty() {
            return Ok(());
        }
        let size = text.len();
        if size > MAX_INPUT_BYTES - self.bytes {
            return Err(RunError::new("input_too_large", "Input exceeds 256 KiB"));
        }
        self.sender
            .send(text)
            .map_err(|_| RunError::new("run_not_ready", "Program input is closed"))?;
        self.bytes += size;
        Ok(())
    }
}

impl InteractiveRunState {
    fn session(&self, id: u64) -> Result<Arc<InteractiveRunSession>> {
        self.current
            .lock()
            .expect("run state lock")
            .as_ref()
            .filter(|session| session.id == id)
            .cloned()
            .ok_or_else(|| RunError::new("run_not_found", "The program is no longer running"))
    }

    pub(crate) fn cancel_all(&self) {
        stop_samples();
        if let Ok(current) = self.current.lock() {
            if let Some(session) = current.as_ref() {
                session.cancelled.store(true, Ordering::SeqCst);
            }
        }
    }
}

fn check_desktop() -> Result<()> {
    if !cfg!(desktop) {
        return Err(RunError::new(
            "tool_unavailable",
            "Running code is available on desktop",
        ));
    }
    Ok(())
}

fn run_lock() -> Result<std::sync::MutexGuard<'static, ()>> {
    RUNNING
        .try_lock()
        .map_err(|_| RunError::new("run_busy", "Another program is already running"))
}

#[tauri::command]
pub(crate) async fn run_samples(
    language: EditorLanguage,
    source: String,
    source_path: Option<PathBuf>,
    python_imports: Option<String>,
    inputs: Vec<String>,
    on_result: Channel<Option<RunResult>>,
) -> Result<()> {
    check_desktop()?;
    let generation = SAMPLE_CANCELLATIONS.load(Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        let _running = run_lock()?;
        let send = |result| {
            on_result
                .send(result)
                .map_err(|error| RunError::new("run_failed", error.to_string()))
        };
        run_batch(
            language,
            &source,
            source_path.as_deref(),
            python_imports.as_deref(),
            &inputs,
            || SAMPLE_CANCELLATIONS.load(Ordering::SeqCst) != generation,
            |result| send(Some(result)),
        )?;
        send(None)
    })
    .await
    .map_err(|error| RunError::new("run_failed", error.to_string()))?
}

#[tauri::command]
pub(crate) fn stop_samples() {
    SAMPLE_CANCELLATIONS.fetch_add(1, Ordering::SeqCst);
}

#[tauri::command]
pub(crate) async fn interactive_run_start(
    state: State<'_, Arc<InteractiveRunState>>,
    language: EditorLanguage,
    source: String,
    source_path: Option<PathBuf>,
    on_event: Channel<InteractiveRunEvent>,
) -> Result<u64> {
    check_desktop()?;
    validate_sizes(&source, "")?;
    let session = Arc::new(InteractiveRunSession {
        id: state.next_id.fetch_add(1, Ordering::Relaxed) + 1,
        input: Mutex::new(None),
        cancelled: AtomicBool::new(false),
    });
    {
        let mut current = state.current.lock().expect("run state lock");
        if current.is_some() {
            return Err(RunError::new(
                "run_busy",
                "Another program is already running",
            ));
        }
        *current = Some(Arc::clone(&session));
    }
    let manager = Arc::clone(state.inner());
    let id = session.id;
    tauri::async_runtime::spawn_blocking(move || {
        let result = run_lock().and_then(|_guard| {
            run_interactive_draft(
                language,
                &source,
                source_path.as_deref(),
                &session,
                &on_event,
            )
        });
        match result {
            Ok(result) => {
                let _ = on_event.send(InteractiveRunEvent::Finished { result });
            }
            Err(error) => {
                let _ = on_event.send(InteractiveRunEvent::Failed { error });
            }
        }
        let mut current = manager.current.lock().expect("run state lock");
        if current.as_ref().is_some_and(|active| active.id == id) {
            *current = None;
        }
    });
    Ok(id)
}

#[tauri::command]
pub(crate) fn interactive_run_input(
    state: State<'_, Arc<InteractiveRunState>>,
    session_id: u64,
    text: String,
) -> Result<()> {
    state
        .session(session_id)?
        .input
        .lock()
        .expect("run input lock")
        .as_mut()
        .ok_or_else(|| RunError::new("run_not_ready", "Program input is not ready"))?
        .enqueue(text)
}

#[tauri::command]
pub(crate) fn interactive_run_close_input(
    state: State<'_, Arc<InteractiveRunState>>,
    session_id: u64,
) -> Result<()> {
    let session = state.session(session_id)?;
    session.input.lock().expect("run input lock").take();
    Ok(())
}

#[tauri::command]
pub(crate) fn interactive_run_stop(
    state: State<'_, Arc<InteractiveRunState>>,
    session_id: u64,
) -> Result<()> {
    let session = state.session(session_id)?;
    session.cancelled.store(true, Ordering::SeqCst);
    Ok(())
}

fn validate_sizes(source: &str, input: &str) -> Result<()> {
    if source.len() > MAX_SOURCE_BYTES {
        return Err(RunError::new(
            "source_too_large",
            "Local runs accept up to 256 KiB of source",
        ));
    }
    if input.len() > MAX_INPUT_BYTES {
        return Err(RunError::new(
            "input_too_large",
            "Local runs accept up to 256 KiB of input",
        ));
    }
    Ok(())
}

pub(crate) fn verify_run_fixture(
    language: EditorLanguage,
    source: &str,
    input: &str,
    expected: &str,
) -> Result<()> {
    let _running = run_lock()?;
    let result = run_draft(language, source, input)?;
    let failure = match result.status {
        RunStatus::Success if result.stdout.trim() == expected => return Ok(()),
        RunStatus::Success => "The sample returned an unexpected result.",
        RunStatus::CompileError => "The sample did not compile.",
        RunStatus::RuntimeError => "The sample exited with an error.",
        RunStatus::CompileTimeout => "The compiler did not finish in time.",
        RunStatus::RuntimeTimeout => "The sample did not finish in time.",
        RunStatus::OutputLimit => "The sample exceeded the output limit.",
        RunStatus::Stopped => "The sample was stopped.",
    };
    let output = preferred_output(&result.stderr, &result.stdout);
    let message = if output.is_empty() {
        failure.into()
    } else {
        format!("{failure}\n{output}")
    };
    Err(RunError::new("run_failed", message))
}

pub(crate) fn check_cpp_syntax(command: &mut Command, source: &str) -> Option<(bool, String)> {
    let directory = tempfile::tempdir().ok()?;
    let result = run_process(
        command,
        directory.path(),
        source,
        Duration::from_secs(8),
        || false,
    )
    .ok()?;
    if let ProcessFinish::Exited(status) = result.finish {
        Some((
            status.success(),
            String::from_utf8_lossy(&result.stderr).into_owned(),
        ))
    } else {
        None
    }
}

pub(crate) fn probe_editor_tool(
    executable: &Path,
    arguments: &[&str],
) -> std::result::Result<String, String> {
    let mut command = hidden_command(executable);
    command.args(arguments).env("LC_ALL", "C");
    run_editor_tool(&mut command, Duration::from_secs(3))
}

pub(crate) fn run_editor_tool(
    command: &mut Command,
    timeout: Duration,
) -> std::result::Result<String, String> {
    let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
    let result = run_process(command, directory.path(), "", timeout, || false)
        .map_err(|error| error.to_string())?;
    let stdout = String::from_utf8_lossy(&result.stdout);
    let stderr = String::from_utf8_lossy(&result.stderr);
    match result.finish {
        ProcessFinish::Exited(status) if status.success() => {
            Ok(preferred_output(&stdout, &stderr).into())
        }
        ProcessFinish::Exited(status) => {
            let output = preferred_output(&stderr, &stdout);
            if output.is_empty() {
                Err(format!("The tool exited with {status}."))
            } else {
                Err(output.into())
            }
        }
        ProcessFinish::TimedOut => Err(format!(
            "The tool did not respond within {} seconds.",
            timeout.as_secs()
        )),
        ProcessFinish::OutputLimit => Err("The tool exceeded the diagnostic output limit.".into()),
        ProcessFinish::Stopped => Err("The tool was stopped.".into()),
    }
}

fn preferred_output<'a>(first: &'a str, fallback: &'a str) -> &'a str {
    let first = first.trim();
    if first.is_empty() {
        fallback.trim()
    } else {
        first
    }
}

fn run_draft(language: EditorLanguage, source: &str, input: &str) -> Result<RunResult> {
    let mut result = None;
    run_batch(
        language,
        source,
        None,
        None,
        &[input],
        || false,
        |sample| {
            result = Some(sample);
            Ok(())
        },
    )?;
    Ok(result.expect("one input produces one result"))
}

fn run_batch(
    language: EditorLanguage,
    source: &str,
    source_path: Option<&Path>,
    python_imports: Option<&str>,
    inputs: &[impl AsRef<str>],
    cancelled: impl Fn() -> bool,
    mut report: impl FnMut(RunResult) -> Result<()>,
) -> Result<()> {
    if let Some(imports) = python_imports {
        validate_sizes(imports, "")?;
    }
    for input in inputs {
        validate_sizes(source, input.as_ref())?;
    }
    if inputs.is_empty() {
        return Ok(());
    }
    let started = Instant::now();
    let directory = tempfile::tempdir()?;
    let root = directory.path();
    let symbolizer = (language == EditorLanguage::Cpp)
        .then(cpp_fault::symbolizer)
        .flatten();
    let mut execute = match compile_draft(
        language,
        source,
        root,
        python_imports,
        symbolizer.is_some(),
        &cancelled,
    )? {
        CompiledDraft::Ready { execute } => execute,
        CompiledDraft::Failed(compiled) => return report(compiled.result(true, started)),
    };
    let cwd = crate::editor::execution_directory(language, source_path, root);
    for input in inputs {
        if symbolizer.is_some() {
            cpp_fault::clear(root)?;
        }
        let started = Instant::now();
        let output = run_process(&mut execute, cwd, input.as_ref(), RUN_TIMEOUT, &cancelled)?;
        let stopped = matches!(output.finish, ProcessFinish::Stopped);
        let mut result = output.result(false, started);
        if let Some(tool) = &symbolizer {
            if result.status == RunStatus::RuntimeError {
                result.fault_line =
                    cpp_fault::locate(tool, Path::new(execute.get_program()), root, &cancelled);
            }
        }
        report(result)?;
        if stopped {
            break;
        }
    }
    Ok(())
}

enum CompiledDraft {
    Ready { execute: Command },
    Failed(ProcessOutput),
}

fn compile_draft(
    language: EditorLanguage,
    source: &str,
    root: &Path,
    python_imports: Option<&str>,
    capture_faults: bool,
    cancelled: impl Fn() -> bool,
) -> Result<CompiledDraft> {
    match language {
        EditorLanguage::Cpp => {
            let (name, compiler) = find_cpp().ok_or_else(|| {
                RunError::new(
                    "tool_unavailable",
                    "No C++ compiler found. Install g++ or clang++ on PATH.",
                )
            })?;
            if let Some(binary) = cached_cpp_binary(&compiler, source, capture_faults) {
                return Ok(CompiledDraft::Ready {
                    execute: hidden_command(&binary),
                });
            }
            fs::write(root.join("solution.cpp"), source)?;
            let binary_name = format!("solution{}", env::consts::EXE_SUFFIX);
            let mut compile = hidden_command(&compiler);
            compile.args(["-std=gnu++17", "-O2", "solution.cpp", "-o", &binary_name]);
            let linked = capture_faults && cpp_fault::link(&mut compile, &compiler, &cancelled)?;
            compile.arg(if name == "g++" {
                "-fdiagnostics-color=never"
            } else {
                "-fno-color-diagnostics"
            });
            compile.env("LC_ALL", "C");
            let compiled = run_process(&mut compile, root, "", COMPILE_TIMEOUT, &cancelled)?;
            if matches!(compiled.finish, ProcessFinish::Exited(status) if status.success()) {
                let binary = root.join(&binary_name);
                let binary =
                    remember_cpp_binary(&compiler, source, &binary, linked).unwrap_or(binary);
                Ok(CompiledDraft::Ready {
                    execute: hidden_command(&binary),
                })
            } else {
                Ok(CompiledDraft::Failed(compiled))
            }
        }
        EditorLanguage::Python => {
            let python = find_python().ok_or_else(|| {
                RunError::new(
                    "tool_unavailable",
                    "No Python interpreter found. Install Python 3 on PATH.",
                )
            })?;
            crate::editor::write_python_draft(root, source, python_imports)?;
            let mut compile = crate::editor::python_command(&python, root);
            compile.args([
                "-c",
                "compile(open('solution.py', 'rb').read(), 'solution.py', 'exec')",
            ]);
            compile.env("LC_ALL", "C");
            let compiled = run_process(&mut compile, root, "", COMPILE_TIMEOUT, &cancelled)?;
            if !matches!(compiled.finish, ProcessFinish::Exited(status) if status.success()) {
                return Ok(CompiledDraft::Failed(compiled));
            }
            let mut execute = crate::editor::python_command(&python, root);
            let script = if python_imports.is_some() {
                "core.py"
            } else {
                "solution.py"
            };
            execute.arg(root.join(script));
            Ok(CompiledDraft::Ready { execute })
        }
    }
}

fn run_interactive_draft(
    language: EditorLanguage,
    source: &str,
    source_path: Option<&Path>,
    session: &InteractiveRunSession,
    channel: &Channel<InteractiveRunEvent>,
) -> Result<RunResult> {
    let started = Instant::now();
    let directory = tempfile::tempdir()?;
    let root = directory.path();
    let execute = match compile_draft(language, source, root, None, false, || {
        session.cancelled.load(Ordering::SeqCst)
    })? {
        CompiledDraft::Ready { execute } => execute,
        CompiledDraft::Failed(compiled) => {
            let result = compiled.result(true, started);
            if !result.stdout.is_empty() {
                let _ = channel.send(InteractiveRunEvent::Output {
                    stream: "stdout",
                    text: result.stdout.clone(),
                });
            }
            if !result.stderr.is_empty() {
                let _ = channel.send(InteractiveRunEvent::Output {
                    stream: "stderr",
                    text: result.stderr.clone(),
                });
            }
            return Ok(result);
        }
    };
    let cwd = crate::editor::execution_directory(language, source_path, root);
    let output = run_interactive_process(execute, cwd, session, channel)?;
    let mut result = output.result(false, started);
    if session.cancelled.load(Ordering::SeqCst) {
        result.status = RunStatus::Stopped;
    }
    Ok(result)
}

#[derive(Clone, Copy)]
enum ProcessFinish {
    Exited(ExitStatus),
    TimedOut,
    OutputLimit,
    Stopped,
}

struct ProcessOutput {
    finish: ProcessFinish,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

impl ProcessOutput {
    fn result(self, compiling: bool, started: Instant) -> RunResult {
        let (status, exit_code) = match self.finish {
            ProcessFinish::Exited(code) if code.success() => (RunStatus::Success, code.code()),
            ProcessFinish::Exited(code) => {
                let status = if compiling {
                    RunStatus::CompileError
                } else {
                    RunStatus::RuntimeError
                };
                (status, code.code())
            }
            ProcessFinish::TimedOut => {
                let status = if compiling {
                    RunStatus::CompileTimeout
                } else {
                    RunStatus::RuntimeTimeout
                };
                (status, None)
            }
            ProcessFinish::OutputLimit => (RunStatus::OutputLimit, None),
            ProcessFinish::Stopped => (RunStatus::Stopped, None),
        };
        RunResult {
            status,
            fault_line: None,
            stdout: String::from_utf8_lossy(&self.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&self.stderr).into_owned(),
            duration_ms: started.elapsed().as_millis() as u64,
            exit_code,
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum CaptureStatus {
    Reading,
    Finished,
    Limited,
    Failed,
}

struct CaptureData {
    bytes: Vec<u8>,
    status: CaptureStatus,
}

struct Capture(Arc<Mutex<CaptureData>>);

fn send_stream_text(
    channel: &Channel<InteractiveRunEvent>,
    stream: &'static str,
    pending: &mut Vec<u8>,
    flush: bool,
) {
    let end = if flush {
        pending.len()
    } else {
        complete_utf8_prefix(pending)
    };
    if end == 0 {
        return;
    }
    let text = String::from_utf8_lossy(&pending[..end]).into_owned();
    pending.drain(..end);
    let _ = channel.send(InteractiveRunEvent::Output { stream, text });
}

fn complete_utf8_prefix(bytes: &[u8]) -> usize {
    match std::str::from_utf8(bytes) {
        Ok(_) => bytes.len(),
        Err(error) if error.error_len().is_none() => error.valid_up_to(),
        Err(_) => bytes.len(),
    }
}

impl Capture {
    fn start(mut reader: impl Read + Send + 'static) -> Self {
        let data = Arc::new(Mutex::new(CaptureData {
            bytes: Vec::new(),
            status: CaptureStatus::Reading,
        }));
        let shared = Arc::clone(&data);
        thread::spawn(move || {
            let mut buffer = [0; 8192];
            loop {
                let result = reader.read(&mut buffer);
                let mut data = shared.lock().expect("capture lock");
                match result {
                    Ok(0) => data.status = CaptureStatus::Finished,
                    Ok(read) => {
                        let retained = read.min(MAX_OUTPUT_BYTES - data.bytes.len());
                        data.bytes.extend_from_slice(&buffer[..retained]);
                        if retained == read {
                            continue;
                        }
                        data.status = CaptureStatus::Limited;
                    }
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => data.status = CaptureStatus::Failed,
                }
                break;
            }
        });
        Self(data)
    }

    fn start_stream(
        mut reader: impl Read + Send + 'static,
        channel: Channel<InteractiveRunEvent>,
        stream: &'static str,
    ) -> Self {
        let data = Arc::new(Mutex::new(CaptureData {
            bytes: Vec::new(),
            status: CaptureStatus::Reading,
        }));
        let shared = Arc::clone(&data);
        thread::spawn(move || {
            let mut buffer = [0; 8192];
            let mut pending = Vec::new();
            loop {
                let result = reader.read(&mut buffer);
                let mut data = shared.lock().expect("capture lock");
                match result {
                    Ok(0) => {
                        drop(data);
                        send_stream_text(&channel, stream, &mut pending, true);
                        shared.lock().expect("capture lock").status = CaptureStatus::Finished;
                        break;
                    }
                    Ok(read) => {
                        let retained = read.min(MAX_OUTPUT_BYTES - data.bytes.len());
                        data.bytes.extend_from_slice(&buffer[..retained]);
                        drop(data);
                        if retained > 0 {
                            pending.extend_from_slice(&buffer[..retained]);
                            send_stream_text(&channel, stream, &mut pending, false);
                        }
                        if retained == read {
                            continue;
                        }
                        send_stream_text(&channel, stream, &mut pending, true);
                        shared.lock().expect("capture lock").status = CaptureStatus::Limited;
                        break;
                    }
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => {
                        data.status = CaptureStatus::Failed;
                        break;
                    }
                }
            }
        });
        Self(data)
    }

    fn status(&self) -> CaptureStatus {
        self.0.lock().expect("capture lock").status
    }

    fn output(&self) -> Vec<u8> {
        mem::take(&mut self.0.lock().expect("capture lock").bytes)
    }
}

fn run_interactive_process(
    mut command: Command,
    directory: &Path,
    session: &InteractiveRunSession,
    channel: &Channel<InteractiveRunEvent>,
) -> io::Result<ProcessOutput> {
    let mut child = command
        .current_dir(directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    #[cfg(windows)]
    let job = windows_job::Job::attach(&child);
    let stdin = child.stdin.take().expect("stdin is piped");
    *session.input.lock().expect("run input lock") = Some(ProgramInput::start(stdin));
    let stdout = Capture::start_stream(
        child.stdout.take().expect("stdout is piped"),
        channel.clone(),
        "stdout",
    );
    let stderr = Capture::start_stream(
        child.stderr.take().expect("stderr is piped"),
        channel.clone(),
        "stderr",
    );
    let _ = channel.send(InteractiveRunEvent::Ready);
    let deadline = Instant::now() + INTERACTIVE_RUN_TIMEOUT;
    let limited =
        || stdout.status() == CaptureStatus::Limited || stderr.status() == CaptureStatus::Limited;
    let reading =
        || stdout.status() == CaptureStatus::Reading || stderr.status() == CaptureStatus::Reading;
    let mut finish = loop {
        if session.cancelled.load(Ordering::SeqCst) {
            break ProcessFinish::Stopped;
        }
        if limited() {
            break ProcessFinish::OutputLimit;
        }
        match child.try_wait() {
            Ok(Some(status)) => break ProcessFinish::Exited(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            Ok(None) => break ProcessFinish::TimedOut,
            Err(error) => {
                session.input.lock().expect("run input lock").take();
                stop_child(&mut child);
                return Err(error);
            }
        }
    };
    session.input.lock().expect("run input lock").take();
    if !matches!(finish, ProcessFinish::Exited(_)) {
        stop_child(&mut child);
    }
    #[cfg(windows)]
    drop(job);
    #[cfg(unix)]
    if matches!(finish, ProcessFinish::Exited(_)) && reading() {
        stop_process_group(child.id());
    }
    let drain_deadline = Instant::now() + Duration::from_millis(200);
    while reading() && Instant::now() < drain_deadline {
        thread::sleep(Duration::from_millis(5));
    }
    if limited() {
        finish = ProcessFinish::OutputLimit;
    }
    if matches!(finish, ProcessFinish::Exited(_))
        && [stdout.status(), stderr.status()].contains(&CaptureStatus::Failed)
    {
        return Err(io::Error::other("Could not read the program output"));
    }
    Ok(ProcessOutput {
        finish,
        stdout: stdout.output(),
        stderr: stderr.output(),
    })
}

fn run_process(
    command: &mut Command,
    directory: &Path,
    input: &str,
    timeout: Duration,
    cancelled: impl Fn() -> bool,
) -> io::Result<ProcessOutput> {
    if cancelled() {
        return Ok(ProcessOutput {
            finish: ProcessFinish::Stopped,
            stdout: Vec::new(),
            stderr: Vec::new(),
        });
    }
    let stdin = if input.is_empty() {
        Stdio::null()
    } else {
        let mut file = tempfile::tempfile()?;
        file.write_all(input.as_bytes())?;
        file.rewind()?;
        Stdio::from(file)
    };
    let mut child = command
        .current_dir(directory)
        .stdin(stdin)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    #[cfg(windows)]
    let job = windows_job::Job::attach(&child);
    let stdout = Capture::start(child.stdout.take().expect("stdout is piped"));
    let stderr = Capture::start(child.stderr.take().expect("stderr is piped"));

    let deadline = Instant::now() + timeout;
    let limited =
        || stdout.status() == CaptureStatus::Limited || stderr.status() == CaptureStatus::Limited;
    let reading =
        || stdout.status() == CaptureStatus::Reading || stderr.status() == CaptureStatus::Reading;
    let mut finish = loop {
        if cancelled() {
            break ProcessFinish::Stopped;
        }
        if limited() {
            break ProcessFinish::OutputLimit;
        }
        match child.try_wait() {
            Ok(Some(status)) => break ProcessFinish::Exited(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            Ok(None) => break ProcessFinish::TimedOut,
            Err(error) => {
                stop_child(&mut child);
                return Err(error);
            }
        }
    };

    if !matches!(finish, ProcessFinish::Exited(_)) {
        stop_child(&mut child);
    }
    #[cfg(windows)]
    drop(job);
    #[cfg(unix)]
    if matches!(finish, ProcessFinish::Exited(_)) && reading() {
        stop_process_group(child.id());
    }

    // Do not let an inherited output pipe block returning a completed run.
    let drain_deadline = Instant::now() + Duration::from_millis(200);
    while reading() && Instant::now() < drain_deadline {
        thread::sleep(Duration::from_millis(5));
    }
    if cancelled() {
        finish = ProcessFinish::Stopped;
    } else if limited() {
        finish = ProcessFinish::OutputLimit;
    }
    if matches!(finish, ProcessFinish::Exited(_))
        && [stdout.status(), stderr.status()].contains(&CaptureStatus::Failed)
    {
        return Err(io::Error::other("Could not read the draft's output"));
    }
    Ok(ProcessOutput {
        finish,
        stdout: stdout.output(),
        stderr: stderr.output(),
    })
}

#[cfg(windows)]
mod windows_job {
    use std::{
        ffi::c_void,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
        process::Child,
        ptr,
    };

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> RawHandle;
        fn AssignProcessToJobObject(job: RawHandle, process: RawHandle) -> i32;
        fn TerminateJobObject(job: RawHandle, exit_code: u32) -> i32;
    }

    pub(super) struct Job(OwnedHandle);

    impl Job {
        pub(super) fn attach(child: &Child) -> Option<Self> {
            // Null arguments create an unnamed job with default security attributes.
            let handle = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
            if handle.is_null() {
                return None;
            }
            // A non-null result is a new owned handle. Both handles remain live for assignment.
            let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
            let assigned =
                unsafe { AssignProcessToJobObject(handle.as_raw_handle(), child.as_raw_handle()) };
            (assigned != 0).then_some(Self(handle))
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // Buffered output is collected after related processes are stopped.
            unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocked_input_still_accepts_lines_and_closes_in_order() {
        struct BlockingPipe(mpsc::SyncSender<Vec<u8>>);

        impl Write for BlockingPipe {
            fn write(&mut self, data: &[u8]) -> io::Result<usize> {
                self.0.send(data.to_vec()).unwrap();
                Ok(data.len())
            }

            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }

        // No reader is available until both lines and EOF have been submitted.
        let (writer, reader) = mpsc::sync_channel(0);
        let mut input = ProgramInput::start(BlockingPipe(writer));
        let first = "a".repeat(MAX_INPUT_BYTES - "界\n".len());
        input.enqueue(first.clone()).unwrap();
        input.enqueue("界\n".into()).unwrap();
        assert_eq!(
            input.enqueue("\n".into()).unwrap_err().code,
            "input_too_large"
        );
        drop(input);
        let timeout = Duration::from_secs(2);
        assert_eq!(reader.recv_timeout(timeout).unwrap(), first.as_bytes());
        assert_eq!(reader.recv_timeout(timeout).unwrap(), "界\n".as_bytes());
        assert_eq!(
            reader.recv_timeout(timeout),
            Err(mpsc::RecvTimeoutError::Disconnected)
        );
    }

    #[test]
    fn streamed_utf8_waits_for_the_rest_of_a_split_character() {
        let bytes = "界".as_bytes();
        assert_eq!(complete_utf8_prefix(&bytes[..1]), 0);
        assert_eq!(complete_utf8_prefix(&bytes[..2]), 0);
        assert_eq!(complete_utf8_prefix(bytes), bytes.len());
        assert_eq!(complete_utf8_prefix(b"ok"), 2);
    }

    #[test]
    fn limits_source_and_input_by_utf8_bytes() {
        assert!(
            validate_sizes(&"a".repeat(MAX_SOURCE_BYTES), &"b".repeat(MAX_INPUT_BYTES)).is_ok()
        );
        assert_eq!(
            validate_sizes(&"界".repeat(MAX_SOURCE_BYTES / 3 + 1), "")
                .unwrap_err()
                .code,
            "source_too_large"
        );
        assert_eq!(
            validate_sizes("", &"b".repeat(MAX_INPUT_BYTES + 1))
                .unwrap_err()
                .code,
            "input_too_large"
        );
    }

    #[test]
    fn cpp_run_cache_reuses_binary_until_source_changes() {
        let directory = tempfile::tempdir().unwrap();
        let compiler = Path::new("compiler");
        let binary = directory.path().join("solution.exe");
        fs::write(&binary, b"binary").unwrap();
        assert_eq!(
            remember_cpp_binary(compiler, "source", &binary, false),
            cached_cpp_binary(compiler, "source", false)
        );
        assert!(cached_cpp_binary(compiler, "source", true).is_none());
        let sample = remember_cpp_binary(compiler, "source", &binary, true).unwrap();
        assert_eq!(cached_cpp_binary(compiler, "source", true), Some(sample));
        assert!(cached_cpp_binary(compiler, "source", false).is_some());
        assert!(cached_cpp_binary(compiler, "changed", false).is_none());
        assert!(cached_cpp_binary(Path::new("other"), "source", false).is_none());
    }

    #[test]
    #[ignore = "requires a local C++ toolchain and addr2line"]
    fn cpp_sample_fault_is_local_to_the_failing_input() {
        assert!(cpp_fault::symbolizer().is_some());
        let source = concat!(
            "#include <vector>\n",
            "#include <iostream>\n",
            "int readValue(const std::vector<int>& nums, int index) {\n",
            "    return nums.at(index);\n",
            "}\n",
            "int main() {\n",
            "    int index; std::cin >> index;\n",
            "    if (index < 0) return 1;\n",
            "    std::cout << readValue({10, 20, 30}, index);\n",
            "}\n",
        );
        let mut results = Vec::new();
        run_batch(
            EditorLanguage::Cpp,
            source,
            None,
            None,
            &["3", "-1", "1"],
            || false,
            |result| {
                results.push(result);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(results[0].status, RunStatus::RuntimeError);
        assert_eq!(results[0].fault_line, Some(4), "{:?}", results[0]);
        assert!(results[0].stderr.contains("out_of_range"));
        assert_eq!(results[1].status, RunStatus::RuntimeError);
        assert_eq!(results[1].fault_line, None);
        assert_eq!(results[2].status, RunStatus::Success);
        assert_eq!(results[2].stdout, "20");
        assert_eq!(results[2].fault_line, None);
    }

    #[test]
    fn python_drafts_read_files_next_to_the_saved_script() {
        if find_python().is_none() {
            return;
        }
        let project = tempfile::tempdir().unwrap();
        let folder = project.path().join("题目 D");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("D.in"), "42").unwrap();
        let saved = folder.join("solution.py");
        fs::write(&saved, "raise RuntimeError('stale file')").unwrap();
        let path = saved.canonicalize().unwrap();
        let source = "with open('D.in', 'r') as f:\n    print(f.read())";
        let check = |result: RunResult| {
            assert_eq!(result.status, RunStatus::Success, "{result:?}");
            assert_eq!(result.stdout.trim(), "42");
        };
        let session = InteractiveRunSession {
            id: 1,
            input: Mutex::new(None),
            cancelled: AtomicBool::new(false),
        };
        check(
            run_interactive_draft(
                EditorLanguage::Python,
                source,
                Some(&path),
                &session,
                &Channel::new(|_| Ok(())),
            )
            .unwrap(),
        );
        for imports in [None, Some("{}")] {
            let mut count = 0;
            run_batch(
                EditorLanguage::Python,
                source,
                Some(&path),
                imports,
                &["", ""],
                || false,
                |result| {
                    check(result);
                    count += 1;
                    Ok(())
                },
            )
            .unwrap();
            assert_eq!(count, 2);
        }
        assert_eq!(
            fs::read_to_string(saved).unwrap(),
            "raise RuntimeError('stale file')"
        );
        assert_eq!(fs::read_dir(folder).unwrap().count(), 2);
    }

    #[test]
    fn validates_all_samples_before_starting_the_first() {
        let oversized = "a".repeat(MAX_INPUT_BYTES + 1);
        let result = run_batch(
            EditorLanguage::Python,
            "pass",
            None,
            None,
            &["", &oversized],
            || false,
            |_| panic!("No sample should be run"),
        );
        assert_eq!(result.unwrap_err().code, "input_too_large");
    }

    #[cfg(desktop)]
    #[test]
    #[ignore = "requires local C++ and Python tools"]
    fn sample_channel_reports_results_in_order_and_closes_once() {
        use serde_json::Value;
        use tauri::ipc::InvokeResponseBody;

        let run = |language, source: &str, inputs: &[&str], stop_after_first| {
            let (sender, receiver) = mpsc::channel();
            let channel = Channel::new(move |body| {
                let InvokeResponseBody::Json(json) = body else {
                    panic!("Expected a JSON sample result");
                };
                let event: Value = serde_json::from_str(&json).unwrap();
                if stop_after_first && event["status"] == "success" {
                    stop_samples();
                }
                sender.send(event).unwrap();
                Ok(())
            });
            tauri::async_runtime::block_on(run_samples(
                language,
                source.to_owned(),
                None,
                None,
                inputs.iter().map(|text| text.to_string()).collect(),
                channel,
            ))
            .unwrap();
            let mut results: Vec<_> = receiver.try_iter().collect();
            assert_eq!(results.pop(), Some(Value::Null));
            results
        };
        let python = concat!(
            "import sys\ns = sys.stdin.read()\n",
            "if s == 'bad': raise ValueError()\n",
            "print('[' + s + ']', end='')",
        );
        let results = run(EditorLanguage::Python, python, &["bad", "", "界😀"], false);
        assert_eq!(results.len(), 3);
        assert_eq!(results[0]["status"], "runtime_error");
        assert_eq!(results[1]["stdout"], "[]");
        assert_eq!(results[2]["stdout"], "[界😀]");

        let results = run(EditorLanguage::Python, "if:", &["", ""], false);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0]["status"], "compile_error");

        let results = run(EditorLanguage::Python, python, &["", "", ""], true);
        assert_eq!(results.len(), 2);
        assert_eq!(results[1]["status"], "stopped");

        let cpp = concat!(
            "#include <iostream>\n",
            "int main() { int n = 0, x; while (std::cin >> x) n += x; std::cout << n; }",
        );
        let results = run(EditorLanguage::Cpp, cpp, &["3 4", "", "1"], false);
        assert_eq!(results.len(), 3);
        assert_eq!(results[0]["stdout"], "7");
        assert_eq!(results[1]["stdout"], "0");
        assert_eq!(results[2]["stdout"], "1");
    }

    #[cfg(desktop)]
    fn check_interactive_input(language: EditorLanguage, source: &str) {
        use tauri::ipc::InvokeResponseBody;

        let session = InteractiveRunSession {
            id: 1,
            input: Mutex::new(None),
            cancelled: AtomicBool::new(false),
        };
        let (output, prompts) = mpsc::channel();
        let channel = Channel::new(move |body| {
            let InvokeResponseBody::Json(json) = body else {
                panic!("Expected an interactive run event");
            };
            let event: serde_json::Value = serde_json::from_str(&json).unwrap();
            if event["stream"] == "stdout" {
                output
                    .send(event["text"].as_str().unwrap().to_owned())
                    .unwrap();
            }
            Ok(())
        });

        thread::scope(|scope| {
            let session = &session;
            let worker = scope
                .spawn(move || run_interactive_draft(language, source, None, session, &channel));
            for (prompt, line) in [("1", Some("界😀\n")), ("2", Some("\n")), ("3", None)] {
                if prompts
                    .recv_timeout(COMPILE_TIMEOUT + RUN_TIMEOUT)
                    .as_deref()
                    != Ok(prompt)
                    || prompts.recv_timeout(Duration::from_millis(50))
                        != Err(mpsc::RecvTimeoutError::Timeout)
                {
                    session.cancelled.store(true, Ordering::SeqCst);
                    break;
                }
                let mut input = session.input.lock().unwrap();
                if let Some(line) = line {
                    input.as_mut().unwrap().enqueue(line.into()).unwrap();
                } else {
                    input.take();
                }
            }
            if prompts.recv_timeout(RUN_TIMEOUT) == Err(mpsc::RecvTimeoutError::Timeout) {
                session.cancelled.store(true, Ordering::SeqCst);
            }
            let result = worker.join().unwrap().unwrap();
            assert_eq!(result.status, RunStatus::Success, "{result:?}");
            assert_eq!(result.stdout, "123界😀[]");
        });
    }

    #[cfg(desktop)]
    #[test]
    #[ignore = "requires a local Python interpreter"]
    fn interactive_python_waits_for_input_and_eof() {
        check_interactive_input(
            EditorLanguage::Python,
            "a = input('1')\nb = input('2')\ntry: input('3')\nexcept EOFError: print(a + '[' + b + ']', end='')",
        );
    }

    #[cfg(desktop)]
    #[test]
    #[ignore = "requires a local C++ compiler"]
    fn interactive_cpp_waits_for_input_and_eof() {
        check_interactive_input(
            EditorLanguage::Cpp,
            r#"#include <iostream>
#include <string>
int main() {
    std::string a, b;
    std::cout << '1';
    if (!std::getline(std::cin, a)) return 1;
    std::cout << '2';
    if (!std::getline(std::cin, b)) return 2;
    std::cout << '3';
    if (std::cin.get() != EOF) return 3;
    std::cout << a << '[' << b << ']';
}"#,
        );
    }

    #[cfg(desktop)]
    #[test]
    #[ignore = "requires local C++ and Python tools"]
    fn runs_cpp_and_python_and_reports_stage_failures() {
        let cpp = run_draft(
            EditorLanguage::Cpp,
            "#include <iostream>\nint main() { int x; std::cin >> x; std::cout << x * 2; }",
            "21\n",
        )
        .unwrap();
        assert_eq!(
            (cpp.status, cpp.stdout.as_str(), cpp.exit_code),
            (RunStatus::Success, "42", Some(0))
        );
        let invalid_cpp = run_draft(EditorLanguage::Cpp, "int main() { missing; }", "").unwrap();
        assert_eq!(invalid_cpp.status, RunStatus::CompileError);
        assert!(invalid_cpp.stderr.contains("missing"));

        let python = run_draft(EditorLanguage::Python, "print(input())", "界😀\n").unwrap();
        assert_eq!(python.status, RunStatus::Success);
        assert_eq!(python.stdout.trim_end(), "界😀");
        let invalid_python = run_draft(EditorLanguage::Python, "if True print(42)", "").unwrap();
        assert_eq!(invalid_python.status, RunStatus::CompileError);
        assert!(invalid_python.stderr.contains("SyntaxError"));
        let failed = run_draft(
            EditorLanguage::Python,
            "print('before')\nraise ValueError('failed')",
            "",
        )
        .unwrap();
        assert_eq!(failed.status, RunStatus::RuntimeError);
        assert_eq!(failed.stdout.trim_end(), "before");
        assert!(failed.stderr.contains("ValueError: failed"));
    }

    #[cfg(desktop)]
    #[test]
    #[ignore = "requires a local Python interpreter"]
    fn caps_output_and_stops_timed_out_runs() {
        let executable = find_python().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let run = |script, timeout| {
            let mut process = hidden_command(&executable);
            process.args(["-I", "-u", "-c", script]);
            run_process(&mut process, directory.path(), "", timeout, || false)
                .unwrap()
                .result(false, Instant::now())
        };

        let timeout = run(
            "import time; print('before'); time.sleep(10)",
            Duration::from_secs(1),
        );
        assert_eq!(timeout.status, RunStatus::RuntimeTimeout);
        assert_eq!(timeout.stdout.trim_end(), "before");
        assert_eq!(timeout.exit_code, None);

        let oversized = run("print('a' * 300000)", RUN_TIMEOUT);
        assert_eq!(oversized.status, RunStatus::OutputLimit);
        assert_eq!(oversized.stdout.len(), MAX_OUTPUT_BYTES);
        assert_eq!(oversized.exit_code, None);

        let mut process = hidden_command(&executable);
        process.args(["-I", "-c", "import time; time.sleep(10)"]);
        let started = Instant::now();
        let stopped = run_process(&mut process, directory.path(), "", RUN_TIMEOUT, || {
            started.elapsed() >= Duration::from_millis(150)
        })
        .unwrap();
        assert!(matches!(stopped.finish, ProcessFinish::Stopped));
        assert!(started.elapsed() < RUN_TIMEOUT);
    }
}
