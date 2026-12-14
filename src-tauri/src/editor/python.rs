use super::{
    lsp::{Client, Diagnostic, Reply, Worker},
    process::hidden_command,
    toolchain::{find_pyright, find_python},
};
use serde_json::{json, Value};
use std::{process::Command, time::Duration};
use tauri::State;
use tokio::{sync::mpsc, time::timeout};

type Request = (String, &'static str, tokio::sync::oneshot::Sender<Reply>);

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

    async fn start(self, locale: &str) -> Option<Client> {
        let (command, options) = self.command()?;
        Client::start(command, options, "python", URI, locale)
            .await
            .ok()
    }
}

#[derive(Default)]
struct Session {
    server: Option<(Backend, Client)>,
    locale: &'static str,
}

impl Session {
    async fn check(&mut self, source: &str, locale: &'static str) -> Option<Vec<Diagnostic>> {
        // Pyright reads the diagnostic language only during LSP initialization.
        if self.locale != locale {
            self.locale = locale;
            if let Some((Backend::Pyright, _)) = &self.server {
                self.server = None;
            }
        }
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
                    None => backend.start(locale).await?,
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
pub(crate) struct PythonDiagnostics(Worker<Request>);
impl PythonDiagnostics {
    pub(crate) async fn restart(&self) {
        self.0.restart().await;
    }
}

// Share one process across tabs. It starts on the first non-empty Python edit
// and releases its memory after a minute without requests.
async fn worker(mut requests: mpsc::Receiver<Request>) {
    let mut session = Session::default();
    while let Ok(Some((source, locale, reply))) =
        timeout(Duration::from_secs(60), requests.recv()).await
    {
        let _ = reply.send(session.check(&source, locale).await);
    }
    drop(requests);
    if let Some((_, client)) = session.server {
        let _ = timeout(Duration::from_millis(500), client.shutdown()).await;
    }
}

#[tauri::command]
pub(crate) async fn python_diagnostics(
    source: String,
    locale: Option<String>,
    state: State<'_, PythonDiagnostics>,
) -> Result<Reply, String> {
    let language = match locale.as_deref() {
        Some("zh-CN") => "zh-cn",
        Some("zh-Hant") => "zh-tw",
        _ => "en",
    };
    if source.len() > super::MAX_SOURCE_BYTES {
        return Ok(None);
    }
    if source.trim().is_empty() {
        return Ok(Some(Vec::new()));
    }
    let (reply, response) = tokio::sync::oneshot::channel();
    state.0.send((source, language, reply), worker).await?;
    response.await.map_err(|err| err.to_string())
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
                let mut client = Client::start(command, options, "python", URI, "en")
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
    fn pyright_changes_language_for_the_same_draft() {
        if find_pyright().is_none() {
            return;
        }
        tauri::async_runtime::block_on(async {
            let mut session = Session::default();
            for (locale, expected) in [
                ("zh-cn", "未定义"),
                ("zh-tw", "未定義"),
                ("en", "not defined"),
            ] {
                let errors = session.check("print(typo)", locale).await.unwrap();
                assert_eq!(errors[0].code, "reportUndefinedVariable");
                assert!(errors[0].message.contains(expected), "{errors:?}");
            }
        });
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
            tx.send(("x = 1\nprint(x)".to_owned(), "en", a))
                .await
                .unwrap();
            tx.send(("print(x)".to_owned(), "en", b)).await.unwrap();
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
