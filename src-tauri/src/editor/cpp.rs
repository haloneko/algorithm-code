use super::{
    clangd,
    lsp::{Client, Diagnostic, DiagnosticsWorker, Position, Range, Reply, Request},
    process::hidden_command,
    toolchain::find_cpp,
};
use crate::editor_run::{check_cpp_syntax, probe_editor_tool};
use serde_json::json;
use std::{path::PathBuf, time::Duration};
use tokio::{sync::mpsc, time::timeout};

#[derive(Default)]
pub(crate) struct CppDiagnostics(DiagnosticsWorker);

#[tauri::command]
pub(crate) async fn cpp_diagnostics(
    source: String,
    state: tauri::State<'_, CppDiagnostics>,
) -> Result<Reply, String> {
    state.0.check(source, "en", worker).await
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
    while let Ok(Some((source, _, reply))) = timeout(Duration::from_secs(60), requests.recv()).await
    {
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
            let items = state
                .0
                .check(source.into(), "en", worker)
                .await
                .unwrap()
                .unwrap();
            assert!(items.is_empty(), "{items:?}");
            let items = state
                .0
                .check(source.replace("a.size()", "typo"), "en", worker)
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
