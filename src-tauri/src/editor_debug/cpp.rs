use std::{
    collections::BTreeMap,
    path::Path,
    sync::{Arc, Mutex},
    time::Instant,
};

use crate::editor::toolchain::{find_cpp, find_program};

use super::{
    hidden_command, ActiveDebug, DebugAction, DebugError, DebugFrame, DebugFrameVariables,
    DebugLocation, DebugPhase, DebugReason, DebugStatus, DebugVariable, Result, Transport,
    DEBUG_TIMEOUT,
};

mod compilation;
mod globals;
mod mi;
mod variables;
#[cfg(windows)]
mod windows_inferior;

#[derive(Default)]
pub(super) struct Pool {
    idle: Mutex<Option<Debugger>>,
    maintenance: ActiveDebug,
    compilation: compilation::Cache,
}

impl Pool {
    pub(super) fn warm(&self) {
        std::thread::scope(|scope| {
            scope.spawn(|| {
                if let Some((_, compiler)) = find_cpp() {
                    let _ = self.compilation.streams(&compiler, &self.maintenance);
                }
            });
            if let Ok(mut idle) = self.idle.try_lock() {
                if idle.is_none() && self.maintenance.check_cancelled().is_ok() {
                    *idle = find_gdb()
                        .and_then(|gdb| {
                            Debugger::spawn(&gdb, &std::env::temp_dir(), &self.maintenance)
                        })
                        .ok();
                }
            }
        });
    }

    fn take(&self) -> Option<Debugger> {
        self.idle.lock().ok()?.take()
    }

    pub(super) fn recycle(&self, mut debugger: Debugger, paused: bool) {
        if debugger.reset(paused, &self.maintenance).is_ok() {
            if let Ok(mut idle) = self.idle.lock() {
                if idle.is_none() && self.maintenance.check_cancelled().is_ok() {
                    *idle = Some(debugger);
                }
            }
        }
    }

    pub(super) fn close(&self) {
        self.maintenance.cancel();
        if let Ok(mut idle) = self.idle.lock() {
            idle.take();
        }
    }

    #[cfg(test)]
    pub(super) fn idle_pid(&self) -> Option<u32> {
        let idle = self.idle.lock().unwrap();
        Some(idle.as_ref()?.transport._process.0.id())
    }
}

fn find_gdb() -> Result<std::path::PathBuf> {
    find_program("gdb")
        .ok_or_else(|| DebugError::new("tool_unavailable", "Install GDB and add it to PATH."))
}

pub(super) struct Debugger {
    transport: Transport,
    #[cfg(windows)]
    inferior: Option<windows_inferior::Inferior>,
    token: u32,
    breakpoints: BTreeMap<u32, Option<u32>>,
    terminate_breakpoint: Option<u32>,
    terminating: bool,
    variables: variables::VariableTable,
    globals: Option<globals::DraftGlobals>,
    draft: Option<Arc<compilation::Draft>>,
}

impl Debugger {
    pub(super) fn start(
        root: &Path,
        breakpoints: &[u32],
        active: &ActiveDebug,
        pool: &Pool,
    ) -> Result<(Self, DebugLocation)> {
        let (_, compiler) = find_cpp().ok_or_else(|| {
            DebugError::new(
                "tool_unavailable",
                "Install g++ or clang++ and add it to PATH.",
            )
        })?;
        let gdb = find_gdb()?;
        let (mut debugger, draft) = std::thread::scope(|scope| {
            let compile = scope.spawn(|| pool.compilation.draft(&compiler, root, active));
            let cached = pool.take().and_then(|mut debugger| {
                debugger.change_directory(root, active).ok()?;
                Some(debugger)
            });
            // A stale process or unsupported working directory can use a clean launch.
            let debugger = cached.map_or_else(|| Self::spawn(&gdb, root, active), Ok);
            match compile.join().expect("compile C++ debug program") {
                Ok(draft) => debugger.map(|debugger| (debugger, draft)),
                Err(error) => {
                    // Compilation has not loaded any executable into this debugger.
                    if let Ok(debugger) = debugger {
                        pool.recycle(debugger, false);
                    }
                    Err(error)
                }
            }
        })?;
        let binary = draft.binary();
        debugger.draft = Some(draft);
        debugger.transport.directory = Some(root.to_owned());
        #[cfg(windows)]
        {
            // Windows can take time to start a freshly linked executable. The
            // child waits before running any draft code while GDB loads symbols.
            let inferior = std::thread::scope(|scope| {
                let inferior = scope.spawn(|| windows_inferior::Inferior::start(root, &binary, active));
                let loaded = debugger.load_symbols(&binary, active);
                let inferior = inferior.join().expect("start C++ debug program");
                loaded?;
                inferior
            })?;
            // Older MinGW GDB can stall when it launches the program itself.
            let attach = format!("-target-attach {}", inferior.id());
            debugger.inferior = Some(inferior);
            debugger.execute(&attach, &mut (Instant::now() + DEBUG_TIMEOUT), active)?;
        }
        #[cfg(not(windows))]
        debugger.load_symbols(&binary, active)?;
        let deadline = Instant::now() + DEBUG_TIMEOUT;
        debugger.set_breakpoints(breakpoints, deadline, active)?;
        // Stop before abort unwinds the process, leaving caught throws alone.
        let terminate = debugger.exchange("-break-insert -f std::terminate", deadline, active)?;
        debugger.terminate_breakpoint = terminate
            .values
            .get("bkpt")
            .and_then(|bp| bp.number("number"));
        let at_entry = debugger.breakpoints.values().all(Option::is_none);
        if at_entry {
            debugger.command("-break-insert -t main", deadline, active)?;
        }
        #[cfg(windows)]
        let launch = {
            active.check_cancelled()?;
            if let Some(inferior) = &mut debugger.inferior {
                inferior.release(root, active.interactive())?;
            }
            "-exec-continue"
        };
        #[cfg(not(windows))]
        let launch = "-exec-run";
        let stopped = debugger.execute(launch, &mut (Instant::now() + DEBUG_TIMEOUT), active)?;
        let location = debugger.location(stopped, at_entry, active)?;
        Ok((debugger, location))
    }

    fn spawn(gdb: &Path, directory: &Path, active: &ActiveDebug) -> Result<Self> {
        active.check_cancelled()?;
        let mut command = hidden_command(gdb);
        command
            .current_dir(directory)
            .env("LC_ALL", "C")
            .env_remove("DEBUGINFOD_URLS")
            .args(["--nx", "--quiet", "--interpreter=mi2"]);
        let mut debugger = Self {
            transport: Transport::spawn(command, None)?,
            #[cfg(windows)]
            inferior: None,
            token: 0,
            breakpoints: BTreeMap::new(),
            terminate_breakpoint: None,
            terminating: false,
            variables: variables::VariableTable::default(),
            globals: None,
            draft: None,
        };
        let deadline = Instant::now() + DEBUG_TIMEOUT;
        for setup in [
            "-gdb-set pagination off",
            "-gdb-set confirm off",
            "-gdb-set print elements 20",
            "-gdb-set print repeats 8",
        ] {
            debugger.command(setup, deadline, active)?;
        }
        // GDB builds without Python still expose native arrays and aggregate fields.
        debugger.exchange("-enable-pretty-printing", deadline, active)?;
        debugger.exchange("-gdb-set print characters 1024", deadline, active)?;
        Ok(debugger)
    }

    fn load_symbols(&mut self, binary: &Path, active: &ActiveDebug) -> Result<()> {
        let binary = binary
            .to_str()
            .ok_or_else(|| DebugError::failed("The debug executable path is not UTF-8."))?;
        self.command(
            &format!("-file-exec-and-symbols {}", mi::argument(binary)),
            Instant::now() + DEBUG_TIMEOUT,
            active,
        )?;
        Ok(())
    }

    fn change_directory(&mut self, directory: &Path, active: &ActiveDebug) -> Result<()> {
        let path = directory
            .to_str()
            .ok_or_else(|| DebugError::failed("The debug directory is not a UTF-8 path."))?;
        self.command(
            &format!("-environment-cd {}", mi::argument(path)),
            Instant::now() + DEBUG_TIMEOUT,
            active,
        )?;
        Ok(())
    }

    fn reset(&mut self, paused: bool, active: &ActiveDebug) -> Result<()> {
        self.transport.directory = None;
        let deadline = Instant::now() + DEBUG_TIMEOUT;
        self.clear_variables(deadline, active)?;
        if paused {
            self.command("-interpreter-exec console \"kill\"", deadline, active)?;
        }
        #[cfg(windows)]
        self.inferior.take();
        self.command("-break-delete", deadline, active)?;
        self.command("-file-exec-and-symbols", deadline, active)?;
        self.change_directory(&std::env::temp_dir(), active)?;
        self.breakpoints.clear();
        self.terminate_breakpoint = None;
        self.terminating = false;
        self.variables = variables::VariableTable::default();
        self.globals = None;
        self.draft = None;
        Ok(())
    }

    pub(super) fn step(
        &mut self,
        action: DebugAction,
        breakpoints: &[u32],
        active: &ActiveDebug,
    ) -> Result<DebugLocation> {
        let deadline = Instant::now() + DEBUG_TIMEOUT;
        self.clear_variables(deadline, active)?;
        if self.terminating {
            // Continuing into abort would report the same exception again as SIGABRT.
            self.command("-interpreter-exec console \"kill\"", deadline, active)?;
            return Ok(DebugLocation::finished(DebugReason::Exception));
        }
        self.set_breakpoints(breakpoints, deadline, active)?;
        let command = match action {
            DebugAction::Continue => "-exec-continue",
            DebugAction::StepOver => "-exec-next",
            DebugAction::StepInto => "-exec-step",
            DebugAction::StepOut => "-exec-finish",
        };
        let mut execution_deadline = Instant::now() + DEBUG_TIMEOUT;
        let mut stopped = self.execute(command, &mut execution_deadline, active)?;
        // A single step can enter the C++ runtime or a standard library header.
        // Step back to the nearest caller in the draft before exposing the next stop.
        while matches!(
            stopped.string("reason"),
            Some("end-stepping-range" | "function-finished")
        ) && draft_line(stopped.get("frame")).is_none()
        {
            let frames = self
                .frames(execution_deadline, active)
                .map_err(|error| error.with_phase(DebugPhase::Inspection))?;
            let command = if frames.is_empty() {
                "-exec-continue"
            } else {
                "-exec-finish"
            };
            stopped = self.execute(command, &mut execution_deadline, active)?;
        }
        self.location(stopped, false, active)
    }

    pub(super) fn watch(
        &mut self,
        frame: u32,
        expressions: &[String],
        active: &ActiveDebug,
    ) -> Result<Vec<Option<String>>> {
        let deadline = Instant::now() + DEBUG_TIMEOUT;
        self.in_frame(frame, deadline, active, |debugger| {
            // Never call into the inferior during automatic refresh.
            let guard = debugger.exchange("-gdb-set may-call-functions off", deadline, active)?;
            if guard.class != "done" {
                return Ok(vec![None; expressions.len()]);
            }
            let mut results = Vec::with_capacity(expressions.len());
            for expression in expressions {
                if !read_only_watch(expression) {
                    results.push(None);
                    continue;
                }
                let command = format!("-data-evaluate-expression {}", mi::argument(expression));
                let mut result = debugger.exchange(&command, deadline, active)?;
                if result.class == "error" {
                    if let Some(native) =
                        debugger.vector_watch(frame, expression, deadline, active)?
                    {
                        let command =
                            format!("-data-evaluate-expression {}", mi::argument(&native));
                        result = debugger.exchange(&command, deadline, active)?;
                    }
                }
                results.push(
                    result
                        .values
                        .string("value")
                        .map(|v| v.chars().take(1024).collect()),
                );
            }
            debugger.command("-gdb-set may-call-functions on", deadline, active)?;
            Ok(results)
        })
    }

    pub(super) fn inspect(
        &mut self,
        frame: u32,
        active: &ActiveDebug,
    ) -> Result<DebugFrameVariables> {
        self.variables(frame, Instant::now() + DEBUG_TIMEOUT, active)
            .map_err(|error| error.with_phase(DebugPhase::Inspection))
    }

    pub(super) fn children(
        &mut self,
        reference: u32,
        active: &ActiveDebug,
    ) -> Result<Vec<DebugVariable>> {
        self.variable_children(reference, Instant::now() + DEBUG_TIMEOUT, active)
            .map_err(|error| error.with_phase(DebugPhase::Inspection))
    }

    fn set_breakpoints(
        &mut self,
        lines: &[u32],
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<()> {
        let removed = self
            .breakpoints
            .keys()
            .filter(|line| lines.binary_search(line).is_err())
            .copied()
            .collect::<Vec<_>>();
        for line in removed {
            if let Some(Some(id)) = self.breakpoints.remove(&line) {
                self.command(&format!("-break-delete {id}"), deadline, active)?;
            }
        }
        for line in lines {
            if self.breakpoints.contains_key(line) {
                continue;
            }
            let record = self.exchange(
                &format!("-break-insert solution.cpp:{line}"),
                deadline,
                active,
            )?;
            let id = match record.class.as_str() {
                "done" => record
                    .values
                    .get("bkpt")
                    .and_then(|breakpoint| breakpoint.number("number")),
                // GDB rejects lines without executable or debug information.
                "error" => None,
                _ => {
                    return Err(DebugError::failed(
                        "GDB could not set the requested breakpoint.",
                    ))
                }
            };
            self.breakpoints.insert(*line, id);
        }
        Ok(())
    }

    fn location(
        &mut self,
        stopped: mi::Value,
        entry: bool,
        active: &ActiveDebug,
    ) -> Result<DebugLocation> {
        let reason = match stopped.string("reason") {
            Some("exited-normally") => return Ok(DebugLocation::finished(DebugReason::Exited)),
            Some("exited-signalled") => return Ok(DebugLocation::finished(DebugReason::Signal)),
            Some("exited") => {
                let reason = if stopped
                    .string("exit-code")
                    .is_some_and(|code| code != "0" && code != "00")
                {
                    DebugReason::Exception
                } else {
                    DebugReason::Exited
                };
                return Ok(DebugLocation::finished(reason));
            }
            Some("breakpoint-hit")
                if self.terminate_breakpoint.is_some()
                    && stopped.number("bkptno") == self.terminate_breakpoint =>
            {
                DebugReason::Exception
            }
            Some("breakpoint-hit") if entry => DebugReason::Entry,
            Some("breakpoint-hit") => DebugReason::Breakpoint,
            Some("signal-received") => DebugReason::Signal,
            _ => DebugReason::Step,
        };
        let deadline = Instant::now() + DEBUG_TIMEOUT;
        let (frames, scope) = (|| {
            let frames = self.frames(deadline, active)?;
            let scope = match frames.first() {
                Some(frame) => self.variables(frame.id, deadline, active)?,
                None => DebugFrameVariables::default(),
            };
            Ok::<_, DebugError>((frames, scope))
        })()
        .map_err(|error| error.with_phase(DebugPhase::Inspection))?;
        self.terminating = matches!(reason, DebugReason::Exception);
        let exception =
            match reason {
                DebugReason::Exception => Some("std::terminate()".to_owned()),
                DebugReason::Signal => stopped.string("signal-name").map(|name| {
                    match stopped.string("signal-meaning") {
                        Some(meaning) => format!("{name} ({meaning})"),
                        None => name.to_owned(),
                    }
                }),
                _ => None,
            };
        Ok(DebugLocation {
            status: DebugStatus::Paused,
            reason,
            exception,
            line: draft_line(stopped.get("frame"))
                .or_else(|| frames.first().map(|frame| frame.line)),
            frames,
            scope,
        })
    }

    fn frames(&mut self, deadline: Instant, active: &ActiveDebug) -> Result<Vec<DebugFrame>> {
        let result = self.command("-stack-list-frames 0 63", deadline, active)?;
        Ok(result
            .list("stack")
            .filter_map(|value| {
                Some(DebugFrame {
                    id: value.number("level")?,
                    name: value.string("func")?.chars().take(160).collect(),
                    line: draft_line(Some(value))?,
                })
            })
            .collect())
    }

    fn in_frame<T>(
        &mut self,
        frame: u32,
        deadline: Instant,
        active: &ActiveDebug,
        operation: impl FnOnce(&mut Self) -> Result<T>,
    ) -> Result<T> {
        if frame != 0 {
            self.command(&format!("-stack-select-frame {frame}"), deadline, active)?;
        }
        let result = operation(self);
        if frame != 0 {
            self.command("-stack-select-frame 0", deadline, active)?;
        }
        result
    }

    fn execute(
        &mut self,
        command: &str,
        deadline: &mut Instant,
        active: &ActiveDebug,
    ) -> Result<mi::Value> {
        let token = self.send(command, active)?;
        wait_for_stop(&token, |phase| {
            let phase = if command.starts_with("-target-attach ") {
                DebugPhase::DebuggerReply
            } else {
                phase
            };
            self.transport.receive_poll(deadline, active, phase, || {
                #[cfg(windows)]
                if matches!(phase, DebugPhase::ProgramStop) {
                    if let Some(inferior) = &mut self.inferior {
                        inferior.poll_input(active)?;
                    }
                }
                Ok(())
            })
        })
        .map_err(|error| command_error(command, error))
    }

    fn command(
        &mut self,
        command: &str,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<mi::Value> {
        Self::accept(self.exchange(command, deadline, active)?)
    }

    fn accept(result: mi::Record) -> Result<mi::Value> {
        match result.class.as_str() {
            "done" | "running" => Ok(result.values),
            _ => Err(DebugError::failed(
                result
                    .values
                    .string("msg")
                    .unwrap_or("GDB rejected the command."),
            )),
        }
    }

    fn exchange(
        &mut self,
        command: &str,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<mi::Record> {
        self.exchange_with_console(command, deadline, active, |_| {})
    }

    fn exchange_with_console(
        &mut self,
        command: &str,
        deadline: Instant,
        active: &ActiveDebug,
        mut on_console: impl FnMut(&str),
    ) -> Result<mi::Record> {
        let prefix = format!("{}^", self.send(command, active)?);
        loop {
            let line = self
                .transport
                .receive(deadline, active, DebugPhase::DebuggerReply)
                .map_err(|error| command_error(command, error))?;
            if let Some(record) = line.trim_end().strip_prefix(&prefix) {
                return mi::record(record);
            }
            if let Some(message) = line.trim_end().strip_prefix('~') {
                if let Some(message) = mi::console_text(message) {
                    on_console(&message);
                }
            }
        }
    }

    fn send(&mut self, command: &str, active: &ActiveDebug) -> Result<String> {
        self.token += 1;
        let token = self.token.to_string();
        self.transport.send(&format!("{token}{command}"), active)?;
        Ok(token)
    }
}

fn read_only_watch(expression: &str) -> bool {
    if ["++", "--", "/*", "//", ">>=", "<<="]
        .iter()
        .any(|s| expression.contains(s))
        || expression.contains([';', '$', '{', '}', '@', '\\'])
    {
        return false;
    }
    let bytes = expression.as_bytes();
    bytes.iter().enumerate().all(|(i, &b)| {
        b != b'='
            || bytes.get(i + 1) == Some(&b'=')
            || (i > 0 && matches!(bytes[i - 1], b'=' | b'!' | b'<' | b'>'))
    })
}

fn command_error(command: &str, mut error: DebugError) -> DebugError {
    if error.code == "debug_timeout" {
        let operation = if command.starts_with("-gdb-set ") {
            Some(command)
        } else {
            command.split_ascii_whitespace().next()
        };
        if let Some(operation) = operation {
            error.message = format!("{} (GDB command {operation})", error.message);
        }
    }
    error
}

fn wait_for_stop(
    token: &str,
    mut receive: impl FnMut(DebugPhase) -> Result<String>,
) -> Result<mi::Value> {
    let reply = format!("{token}^");
    let mut phase = DebugPhase::DebuggerReply;
    loop {
        let line = receive(phase)?;
        let line = line.trim_end();
        // A stop can be delivered before GDB's command result. Keep watching
        // for it from the moment the execution command is written.
        if let Some(fields) = mi::exec_fields(line, token, "stopped") {
            return mi::fields(fields);
        }
        if let Some(record) = line.strip_prefix(&reply) {
            Debugger::accept(mi::record(record)?)?;
            phase = DebugPhase::ProgramStop;
        } else if mi::exec_fields(line, token, "running").is_some() {
            phase = DebugPhase::ProgramStop;
        }
    }
}

fn draft_line(frame: Option<&mi::Value>) -> Option<u32> {
    let frame = frame?;
    if is_draft_file(frame.string("file")?) {
        frame.number("line")
    } else {
        None
    }
}

fn is_draft_file(filename: &str) -> bool {
    filename.rsplit(['/', '\\']).next() == Some("solution.cpp")
}

#[cfg(test)]
mod tests {
    #[cfg(windows)]
    use super::super::{input, DebugStepRequest};
    use super::super::{tests::GDB_TEST, DebugSession, DebugStartRequest, EditorLanguage};
    use super::*;

    #[test]
    #[ignore = "requires local GDB, g++ and permission to debug the compiled draft"]
    fn cpp_pages_bool_arrays_and_packed_vectors() {
        let _gdb = GDB_TEST.lock().unwrap();
        let active = ActiveDebug {
            id: 1,
            ..Default::default()
        };
        let request = DebugStartRequest {
            source_path: None,
            python_imports: None,
            session_id: active.id,
            language: EditorLanguage::Cpp,
            source: concat!(
                "#include <vector>\n",
                "int main() {\n",
                "    bool raw[225];\n",
                "    std::vector<bool> vis(225), empty;\n",
                "    for (int i = 0; i < 225; ++i) vis[i] = raw[i] = i % 3 == 0 || i >= 192;\n",
                "    return raw[0];\n",
                "}\n",
            )
            .into(),
            stdin: String::new(),
            breakpoints: vec![6],
        };
        let (mut session, paused) =
            DebugSession::start(request, &active, &Pool::default()).unwrap();
        let reference = |name| {
            paused
                .location
                .scope
                .variables
                .iter()
                .find(|row| row.name == name)
                .unwrap()
                .reference
                .unwrap()
        };
        assert!(session
            .children(reference("empty"), &active)
            .unwrap()
            .is_empty());
        for name in ["raw", "vis"] {
            let mut rows = session.children(reference(name), &active).unwrap();
            for _ in 0..2 {
                let next = rows.pop().unwrap().next_reference.unwrap();
                rows.extend(session.children(next, &active).unwrap());
            }
            assert_eq!(rows.len(), 225, "{name}");
            for (i, row) in rows.iter().enumerate() {
                assert_eq!(row.name, format!("[{i}]"));
                let expected = i % 3 == 0 || i >= 192;
                // Some libstdc++ Python printers expose vector<bool> as 0/1.
                if name == "vis" && row.r#type != "bool" {
                    assert_eq!(row.value, u8::from(expected).to_string(), "{name}[{i}]");
                } else {
                    assert_eq!(row.r#type, "bool");
                    assert_eq!(row.value, expected.to_string(), "{name}[{i}]");
                }
            }
        }
    }

    #[test]
    #[ignore = "requires local GDB, g++ and permission to debug the compiled draft"]
    fn cpp_pages_locals_globals_and_fields() {
        let _gdb = GDB_TEST.lock().unwrap();
        let declarations = |prefix: &str, count: usize| {
            (0..count)
                .map(|i| format!("int {prefix}{i} = {i}; "))
                .collect::<String>()
        };
        let source = format!(
            "{}\nstruct Item {{ {} private: {} }};\nint main() {{\n{}\nItem item;\nreturn local1;\n}}\n",
            declarations("global", 200),
            declarations("pub", 120),
            declarations("priv", 80),
            declarations("local", 255),
        );
        let active = ActiveDebug {
            id: 1,
            ..Default::default()
        };
        let request = DebugStartRequest {
            source_path: None,
            python_imports: None,
            session_id: active.id,
            language: EditorLanguage::Cpp,
            source,
            stdin: String::new(),
            breakpoints: vec![6],
        };
        let (mut session, paused) =
            DebugSession::start(request, &active, &Pool::default()).unwrap();
        let two_pages =
            |session: &mut DebugSession, mut first: Vec<DebugVariable>, page_size: usize| {
                assert_eq!(first.len(), page_size + 1);
                let next = first.pop().unwrap().next_reference.unwrap();
                let second = session.children(next, &active).unwrap();
                assert_eq!(second.len(), page_size);
                assert!(second.iter().all(|row| row.next_reference.is_none()));
                first.extend(second);
                first
            };
        let scope = paused.location.scope;
        let locals = two_pages(&mut session, scope.variables, 128);
        let item = locals.iter().find(|row| row.name == "item").unwrap();
        let fields = session.children(item.reference.unwrap(), &active).unwrap();
        let fields = two_pages(&mut session, fields, 100);
        let globals = session
            .children(scope.globals_reference.unwrap(), &active)
            .unwrap();
        let globals = two_pages(&mut session, globals, 100);
        for (rows, prefix, count) in [
            (&locals, "local", 255),
            (&globals, "global", 200),
            (&fields, "pub", 120),
            (&fields, "priv", 80),
        ] {
            for i in 0..count {
                let name = format!("{prefix}{i}");
                let row = rows.iter().find(|row| row.name == name).unwrap();
                assert_eq!(row.value, i.to_string(), "{name}");
            }
        }
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires local GDB, g++ and permission to attach to the compiled draft"]
    fn interactive_cpp_stdin_waits_across_breakpoints_and_accepts_eof() {
        let _gdb = GDB_TEST.lock().unwrap();
        let (active, requests) = input::tests::interactive();
        let request = DebugStartRequest {
            source_path: None,
            python_imports: None,
            session_id: active.id,
            language: EditorLanguage::Cpp,
            source: concat!(
                "#include <iostream>\n",
                "#include <cstdio>\n",
                "#include <windows.h>\n",
                "int main() {\n",
                "  int a, b, c;\n",
                "  Sleep(220);\n",
                "  for (DWORD t = GetTickCount(); GetTickCount() - t < 220;) {}\n",
                "  std::printf(\"a? \"); std::scanf(\"%d\", &a);\n",
                "  std::cout << \"b? \"; std::cin >> b;\n",
                "  std::ios::sync_with_stdio(false);\n",
                "  std::cout << \"c? \"; std::cin >> c;\n",
                "  std::cout << a+b+c << std::endl;\n",
                "  std::string tail; std::cin >> tail;\n",
                "  if (tail.size() != 131072) return 2;\n",
                "  if (std::cin >> c) return 1;\n",
                "}\n"
            )
            .into(),
            stdin: String::new(),
            breakpoints: vec![9],
        };
        let pool = Pool::default();
        std::thread::scope(|scope| {
            let worker = scope.spawn(|| {
                let (mut session, paused) = DebugSession::start(request, &active, &pool).unwrap();
                assert_eq!(paused.location.line, Some(9));
                let resume = DebugStepRequest {
                    session_id: active.id,
                    action: DebugAction::Continue,
                    breakpoints: vec![12],
                };
                // Pause with more bytes left in the line than fit in a pipe.
                let paused = session.step(&resume, &active).unwrap();
                assert_eq!(paused.location.line, Some(12));
                session.step(&resume, &active).unwrap()
            });
            let mut prompts = vec![];
            let long_line = format!("16 {}\n", "x".repeat(131072));
            for line in [Some("12\n"), Some("14\n"), Some(long_line.as_str()), None] {
                let event = requests.recv_timeout(DEBUG_TIMEOUT * 4).unwrap();
                prompts.push(event.stdout);
                active.submit_input(line.map(str::to_owned)).unwrap();
            }
            let result = worker.join().unwrap();
            assert!(matches!(result.location.reason, DebugReason::Exited));
            assert_eq!(result.stdout.trim(), "a? b? c? 42");
            assert_eq!(&prompts[..3], &["a? ", "a? b? ", "a? b? c? "]);
        });
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires local GDB, g++ and permission to attach to the compiled draft"]
    fn interactive_cpp_stdin_can_cancel_a_pending_read() {
        let _gdb = GDB_TEST.lock().unwrap();
        let (active, requests) = input::tests::interactive();
        let request = DebugStartRequest {
            source_path: None,
            python_imports: None,
            session_id: active.id,
            language: EditorLanguage::Cpp,
            source: "#include <cstdio>\nint main() {\n std::getchar();\n return 0;\n}\n".into(),
            stdin: String::new(),
            breakpoints: vec![4],
        };
        std::thread::scope(|scope| {
            let worker = scope.spawn(|| DebugSession::start(request, &active, &Pool::default()));
            let waiting = requests.recv_timeout(DEBUG_TIMEOUT * 4);
            active.cancel();
            assert!(waiting.is_ok());
            assert!(
                matches!(worker.join().unwrap(), Err(error) if error.code == "debug_cancelled")
            );
        });
    }

    #[test]
    fn execution_keeps_an_early_stop_before_the_command_reply() {
        let mut events = [
            "23*stopped,reason=\"breakpoint-hit\",frame={line=\"7\"}",
            "23^running",
        ]
        .into_iter();
        let stopped = wait_for_stop("23", |phase| {
            assert!(matches!(phase, DebugPhase::DebuggerReply));
            Ok(events.next().expect("both MI events were consumed").into())
        })
        .unwrap();
        assert_eq!(stopped.string("reason"), Some("breakpoint-hit"));
        assert_eq!(
            stopped.get("frame").and_then(|frame| frame.number("line")),
            Some(7)
        );
        assert_eq!(events.next(), Some("23^running"));
    }

    #[test]
    fn execution_waits_for_the_stop_after_the_command_reply() {
        let mut events = [
            ("23^running", false),
            ("24*stopped,reason=\"breakpoint-hit\"", true),
            ("*stopped,reason=\"exited-normally\"", true),
        ]
        .into_iter();
        let stopped = wait_for_stop("23", |phase| {
            let (event, program_running) = events.next().expect("expected another MI event");
            assert_eq!(matches!(phase, DebugPhase::ProgramStop), program_running);
            Ok(event.into())
        })
        .unwrap();
        assert_eq!(stopped.string("reason"), Some("exited-normally"));
    }
}
