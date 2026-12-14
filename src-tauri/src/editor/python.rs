use super::{
    lsp::{Client, Diagnostic, DiagnosticsWorker, Reply, Request},
    process::hidden_command,
    toolchain::{find_pyright, find_python},
};
use serde_json::{json, Value};
use std::{process::Command, time::Duration};
use tauri::State;
use tokio::{sync::mpsc, time::timeout};

const URI: &str = "untitled:algorithm-code.py";
const SERVER: &str = concat!(
    include_str!("python_diagnostics.py"),
    "\n",
    include_str!("python_lsp.py"),
    "\nserve(diagnostics)\n"
);

#[derive(Clone, Copy)]
enum Backend {
    Pyright,
    Python,
}

impl Backend {
    fn command(self) -> Option<(Command, Value)> {
        match self {
            Self::Pyright => {
                let mut cmd = find_pyright()?.server();
                cmd.arg("--stdio").current_dir(std::env::temp_dir());
                let settings = json!({"python": {
                    "pythonPath": find_python(),
                    "analysis": {"typeCheckingMode": "basic", "diagnosticMode": "openFilesOnly"}
                }});
                Some((cmd, settings))
            }
            Self::Python => {
                let mut cmd = hidden_command(&find_python()?);
                cmd.args(["-I", "-S", "-B", "-u", "-X", "utf8", "-c", SERVER]);
                Some((cmd, Value::Null))
            }
        }
    }

    async fn start(self) -> Option<Client> {
        let (command, options) = self.command()?;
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
            _ => &[Backend::Pyright, Backend::Python],
        };
        for &backend in candidates {
            // A failed or timed-out exchange invalidates the stream. Dropping the
            // client kills its child, so the next request gets a fresh connection.
            let result = timeout(Duration::from_secs(8), async {
                let mut client = match self.server.take() {
                    Some((_, client)) => client,
                    None => backend.start().await?,
                };
                let mut items = client.diagnostics(source).await.ok()?;
                items.retain(|item| matches!(item.severity, 1 | 2));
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

#[derive(Default)]
pub(crate) struct PythonDiagnostics(DiagnosticsWorker);
impl PythonDiagnostics {
    pub(crate) async fn restart(&self) {
        self.0.restart().await;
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
    state.0.check(source, worker).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::oneshot;

    fn exercise(backend: Backend) {
        tauri::async_runtime::block_on(async {
            timeout(Duration::from_secs(10), async {
                let Some((command, options)) = backend.command() else {
                    return;
                };
                let mut client = Client::start(command, options, "python", URI)
                    .await
                    .unwrap();
                let draft = "import os\nprint('😀', 未声明)";
                let errors = client.diagnostics(draft).await.unwrap();
                assert_eq!(errors.len(), 1, "{errors:?}");
                assert_eq!(
                    errors[0].code,
                    if matches!(backend, Backend::Pyright) {
                        "reportUndefinedVariable"
                    } else {
                        "F821"
                    }
                );
                assert_eq!(errors[0].range.start.line, 1);
                assert_eq!(errors[0].range.start.character, 12);
                assert_eq!(errors[0].range.end.character, 15);

                let errors = client.diagnostics("if True\n    pass").await.unwrap();
                assert_eq!(errors[0].severity, 1);
                let valid = "def solve(a):\n    return [x for x in a if x]\nraise RuntimeError()";
                assert!(client.diagnostics(valid).await.unwrap().is_empty());
                if matches!(backend, Backend::Pyright) {
                    let errors = client.diagnostics("a=[]\na.aa()").await.unwrap();
                    assert_eq!(errors[0].code, "reportAttributeAccessIssue");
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
    fn pyright_server_updates_the_unsaved_document() {
        exercise(Backend::Pyright);
    }

    #[test]
    fn shared_worker_keeps_replies_separate_across_tabs() {
        if find_python().is_none() && find_pyright().is_none() {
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
            assert!(matches!(
                second.await.unwrap().unwrap()[0].code.as_str(),
                "F821" | "reportUndefinedVariable"
            ));
        });
    }
}
