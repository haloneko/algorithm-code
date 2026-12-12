use std::{
    path::Path,
    sync::{mpsc, Mutex},
};

use serde::Serialize;
use tauri::ipc::Channel;

use super::{
    check_output_size, read_output, ActiveDebug, DebugError, Result, CANCEL_POLL, MAX_DRAFT_BYTES,
};

#[derive(Serialize)]
#[cfg_attr(test, derive(serde::Deserialize))]
#[serde(rename_all = "camelCase")]
pub(super) struct DebugInputRequest {
    pub(super) session_id: u64,
    pub(super) stdout: String,
    pub(super) stderr: String,
}

// A start or step command holds the debugger's session lock until the next stop.
// Input must remain available independently while that command is in flight.
pub(super) struct DebugInput {
    channel: Channel<DebugInputRequest>,
    state: Mutex<InputState>,
}

#[derive(Default)]
struct InputState {
    pending: Option<mpsc::Sender<Option<String>>>,
    bytes: usize,
    closed: bool,
}

impl DebugInput {
    pub(super) fn new(channel: Channel<DebugInputRequest>) -> Self {
        Self {
            channel,
            state: Mutex::default(),
        }
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, InputState>> {
        self.state
            .lock()
            .map_err(|_| DebugError::failed("Debug input is unavailable."))
    }
}

impl ActiveDebug {
    pub(super) fn interactive(&self) -> bool {
        self.input.is_some()
    }

    fn terminal(&self) -> Result<&DebugInput> {
        self.input
            .as_ref()
            .ok_or_else(|| DebugError::invalid("This session uses predefined input."))
    }

    pub(super) fn request_input(&self, root: &Path) -> Result<Option<String>> {
        self.check_cancelled()?;
        check_output_size(root)?;
        let input = self.terminal()?;
        let (sender, receiver) = mpsc::channel();
        {
            let mut state = input.lock()?;
            if state.closed {
                return Ok(None);
            }
            if state.pending.is_some() {
                return Err(DebugError::busy());
            }
            state.pending = Some(sender);
        }
        input
            .channel
            .send(DebugInputRequest {
                session_id: self.id,
                stdout: read_output(&root.join("output.txt")),
                stderr: read_output(&root.join("error.txt")),
            })
            .map_err(|error| DebugError::failed(error.to_string()))?;
        loop {
            self.check_cancelled()?;
            match receiver.recv_timeout(CANCEL_POLL) {
                Ok(text) => return Ok(text),
                Err(mpsc::RecvTimeoutError::Timeout) => check_output_size(root)?,
                Err(mpsc::RecvTimeoutError::Disconnected) => return Err(DebugError::cancelled()),
            }
        }
    }

    pub(super) fn submit_input(&self, text: Option<String>) -> Result<()> {
        self.check_cancelled()?;
        let mut state = self.terminal()?.lock()?;
        let bytes = text.as_ref().map_or(0, String::len);
        if state.bytes + bytes > MAX_DRAFT_BYTES {
            return Err(DebugError::new("input_too_large", "Input exceeds 256 KiB."));
        }
        if let Some(line) = text.as_deref() {
            if line
                .strip_suffix('\n')
                .is_none_or(|body| body.contains(['\r', '\n']))
            {
                return Err(DebugError::invalid("Send one input line at a time."));
            }
        }
        let sender = state
            .pending
            .take()
            .ok_or_else(|| DebugError::invalid("The debug program is not waiting for input."))?;
        state.bytes += bytes;
        state.closed = text.is_none();
        sender.send(text).map_err(|_| DebugError::cancelled())
    }
}

#[cfg(test)]
pub(super) mod tests {
    use std::sync::{mpsc::Receiver, Arc};

    use tauri::ipc::InvokeResponseBody;

    use super::*;
    use crate::editor_debug::DEBUG_TIMEOUT;

    pub fn interactive() -> (Arc<ActiveDebug>, Receiver<DebugInputRequest>) {
        let (sender, requests) = mpsc::channel();
        let channel = Channel::new(move |body| {
            let InvokeResponseBody::Json(json) = body else {
                panic!("Expected an input request");
            };
            sender.send(serde_json::from_str(&json).unwrap()).unwrap();
            Ok(())
        });
        let active = Arc::new(ActiveDebug {
            id: 1,
            input: Some(DebugInput::new(channel)),
            ..Default::default()
        });
        (active, requests)
    }

    #[test]
    fn accepts_only_pending_input_and_enforces_the_session_budget() {
        let (active, requests) = interactive();
        let directory = tempfile::tempdir().unwrap();
        assert!(active.submit_input(Some("early\n".into())).is_err());
        let worker_state = Arc::clone(&active);
        let worker = std::thread::spawn(move || {
            let root = directory.path();
            assert_eq!(worker_state.request_input(root).unwrap().unwrap(), "ok\n");
            assert_eq!(worker_state.request_input(root).unwrap(), None);
            assert_eq!(worker_state.request_input(root).unwrap(), None);
        });
        requests.recv_timeout(DEBUG_TIMEOUT).unwrap();
        assert!(active.submit_input(Some("missing newline".into())).is_err());
        assert!(active.submit_input(Some("a\nb\n".into())).is_err());
        assert!(active.submit_input(Some("a\rb\n".into())).is_err());
        active.submit_input(Some("ok\n".into())).unwrap();
        requests.recv_timeout(DEBUG_TIMEOUT).unwrap();
        let too_long = "x".repeat(MAX_DRAFT_BYTES - 1) + "\n";
        assert_eq!(
            active.submit_input(Some(too_long)).unwrap_err().code,
            "input_too_large"
        );
        active.submit_input(None).unwrap();
        worker.join().unwrap();
        assert!(requests.try_recv().is_err());
    }
}
