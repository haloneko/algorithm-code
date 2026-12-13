use super::{
    lsp::{Client, Diagnostic},
    process::hidden_command,
    toolchain::{find_python, find_ruff},
};
use serde_json::{json, Value};
use std::{process::Command, time::Duration};
use tauri::State;
use tokio::{
    sync::{mpsc, oneshot, Mutex},
    time::timeout,
};

const URI: &str = "untitled:algorithm-code.py";
const SERVER: &str = concat!(
    include_str!("python_diagnostics.py"),
    "\n",
    include_str!("python_lsp.py"),
    "\nserve(diagnostics)\n"
);

// Skip style and unused-name warnings while a solution is still being written.
const RULES: &[&str] = &[
    "F621", "F622", "F631", "F632", "F634", "F701", "F702", "F704", "F706", "F707", "F821", "F823",
];

#[derive(Clone, Copy)]
enum Backend {
    Ruff,
    Python,
}

// Ruff's default target can predate builtins present in the runner, e.g. ExceptionGroup.
async fn python_target() -> Option<String> {
    let mut command = tokio::process::Command::from(hidden_command(&find_python()?));
    let probe = command
        .args(["-I", "-S", "--version"])
        .kill_on_drop(true)
        .output();
    let version = timeout(Duration::from_millis(800), probe)
        .await
        .ok()?
        .ok()?;
    let output = std::str::from_utf8(&version.stdout).ok()?.trim();
    let minor: u8 = output
        .strip_prefix("Python 3.")?
        .split('.')
        .next()?
        .parse()
        .ok()?;
    Some(format!("py3{minor}"))
}

impl Backend {
    async fn command(self) -> Option<(Command, Value)> {
        match self {
            Self::Ruff => {
                let mut cmd = hidden_command(&find_ruff()?);
                cmd.args(["server", "--isolated"])
                    .current_dir(std::env::temp_dir());
                let mut settings = json!({
                    "fixAll": false, "organizeImports": false, "lint": {"select": RULES}
                });
                if let Some(target) = python_target().await {
                    settings["configuration"] = json!({"target-version": target});
                }
                Some((cmd, json!({ "settings": settings })))
            }
            Self::Python => {
                let mut cmd = hidden_command(&find_python()?);
                cmd.args(["-I", "-S", "-B", "-u", "-X", "utf8", "-c", SERVER]);
                Some((cmd, Value::Null))
            }
        }
    }

    async fn start(self) -> Option<Client> {
        let (command, options) = self.command().await?;
        Client::start(command, options, "python", URI).await.ok()
    }
}

#[derive(Default)]
struct Session {
    server: Option<(Backend, Client)>,
}

impl Session {
    async fn check(&mut self, source: &str) -> Option<Vec<Diagnostic>> {
        let candidates: &[Backend] = match self.server {
            Some((Backend::Python, _)) => &[Backend::Python],
            _ => &[Backend::Ruff, Backend::Python],
        };
        for &backend in candidates {
            // A failed or timed-out exchange invalidates the stream. Dropping the
            // client kills its child, so the next request gets a fresh connection.
            let result = timeout(Duration::from_secs(3), async {
                let mut client = match self.server.take() {
                    Some((_, client)) => client,
                    None => backend.start().await?,
                };
                let mut items = client.diagnostics(source).await.ok()?;
                items.retain(|item| {
                    item.code == "invalid-syntax" || RULES.contains(&item.code.as_str())
                });
                // Leave headroom for implicit core-mode names filtered by the editor.
                items.truncate(512);
                self.server = Some((backend, client));
                Some(items)
            })
            .await;
            if let Ok(Some(items)) = result {
                return Some(items);
            }
        }
        None
    }
}

type Reply = Option<Vec<Diagnostic>>;
type Request = (String, oneshot::Sender<Reply>);

#[derive(Default)]
pub(crate) struct PythonDiagnostics(Mutex<Option<mpsc::Sender<Request>>>);

impl PythonDiagnostics {
    pub(crate) async fn restart(&self) {
        // Close the fallback worker after queued checks finish.
        self.0.lock().await.take();
    }
}

// Share one process across tabs. It starts on the first non-empty Python edit
// and releases its memory after a minute without requests.
async fn worker(mut requests: mpsc::Receiver<Request>) {
    let mut session = Session::default();
    while let Ok(Some((source, reply))) = timeout(Duration::from_secs(60), requests.recv()).await {
        let _ = reply.send(session.check(&source).await);
    }
    drop(requests);
    if let Some((_, client)) = session.server {
        let _ = timeout(Duration::from_millis(500), client.shutdown()).await;
    }
}

#[tauri::command]
pub(crate) async fn python_diagnostics(
    source: String,
    state: State<'_, PythonDiagnostics>,
) -> Result<Reply, String> {
    if source.len() > super::MAX_SOURCE_BYTES {
        return Ok(None);
    }
    if source.trim().is_empty() {
        return Ok(Some(Vec::new()));
    }
    let (reply, response) = oneshot::channel();
    let mut worker_tx = state.0.lock().await;
    let request = (source, reply);
    let pending = match worker_tx.as_ref() {
        Some(tx) => tx.send(request).await.err().map(|err| err.0),
        None => Some(request),
    };
    if let Some(request) = pending {
        let (tx, rx) = mpsc::channel(8);
        tx.try_send(request).map_err(|err| err.to_string())?;
        *worker_tx = Some(tx);
        tauri::async_runtime::spawn(worker(rx));
    }
    drop(worker_tx);
    response.await.map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exercise(backend: Backend) {
        tauri::async_runtime::block_on(async {
            timeout(Duration::from_secs(10), async {
                let Some((command, options)) = backend.command().await else {
                    return;
                };
                let supports_groups = options["settings"]["configuration"]["target-version"]
                    .as_str()
                    .and_then(|v| v.strip_prefix("py3")?.parse::<u8>().ok())
                    .is_some_and(|minor| minor >= 11);
                let mut client = Client::start(command, options, "python", URI)
                    .await
                    .unwrap();
                let draft = "import os\nprint('😀', 未声明)";
                let errors = client.diagnostics(draft).await.unwrap();
                assert_eq!(errors.len(), 1, "{errors:?}");
                assert_eq!(errors[0].code, "F821");
                assert_eq!(errors[0].range.start.line, 1);
                assert_eq!(errors[0].range.start.character, 12);
                assert_eq!(errors[0].range.end.character, 15);

                let errors = client.diagnostics("if True\n    pass").await.unwrap();
                assert_eq!(errors[0].code, "invalid-syntax");
                let valid = "def solve(a):\n    return [x for x in a if x]\nraise RuntimeError()";
                assert!(client.diagnostics(valid).await.unwrap().is_empty());
                if supports_groups {
                    assert!(client
                        .diagnostics("print(ExceptionGroup)")
                        .await
                        .unwrap()
                        .is_empty());
                }
                client.shutdown().await.unwrap();
            })
            .await
            .unwrap();
        });
    }

    #[test]
    fn bundled_server_updates_the_unsaved_document() {
        exercise(Backend::Python);
    }

    #[test]
    fn ruff_server_updates_the_unsaved_document() {
        exercise(Backend::Ruff);
    }

    #[test]
    fn shared_worker_keeps_replies_separate_across_tabs() {
        if find_python().is_none() && find_ruff().is_none() {
            return;
        }
        tauri::async_runtime::block_on(async {
            let (tx, rx) = mpsc::channel(2);
            let (a, first) = oneshot::channel();
            let (b, second) = oneshot::channel();
            tx.send(("x = 1\nprint(x)".to_owned(), a)).await.unwrap();
            tx.send(("print(x)".to_owned(), b)).await.unwrap();
            drop(tx);
            worker(rx).await;
            assert!(first.await.unwrap().unwrap().is_empty());
            assert_eq!(second.await.unwrap().unwrap()[0].code, "F821");
        });
    }
}
