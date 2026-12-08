use std::{
    env, fs,
    io::{self, Read, Seek, Write},
    mem,
    path::Path,
    process::{ChildStdin, Command, ExitStatus, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

#[cfg(unix)]
use crate::editor::process::stop_process_group;
use crate::editor::{
    process::{hidden_command, stop_child},
    toolchain::{find_cpp, find_python},
    EditorLanguage,
};
use serde::Serialize;
use tauri::{ipc::Channel, State};

const MAX_SOURCE_BYTES: usize = 256 * 1024;
const MAX_INPUT_BYTES: usize = 256 * 1024;
const MAX_OUTPUT_BYTES: usize = 256 * 1024;
const COMPILE_TIMEOUT: Duration = Duration::from_secs(15);
const RUN_TIMEOUT: Duration = Duration::from_secs(5);
const INTERACTIVE_RUN_TIMEOUT: Duration = Duration::from_secs(300);
static RUNNING: Mutex<()> = Mutex::new(());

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
    input: Mutex<Option<ChildStdin>>,
    input_bytes: AtomicUsize,
    cancelled: AtomicBool,
}

impl InteractiveRunState {
    pub(crate) fn cancel_all(&self) {
        if let Ok(current) = self.current.lock() {
            if let Some(session) = current.as_ref() {
                session.cancelled.store(true, Ordering::SeqCst);
            }
        }
    }
}

#[tauri::command]
pub(crate) async fn interactive_run_start(
    state: State<'_, Arc<InteractiveRunState>>,
    language: EditorLanguage,
    source: String,
    on_event: Channel<InteractiveRunEvent>,
) -> Result<u64> {
    if !cfg!(desktop) {
        return Err(RunError::new(
            "tool_unavailable",
            "Running code is available on desktop",
        ));
    }
    validate_sizes(&source, "")?;
    let session = Arc::new(InteractiveRunSession {
        id: state.next_id.fetch_add(1, Ordering::Relaxed) + 1,
        input: Mutex::new(None),
        input_bytes: AtomicUsize::new(0),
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
        let result = RUNNING
            .try_lock()
            .map_err(|_| RunError::new("run_busy", "Another program is already running"))
            .and_then(|_guard| run_interactive_draft(language, &source, &session, &on_event));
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
    let session = {
        let current = state.current.lock().expect("run state lock");
        current
            .as_ref()
            .filter(|session| session.id == session_id)
            .cloned()
            .ok_or_else(|| RunError::new("run_not_found", "The program is no longer running"))?
    };
    let mut input = session.input.lock().expect("run input lock");
    let writer = input
        .as_mut()
        .ok_or_else(|| RunError::new("run_not_ready", "Program input is not ready"))?;
    let total = session.input_bytes.fetch_add(text.len(), Ordering::SeqCst) + text.len();
    if total > MAX_INPUT_BYTES {
        session.input_bytes.fetch_sub(text.len(), Ordering::SeqCst);
        return Err(RunError::new("input_too_large", "Input exceeds 256 KiB"));
    }
    writer.write_all(text.as_bytes())?;
    writer.flush()?;
    Ok(())
}

#[tauri::command]
pub(crate) fn interactive_run_close_input(
    state: State<'_, Arc<InteractiveRunState>>,
    session_id: u64,
) -> Result<()> {
    let current = state.current.lock().expect("run state lock");
    let session = current
        .as_ref()
        .filter(|session| session.id == session_id)
        .ok_or_else(|| RunError::new("run_not_found", "The program is no longer running"))?;
    session.input.lock().expect("run input lock").take();
    Ok(())
}

#[tauri::command]
pub(crate) fn interactive_run_stop(
    state: State<'_, Arc<InteractiveRunState>>,
    session_id: u64,
) -> Result<()> {
    let current = state.current.lock().expect("run state lock");
    let session = current
        .as_ref()
        .filter(|session| session.id == session_id)
        .ok_or_else(|| RunError::new("run_not_found", "The program is no longer running"))?;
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

fn run_exclusive(language: EditorLanguage, source: &str, input: &str) -> Result<RunResult> {
    let _running = RUNNING
        .try_lock()
        .map_err(|_| RunError::new("run_busy", "Another draft is already running"))?;
    run_draft(language, source, input)
}

pub(crate) fn verify_run_fixture(
    language: EditorLanguage,
    source: &str,
    input: &str,
    expected: &str,
) -> Result<()> {
    let result = run_exclusive(language, source, input)?;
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

pub(crate) fn probe_editor_tool(
    executable: &Path,
    arguments: &[&str],
) -> std::result::Result<String, String> {
    const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
    let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
    let mut command = hidden_command(executable);
    command.args(arguments).env("LC_ALL", "C");
    let result = run_process(command, directory.path(), "", PROBE_TIMEOUT)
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
        ProcessFinish::TimedOut => Err("The tool did not respond within 3 seconds.".into()),
        ProcessFinish::OutputLimit => Err("The tool exceeded the diagnostic output limit.".into()),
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
    let started = Instant::now();
    let directory = tempfile::tempdir()?;
    let root = directory.path();
    let (mut compile, execute) = draft_commands(language, source, root)?;
    compile.env("LC_ALL", "C");
    let compiled = run_process(compile, root, "", COMPILE_TIMEOUT)?;
    if !matches!(compiled.finish, ProcessFinish::Exited(status) if status.success()) {
        return Ok(compiled.result(true, started));
    }
    Ok(run_process(execute, root, input, RUN_TIMEOUT)?.result(false, started))
}

fn draft_commands(
    language: EditorLanguage,
    source: &str,
    root: &Path,
) -> Result<(Command, Command)> {
    let commands = match language {
        EditorLanguage::Cpp => {
            let (name, compiler) = find_cpp().ok_or_else(|| {
                RunError::new(
                    "tool_unavailable",
                    "No C++ compiler found. Install g++ or clang++ on PATH.",
                )
            })?;
            fs::write(root.join("solution.cpp"), source)?;
            let binary = format!("solution{}", env::consts::EXE_SUFFIX);
            let mut compile = hidden_command(&compiler);
            compile.args(["-std=gnu++17", "-O2", "solution.cpp", "-o", &binary]);
            compile.arg(if name == "g++" {
                "-fdiagnostics-color=never"
            } else {
                "-fno-color-diagnostics"
            });
            (compile, hidden_command(&root.join(binary)))
        }
        EditorLanguage::Python => {
            let python = find_python().ok_or_else(|| {
                RunError::new(
                    "tool_unavailable",
                    "No Python interpreter found. Install Python 3 on PATH.",
                )
            })?;
            fs::write(root.join("solution.py"), source)?;
            let mut compile = hidden_command(&python);
            compile.args([
                "-I",
                "-B",
                "-X",
                "utf8",
                "-c",
                "compile(open('solution.py', 'rb').read(), 'solution.py', 'exec')",
            ]);
            let mut execute = hidden_command(&python);
            execute.args(["-I", "-B", "-u", "-X", "utf8", "solution.py"]);
            (compile, execute)
        }
    };
    Ok(commands)
}

fn run_interactive_draft(
    language: EditorLanguage,
    source: &str,
    session: &InteractiveRunSession,
    channel: &Channel<InteractiveRunEvent>,
) -> Result<RunResult> {
    let started = Instant::now();
    let directory = tempfile::tempdir()?;
    let root = directory.path();
    let (mut compile, execute) = draft_commands(language, source, root)?;
    compile.env("LC_ALL", "C");
    let compiled = run_process(compile, root, "", COMPILE_TIMEOUT)?;
    if session.cancelled.load(Ordering::SeqCst) {
        return Ok(RunResult {
            status: RunStatus::Stopped,
            stdout: String::new(),
            stderr: String::new(),
            duration_ms: started.elapsed().as_millis() as u64,
            exit_code: None,
        });
    }
    if !matches!(compiled.finish, ProcessFinish::Exited(status) if status.success()) {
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
    let output = run_interactive_process(execute, root, session, channel)?;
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
        };
        RunResult {
            status,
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
    *session.input.lock().expect("run input lock") = child.stdin.take();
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
            break ProcessFinish::TimedOut;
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
    mut command: Command,
    directory: &Path,
    input: &str,
    timeout: Duration,
) -> io::Result<ProcessOutput> {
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
    if limited() {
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
            run_process(process, directory.path(), "", timeout)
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
    }
}
