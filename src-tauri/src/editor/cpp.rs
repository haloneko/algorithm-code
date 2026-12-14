use super::{
    clangd,
    lsp::{Client, Diagnostic, Position, Range, Reply, Worker},
    process::hidden_command,
    toolchain::find_cpp,
};
use crate::editor_run::{check_cpp_syntax, probe_editor_tool};
use serde_json::{json, Value};
use std::{path::PathBuf, time::Duration};
use tokio::{
    sync::{mpsc, oneshot},
    time::timeout,
};

#[derive(Default)]
pub(crate) struct CppDiagnostics(Worker<Request>);

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Assistance {
    Completion,
    SignatureHelp,
}

enum Request {
    Check(String, oneshot::Sender<Reply>),
    Assist(String, Assistance, Position, oneshot::Sender<Option<Value>>),
}

impl CppDiagnostics {
    async fn check(&self, source: String) -> Result<Reply, String> {
        if source.len() > super::MAX_SOURCE_BYTES {
            return Ok(None);
        }
        if source.trim().is_empty() {
            return Ok(Some(Vec::new()));
        }
        let (tx, rx) = oneshot::channel();
        self.0.send(Request::Check(source, tx), worker).await?;
        rx.await.map_err(|err| err.to_string())
    }
}

#[tauri::command]
pub(crate) async fn cpp_assist(
    source: String,
    kind: Assistance,
    position: Position,
    state: tauri::State<'_, CppDiagnostics>,
) -> Result<Option<Value>, String> {
    if source.len() > super::MAX_SOURCE_BYTES {
        return Ok(None);
    }
    // Bound UI latency even if the compiler fallback or cold startup is still busy.
    Ok(timeout(Duration::from_millis(1200), async {
        let (tx, rx) = oneshot::channel();
        state
            .0
            .send(Request::Assist(source, kind, position, tx), worker)
            .await
            .ok()?;
        rx.await.ok().flatten()
    })
    .await
    .ok()
    .flatten())
}

#[tauri::command]
pub(crate) async fn cpp_diagnostics(
    source: String,
    state: tauri::State<'_, CppDiagnostics>,
) -> Result<Reply, String> {
    state.check(source).await
}

// Keep the scratch buffer outside the user's project. Only the toolchain selected
// by the runner can supply compile flags and system include directories.
struct Clangd {
    client: Client,
    _workspace: tempfile::TempDir,
}

impl Clangd {
    async fn start() -> Option<Self> {
        for candidate in clangd::candidates() {
            if let Ok(Some(server)) =
                timeout(Duration::from_secs(3), Self::launch(candidate.path)).await
            {
                return Some(server);
            }
        }
        None
    }

    async fn launch(path: PathBuf) -> Option<Self> {
        let mut command = hidden_command(&path);
        let workspace = tempfile::tempdir().ok()?;
        let root = workspace.path();
        let file = root.join("solution.cpp");
        let uri = tauri::Url::from_file_path(&file).ok()?;
        command.current_dir(root).args([
            "--background-index=false",
            "--clang-tidy=false",
            "--enable-config=false",
            "--header-insertion=never",
            "-j=2",
            "--log=error",
        ]);
        if let Some((_, compiler)) = find_cpp() {
            let driver = compiler.to_str()?.replace('\\', "/");
            if !driver.contains(['*', '?', ',']) {
                command.arg(format!("--query-driver={driver}"));
            }
            let db = json!([{"directory":root, "file":file,
                "arguments":[driver,"-std=gnu++17","-fsyntax-only",file]}]);
            std::fs::write(root.join("compile_commands.json"), db.to_string()).ok()?;
        }
        let options = json!({"fallbackFlags":["-std=gnu++17"]});
        let client = Client::start(command, options, "cpp", uri.as_str(), "en")
            .await
            .ok()?;
        Some(Self {
            client,
            _workspace: workspace,
        })
    }
}

struct Compiler {
    name: &'static str,
    path: PathBuf,
    byte_columns: bool,
}

impl Compiler {
    fn detect() -> Option<Self> {
        let (name, path) = find_cpp()?;
        // Older GCC and Clang already report byte columns. GCC 11 changed to display columns.
        let byte_columns = name == "g++"
            && probe_editor_tool(&path, &["-dumpversion"])
                .ok()
                .and_then(|version| version.split('.').next()?.trim().parse::<u32>().ok())
                .is_some_and(|major| major >= 11);
        Some(Self {
            name,
            path,
            byte_columns,
        })
    }

    fn check(&self, source: &str) -> Reply {
        let mut command = hidden_command(&self.path);
        command
            .env("LC_ALL", "C")
            .args(["-std=gnu++17", "-fsyntax-only", "-x", "c++"]);
        if self.name == "g++" {
            command.args([
                "-fdiagnostics-color=never",
                "-fno-diagnostics-show-caret",
                "-fmax-errors=32",
            ]);
            if self.byte_columns {
                command.arg("-fdiagnostics-column-unit=byte");
            }
        } else {
            command.args([
                "-fno-color-diagnostics",
                "-fno-caret-diagnostics",
                "-ferror-limit=32",
            ]);
        }
        command.arg("-");
        let (success, output) = check_cpp_syntax(&mut command, source)?;
        let lines: Vec<_> = source.split('\n').collect();
        let items: Vec<_> = output
            .lines()
            .filter_map(|line| parse(line, &lines, self.name))
            .take(64)
            .collect();
        (success || items.iter().any(|d| d.severity == 1)).then_some(items)
    }
}

fn parse(line: &str, lines: &[&str], compiler: &str) -> Option<Diagnostic> {
    let mut fields = line.strip_prefix("<stdin>:")?.splitn(4, ':');
    let line = fields.next()?.parse::<usize>().ok()?.checked_sub(1)?;
    let column = fields.next()?.parse::<usize>().ok()?.saturating_sub(1);
    let severity = match fields.next()?.trim() {
        "error" | "fatal error" => 1,
        "warning" => 2,
        _ => return None,
    };
    let text = *lines.get(line)?;
    let before = text.get(..column.min(text.len()))?;
    let after = &text[before.len()..];
    let start = before.encode_utf16().count();
    let width = after
        .chars()
        .take_while(|c| c.is_alphanumeric() || *c == '_')
        .map(char::len_utf16)
        .sum::<usize>();
    let width = if width == 0 {
        after.chars().next().map_or(0, char::len_utf16)
    } else {
        width
    };
    Some(Diagnostic {
        range: Range {
            start: Position {
                line,
                character: start,
            },
            end: Position {
                line,
                character: start + width,
            },
        },
        message: fields.next()?.trim().into(),
        severity,
        code: String::new(),
        source: compiler.into(),
    })
}

async fn worker(mut requests: mpsc::Receiver<Request>) {
    let mut server = timeout(Duration::from_secs(5), Clangd::start())
        .await
        .ok()
        .flatten();
    let mut compiler = None;
    while let Ok(Some(request)) = timeout(Duration::from_secs(60), requests.recv()).await {
        let (source, reply) = match request {
            Request::Check(source, reply) => (source, reply),
            Request::Assist(source, kind, position, reply) => {
                if reply.is_closed() {
                    continue;
                }
                let Some(service) = server.as_mut() else {
                    let _ = reply.send(None);
                    continue;
                };
                let method = match kind {
                    Assistance::Completion => "textDocument/completion",
                    Assistance::SignatureHelp => "textDocument/signatureHelp",
                };
                let result = timeout(
                    Duration::from_secs(5),
                    service.client.at_position(&source, method, position),
                )
                .await;
                let response = match result {
                    // Distinguish a successful LSP null (no matches) from a failed request.
                    Ok(Ok(value)) => Some(json!({"result": value})),
                    Ok(Err(_)) | Err(_) => {
                        server = None;
                        None
                    }
                };
                let _ = reply.send(response);
                continue;
            }
        };
        if let Some(service) = server.as_mut() {
            if let Ok(Ok(mut items)) =
                timeout(Duration::from_secs(8), service.client.diagnostics(&source)).await
            {
                // Some clangd distributions cannot read MinGW's headers.
                let missing_headers = items.iter().any(|d| {
                    d.code == "pp_file_not_found"
                        || d.message.to_ascii_lowercase().contains("in included file:")
                });
                if !missing_headers || find_cpp().is_none() {
                    items.retain(|d| d.severity <= 2);
                    items.truncate(64);
                    let _ = reply.send(Some(items));
                    continue;
                }
            }
            server = None;
        }
        let previous = compiler.take();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let tool = previous.or_else(Compiler::detect);
            let items = tool.as_ref().and_then(|tool| tool.check(&source));
            (tool, items)
        })
        .await
        .unwrap_or_default();
        compiler = result.0;
        let _ = reply.send(result.1);
    }
    if let Some(service) = server {
        let _ = timeout(Duration::from_millis(500), service.client.shutdown()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_compiler_byte_columns_to_utf16() {
        let line = "int main(){/*😀*/ return typo;}";
        let column = line.find("typo").unwrap() + 1;
        let row = format!("<stdin>:1:{column}: error: unknown identifier: typo");
        let d = parse(&row, &[line], "g++").unwrap();
        assert_eq!(
            d.range.start.character,
            line[..column - 1].encode_utf16().count()
        );
        assert_eq!(d.range.end.character, d.range.start.character + 4);
        assert_eq!(d.message, "unknown identifier: typo");
    }

    #[test]
    #[ignore = "requires g++ or clang++"]
    fn compiler_checks_unsaved_buffers_without_linking() {
        let compiler = Compiler::detect().unwrap();
        let good = "#include <vector>\nint solve(){std::vector<int> v; return v.size();}";
        assert!(compiler.check(good).unwrap().is_empty());
        let bad = compiler.check("int solve(){return typo;}").unwrap();
        assert!(bad[0].message.contains("typo"));
        assert_eq!(bad[0].range.start.character, 19);
    }

    #[test]
    #[ignore = "requires a C++ compiler and standard library"]
    fn worker_handles_contest_headers_and_corrected_code() {
        tauri::async_runtime::block_on(async {
            let state = CppDiagnostics::default();
            let source = concat!(
                "#if __has_include(<bits/stdc++.h>)\n#include <bits/stdc++.h>\n",
                "#else\n#include <vector>\n#endif\nusing namespace std;\n",
                "int solve(){vector<int> a; return a.size();}"
            );
            let items = state.check(source.into()).await.unwrap().unwrap();
            assert!(items.is_empty(), "{items:?}");
            let items = state
                .check(source.replace("a.size()", "typo"))
                .await
                .unwrap()
                .unwrap();
            assert!(
                items
                    .iter()
                    .any(|d| d.range.start.line == 6 && d.message.contains("typo")),
                "{items:?}"
            );
        });
    }

    #[test]
    fn clangd_completion_and_signatures_share_the_diagnostic_document() {
        if clangd::candidates().is_empty() {
            return;
        }
        tauri::async_runtime::block_on(async {
            let state = CppDiagnostics::default();
            let pre = "struct Edge { int weight; void add(int to, int w); }; using E = Edge; void f(){ E e; ";
            assert!(state
                .check(format!("{pre}}}"))
                .await
                .unwrap()
                .unwrap()
                .is_empty());
            for (kind, tail) in [
                (Assistance::Completion, "e."),
                (Assistance::SignatureHelp, "e.add(1, "),
            ] {
                let source = format!("{pre}{tail}");
                let pos = Position {
                    line: 0,
                    character: source.encode_utf16().count(),
                };
                let (tx, rx) = oneshot::channel();
                state
                    .0
                    .send(Request::Assist(source, kind, pos, tx), worker)
                    .await
                    .unwrap();
                let response = rx.await.unwrap().unwrap();
                let result = &response["result"];
                if tail == "e." {
                    assert!(result.to_string().contains("weight"));
                } else {
                    assert_eq!(result["activeParameter"], 1);
                    assert!(result["signatures"][0]["label"]
                        .as_str()
                        .unwrap()
                        .contains("add"));
                }
            }
            assert!(state
                .check(format!("{pre}e.weight = 1;}}"))
                .await
                .unwrap()
                .unwrap()
                .is_empty());
        });
    }

    #[test]
    #[ignore = "requires clangd and a compatible C++17 standard library"]
    fn clangd_advanced_receivers() {
        tauri::async_runtime::block_on(async {
            let mut server = Clangd::start().await.unwrap();
            let pre = r#"#include <bits/stdc++.h>
using namespace std;

struct Edge {
    int to;
    int weight;
};

template<typename T>
T identity(T value) {
    return value;
}

void solve() {
    using Graph = vector<vector<Edge>>;
    using PII = pair<int, int>;

    Graph g(10);
    g[0].push_back({1, 100});

    auto edge = g[0][0];
    auto& row = g[0];

    auto p = make_pair(1, string("abc"));
    auto [id, name] = p;

    auto result = identity(vector<int>{1, 2, 3});

    vector<string> words = {"abc", "def"};
    auto it = words.begin();

    auto func = [](int x) {
        return vector<int>(x);
    };

    auto data = func(5);

"#;
            let diagnostics = server
                .client
                .diagnostics(&format!("{pre}}}"))
                .await
                .unwrap();
            assert!(
                diagnostics.iter().all(|d| d.severity != 1),
                "{diagnostics:?}"
            );
            let mut missing = vec![];
            for (expr, expected) in [
                ("edge.", "weight"),
                ("row.", "push_back"),
                ("name.", "substr"),
                ("result.", "push_back"),
                ("it->", "length"),
                ("data.", "push_back"),
            ] {
                let pos = Position {
                    line: pre.lines().count(),
                    character: expr.len(),
                };
                let result = server
                    .client
                    .at_position(&format!("{pre}{expr};}}"), "textDocument/completion", pos)
                    .await
                    .unwrap();
                let items = result["items"].as_array().unwrap();
                if !items.iter().any(|i| i["filterText"] == expected) {
                    missing.push(expr);
                }
            }
            assert!(missing.is_empty(), "{missing:?}");
        });
    }
    #[test]
    fn clangd_updates_unsaved_buffers() {
        if clangd::candidates().is_empty() {
            return;
        }
        tauri::async_runtime::block_on(async {
            timeout(Duration::from_secs(18), async {
                let mut server = Clangd::start().await.unwrap();
                let bad = server
                    .client
                    .diagnostics("int solve(){return typo;}")
                    .await
                    .unwrap();
                assert!(bad.iter().any(|d| d.message.contains("typo")), "{bad:?}");
                let good = server
                    .client
                    .diagnostics("int solve(){return 1;}")
                    .await
                    .unwrap();
                assert!(good.is_empty(), "{good:?}");
                server.client.shutdown().await.unwrap();
            })
            .await
            .unwrap();
        });
    }
}
