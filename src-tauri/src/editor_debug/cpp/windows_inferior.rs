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
    main_thread_id: u32,
    io_pending: bool,
    writing: Option<thread::JoinHandle<io::Result<ChildStdin>>>,
}

impl Inferior {
    pub(super) fn start(root: &Path, binary: &Path, active: &ActiveDebug) -> Result<Self> {
        active.check_cancelled()?;
        let ready = root.join("debug-ready");
        let start = root.join("debug-start");
        let _ = fs::remove_file(&ready);
        let _ = fs::remove_file(&start);
        let mut command = hidden_command(binary);
        command.stdin(Stdio::piped());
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
            main_thread_id: 0,
            io_pending: false,
            writing: None,
        };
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
                inferior.main_thread_id = id;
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

    pub(super) fn release(&mut self, directory: &Path, interactive: bool) -> Result<()> {
        if interactive {
            const THREAD_QUERY_INFORMATION: u32 = 0x0040;
            let handle = unsafe { OpenThread(THREAD_QUERY_INFORMATION, 0, self.main_thread_id) };
            if handle.is_null() {
                return Err(io::Error::last_os_error().into());
            }
            // OpenThread returned a new owned handle with query-only access.
            let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
            if unsafe { GetProcessIdOfThread(handle.as_raw_handle()) } != self.id() {
                return Err(DebugError::failed("Invalid C++ debug thread."));
            }
            self.main_thread = Some(handle);
        }
        let directory = directory
            .to_str()
            .ok_or_else(|| DebugError::failed("The debug directory is not a UTF-8 path."))?;
        fs::write(
            self.directory.join("debug-start"),
            format!("{}\n{}\n", if interactive { '1' } else { '0' }, directory),
        )?;
        self.directory = directory.into();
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
