use std::{
    fs,
    io::{self, Write},
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
    path::{Path, PathBuf},
    process::{ChildStdin, Stdio},
    thread,
    time::{Duration, Instant},
};

use super::super::{
    hidden_command, ActiveDebug, DebugError, DebugPhase, DebugProcess, Result, DEBUG_TIMEOUT,
};

const READY_POLL: Duration = Duration::from_millis(5);

#[link(name = "kernel32")]
extern "system" {
    fn OpenThread(access: u32, inherit: i32, id: u32) -> RawHandle;
    fn GetProcessIdOfThread(thread: RawHandle) -> u32;
    fn GetThreadIOPendingFlag(thread: RawHandle, pending: *mut i32) -> i32;
}

pub(super) struct Inferior {
    process: DebugProcess,
    directory: PathBuf,
    main_thread: Option<OwnedHandle>,
    io_pending: bool,
    writing: Option<thread::JoinHandle<io::Result<ChildStdin>>>,
}

impl Inferior {
    pub(super) fn start(root: &Path, binary: &str, active: &ActiveDebug) -> Result<Self> {
        active.check_cancelled()?;
        let mut command = hidden_command(&root.join(binary));
        if active.interactive() {
            command
                .env("ALGORITHM_CODE_DEBUG_INPUT", "1")
                .stdin(Stdio::piped());
        } else {
            command
                .env_remove("ALGORITHM_CODE_DEBUG_INPUT")
                .stdin(Stdio::null());
        }
        let process = command
            .current_dir(root)
            .env("ALGORITHM_CODE_DEBUG_WAIT", "1")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| {
                DebugError::failed(format!("Could not start the compiled program. {error}"))
            })?;
        let mut inferior = Self {
            process: DebugProcess(process),
            directory: root.to_owned(),
            main_thread: None,
            io_pending: false,
            writing: None,
        };
        let ready = root.join("debug-ready");
        let deadline = Instant::now() + DEBUG_TIMEOUT;
        loop {
            active.check_cancelled()?;
            if let Some(status) = inferior.process.0.try_wait()? {
                return Err(DebugError::failed(format!(
                    "The compiled program exited before GDB attached ({status})."
                )));
            }
            if let Some(id) = fs::read_to_string(&ready)
                .ok()
                .and_then(|line| line.trim().parse().ok())
            {
                if active.interactive() {
                    const THREAD_QUERY_INFORMATION: u32 = 0x0040;
                    // The child writes its thread ID before entering the startup gate.
                    let handle = unsafe { OpenThread(THREAD_QUERY_INFORMATION, 0, id) };
                    if handle.is_null() {
                        return Err(io::Error::last_os_error().into());
                    }
                    // OpenThread returned a new owned handle with query-only access.
                    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
                    if unsafe { GetProcessIdOfThread(handle.as_raw_handle()) } != inferior.id() {
                        return Err(DebugError::failed("Invalid C++ debug thread."));
                    }
                    inferior.main_thread = Some(handle);
                }
                return Ok(inferior);
            }
            if Instant::now() >= deadline {
                let phase = DebugPhase::ProgramStart;
                return Err(DebugError::timeout(phase, phase.timeout_message()));
            }
            thread::sleep(READY_POLL);
        }
    }

    pub(super) fn id(&self) -> u32 {
        self.process.0.id()
    }

    pub(super) fn release(&self) -> Result<()> {
        fs::write(self.directory.join("debug-start"), b"")?;
        Ok(())
    }

    pub(super) fn poll_input(&mut self, active: &ActiveDebug) -> Result<()> {
        let Some(main_thread) = &self.main_thread else {
            return Ok(());
        };
        if let Some(write) = self.writing.take() {
            if !write.is_finished() {
                self.writing = Some(write);
                return Ok(());
            }
            self.process.0.stdin = Some(write.join().expect("write debug input")?);
        }
        // Both scanf and cin can block in the CRT. Require two consecutive
        // polls to avoid prompting for brief file I/O while the program runs.
        let mut pending = 0;
        // The main thread handle and output pointer stay valid throughout the call.
        if unsafe { GetThreadIOPendingFlag(main_thread.as_raw_handle(), &mut pending) } == 0 {
            return Err(io::Error::last_os_error().into());
        }
        let still_pending = self.io_pending && pending != 0;
        self.io_pending = pending != 0;
        if !still_pending {
            return Ok(());
        }
        self.io_pending = false;
        let Some(mut stdin) = self.process.0.stdin.take() else {
            return Ok(());
        };
        if let Some(line) = active.request_input(&self.directory)? {
            // Large writes can outlive the read if GDB hits another breakpoint.
            // Keep the command thread free to process stops and cancellation.
            self.writing = Some(thread::Builder::new().spawn(move || {
                stdin.write_all(line.as_bytes())?;
                Ok(stdin)
            })?);
        } else {
            self.main_thread = None;
        }
        Ok(())
    }
}
