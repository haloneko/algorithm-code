use std::{fs, path::Path, sync::Mutex, thread, time::Duration};

use serde::Serialize;
use tauri::ipc::Channel;

use crate::{
    editor::{
        clangd,
        process::hidden_command,
        python::PythonDiagnostics,
        toolchain::{find_cpp, find_program, find_pyright, find_python, Pyright, LOCAL_PYRIGHT},
        EditorLanguage,
    },
    editor_debug::{verify_debug_fixture, DebugError, DebugPhase, EditorDebugState},
    editor_run::{probe_editor_tool, run_editor_tool, verify_run_fixture},
};

const SAMPLE_INPUT: &str = "21\n";
const SAMPLE_RESULT: &str = "42";
const CPP_SAMPLE: &str = concat!(
    "#include <iostream>\n",
    "int twice(int value) {\n",
    "    int result = value * 2;\n",
    "    return result;\n",
    "}\n",
    "int main() {\n",
    "    int value = 0;\n",
    "    std::cin >> value;\n",
    "    std::cout << twice(value) << '\\n';\n",
    "}\n",
);
const CPP_BREAKPOINT: u32 = 4;
const PYTHON_SAMPLE: &str = concat!(
    "def twice(value):\n",
    "    result = value * 2\n",
    "    return result\n",
    "\n",
    "print(twice(int(input())))\n",
);
const PYTHON_BREAKPOINT: u32 = 3;

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Checking,
    Ready,
    Missing,
    Failed,
    Unchecked,
    Busy,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum ToolId {
    Cpp,
    Python,
    Gdb,
    Pyright,
    Clangd,
}

impl ToolId {
    fn missing_detail(self) -> &'static str {
        match self {
            Self::Cpp => "Install g++ or clang++ and add its executable directory to PATH.",
            Self::Python => "Install Python 3 and add its executable directory to PATH.",
            Self::Pyright => "Pyright is optional for Python diagnostics.",
            Self::Clangd => "Install clangd and add it to PATH for C++ diagnostics.",
            Self::Gdb => {
                "Install GNU GDB for your C++ toolchain and add its executable directory to PATH."
            }
        }
    }
}

#[derive(Serialize)]
pub(crate) struct ToolReport {
    id: ToolId,
    status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    provider: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum CheckId {
    CppRun,
    PythonRun,
    CppDebug,
    PythonDebug,
}

#[derive(Clone, Serialize)]
pub(crate) struct CheckReport {
    id: CheckId,
    status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    phase: Option<DebugPhase>,
}

#[derive(Serialize)]
pub(crate) struct RunDebugReport {
    tools: [ToolReport; 5],
    checks: [CheckReport; 4],
}

struct Issue {
    status: Status,
    detail: String,
    phase: Option<DebugPhase>,
}

impl Issue {
    fn from_error(code: &str, detail: String) -> Self {
        let status = match code {
            "run_busy" | "debug_busy" => Status::Busy,
            "tool_unavailable" => Status::Missing,
            _ => Status::Failed,
        };
        Self {
            status,
            detail,
            phase: None,
        }
    }

    fn from_debug_error(error: DebugError) -> Self {
        Self {
            phase: error.phase,
            ..Self::from_error(error.code, error.message)
        }
    }
}

#[tauri::command]
pub(crate) async fn check_run_debug_environment(
    state: tauri::State<'_, EditorDebugState>,
    run_self_tests: bool,
    on_progress: Channel<CheckReport>,
) -> Result<RunDebugReport, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        collect_report(&state, run_self_tests, Some(&on_progress))
    })
    .await
    .map_err(|error| error.to_string())
}

fn collect_report(
    state: &EditorDebugState,
    run_self_tests: bool,
    on_progress: Option<&Channel<CheckReport>>,
) -> RunDebugReport {
    if !cfg!(desktop) {
        const DETAIL: &str = "Local runs and debugging are available in the desktop app.";
        return RunDebugReport {
            tools: [
                ToolId::Cpp,
                ToolId::Python,
                ToolId::Gdb,
                ToolId::Pyright,
                ToolId::Clangd,
            ]
            .map(|id| ToolReport {
                id,
                provider: None,
                status: Status::Missing,
                path: None,
                version: None,
                detail: Some(DETAIL.into()),
            }),
            checks: [
                CheckId::CppRun,
                CheckId::PythonRun,
                CheckId::CppDebug,
                CheckId::PythonDebug,
            ]
            .map(|id| {
                let report = CheckReport {
                    id,
                    status: Status::Missing,
                    detail: Some(DETAIL.into()),
                    phase: None,
                };
                publish(on_progress, &report);
                report
            }),
        };
    }

    let compiler = find_cpp().map(|(_, path)| path);
    let interpreter = find_python();
    let debugger = find_program("gdb");
    let (cpp, python, gdb, pyright, clangd, python_bdb) = thread::scope(|scope| {
        let clangd = scope.spawn(probe_clangd);
        let pyright = scope.spawn(|| probe_pyright(find_pyright()));
        let cpp = scope.spawn(|| probe_version(ToolId::Cpp, compiler.as_deref()));
        let gdb = scope.spawn(|| probe_version(ToolId::Gdb, debugger.as_deref()));
        let python = probe_version(ToolId::Python, interpreter.as_deref());
        let python_bdb = prerequisites(&[&python]).and_then(|()| {
            if let Some(path) = interpreter.as_deref() {
                probe_python_bdb(path)
            } else {
                Err(Issue::from_error(
                    "tool_unavailable",
                    ToolId::Python.missing_detail().into(),
                ))
            }
        });
        (
            cpp.join().expect("C++ tool probe"),
            python,
            gdb.join().expect("GDB tool probe"),
            pyright.join().expect("Pyright tool probe"),
            clangd.join().expect("clangd tool probe"),
            python_bdb,
        )
    });

    // The runner and debugger have separate busy slots. Run their lanes in
    // parallel while keeping the two checks within each lane sequential.
    let checks = thread::scope(|scope| {
        let run = scope.spawn(|| {
            [
                check(
                    CheckId::CppRun,
                    prerequisites(&[&cpp]),
                    run_self_tests,
                    on_progress,
                    || {
                        verify_run_fixture(
                            EditorLanguage::Cpp,
                            CPP_SAMPLE,
                            SAMPLE_INPUT,
                            SAMPLE_RESULT,
                        )
                        .map_err(|error| Issue::from_error(error.code, error.message))
                    },
                ),
                check(
                    CheckId::PythonRun,
                    prerequisites(&[&python]),
                    run_self_tests,
                    on_progress,
                    || {
                        verify_run_fixture(
                            EditorLanguage::Python,
                            PYTHON_SAMPLE,
                            SAMPLE_INPUT,
                            SAMPLE_RESULT,
                        )
                        .map_err(|error| Issue::from_error(error.code, error.message))
                    },
                ),
            ]
        });
        let cpp_debug = check(
            CheckId::CppDebug,
            prerequisites(&[&cpp, &gdb]),
            run_self_tests,
            on_progress,
            || {
                verify_debug_fixture(
                    state,
                    EditorLanguage::Cpp,
                    CPP_SAMPLE,
                    SAMPLE_INPUT,
                    CPP_BREAKPOINT,
                    SAMPLE_RESULT,
                )
                .map_err(Issue::from_debug_error)
            },
        );
        let python_debug = check(
            CheckId::PythonDebug,
            python_bdb,
            run_self_tests,
            on_progress,
            || {
                verify_debug_fixture(
                    state,
                    EditorLanguage::Python,
                    PYTHON_SAMPLE,
                    SAMPLE_INPUT,
                    PYTHON_BREAKPOINT,
                    SAMPLE_RESULT,
                )
                .map_err(Issue::from_debug_error)
            },
        );
        let [cpp_run, python_run] = run.join().expect("run self-test lane");
        [cpp_run, python_run, cpp_debug, python_debug]
    });
    RunDebugReport {
        tools: [cpp, python, gdb, pyright, clangd],
        checks,
    }
}

// Keep the destination fixed in the desktop process. The UI never supplies a URL.
#[tauri::command]
pub(crate) async fn open_cpp_download() -> Result<(), String> {
    let (program, url) = if cfg!(windows) {
        ("explorer.exe", "https://github.com/brechtsanders/winlibs_mingw/releases/tag/11.5.0posix-12.0.0-ucrt-r1")
    } else {
        (
            if cfg!(target_os = "macos") {
                "open"
            } else {
                "xdg-open"
            },
            "https://gcc.gnu.org/install/binaries.html",
        )
    };
    let status = tokio::process::Command::from(hidden_command(Path::new(program)))
        .arg(url)
        .status()
        .await
        .map_err(|_| url.to_owned())?;
    // Explorer may return a nonzero status after handing off to the browser.
    if cfg!(windows) || status.success() {
        Ok(())
    } else {
        Err(url.to_owned())
    }
}

fn probe_version(id: ToolId, path: Option<&Path>) -> ToolReport {
    let Some(path) = path else {
        return ToolReport {
            id,
            provider: None,
            status: Status::Missing,
            path: None,
            version: None,
            detail: Some(id.missing_detail().into()),
        };
    };
    let mut report = ToolReport {
        id,
        provider: None,
        status: Status::Failed,
        path: Some(path.to_string_lossy().into_owned()),
        version: None,
        detail: None,
    };
    match probe_editor_tool(path, &["--version"]) {
        Ok(output) if !output.is_empty() => {
            let version = output.lines().next().unwrap_or_default().trim();
            report.version = Some(limited_detail(version));
            if matches!(id, ToolId::Python) && !version.starts_with("Python 3.") {
                report.detail = Some(
                    "The selected interpreter is not Python 3. Update PATH to select Python 3."
                        .into(),
                );
            } else {
                report.status = Status::Ready;
            }
        }
        Ok(_) => report.detail = Some("The selected tool did not report its version.".into()),
        Err(detail) => report.detail = Some(limited_detail(&detail)),
    }
    report
}

fn probe_clangd() -> ToolReport {
    let mut first_error = None;
    for candidate in clangd::candidates() {
        let mut report = probe_version(ToolId::Clangd, Some(&candidate.path));
        report.provider = Some(candidate.provider);
        if report.status == Status::Ready {
            return report;
        }
        first_error.get_or_insert(report);
    }
    first_error.unwrap_or_else(|| probe_version(ToolId::Clangd, None))
}

fn probe_pyright(tool: Option<Pyright>) -> ToolReport {
    let mut report = probe_version(ToolId::Pyright, None);
    let Some(tool) = tool else { return report };
    report.path = Some(tool.path.to_string_lossy().into_owned());
    report.status = Status::Failed;
    match run_editor_tool(&mut tool.version(), Duration::from_secs(8)) {
        Ok(output) if !output.trim().is_empty() => {
            report.status = Status::Ready;
            report.version = Some(limited_detail(output.lines().next().unwrap_or_default()));
            report.detail = None;
        }
        Ok(_) => report.detail = Some("Pyright did not report its version.".into()),
        Err(error) => report.detail = Some(limited_detail(&error)),
    }
    report
}

fn install_pyright_package(python: &Path, destination: &Path) -> Result<ToolReport, String> {
    let tools = destination.parent().ok_or("Invalid tools directory")?;
    fs::create_dir_all(tools).map_err(|e| e.to_string())?;
    let staging = tempfile::tempdir_in(tools).map_err(|e| e.to_string())?;
    let mut pip = hidden_command(python);
    pip.args([
        "-I",
        "-X",
        "utf8",
        "-m",
        "pip",
        "--isolated",
        "--disable-pip-version-check",
        "--no-input",
        "install",
        "--only-binary=:all:",
        "--retries",
        "2",
        "--index-url",
        "https://pypi.tuna.tsinghua.edu.cn/simple",
        "--target",
    ])
    .arg(staging.path())
    .arg("pyright[nodejs]")
    .env(
        "PIP_CONFIG_FILE",
        if cfg!(windows) { "nul" } else { "/dev/null" },
    );
    run_editor_tool(&mut pip, Duration::from_secs(240))
        .map_err(|e| format!("pip: {}", limited_detail(&e)))?;

    // Verify the isolated installation before replacing an existing app-local copy.
    let tool =
        Pyright::local(staging.path()).ok_or("Missing Pyright scripts or Node.js runtime.")?;
    let entry = tool
        .path
        .strip_prefix(staging.path())
        .map_err(|e| e.to_string())?
        .to_owned();
    let mut report = probe_pyright(Some(tool));
    if report.status != Status::Ready {
        return Err(format!(
            "Pyright --version: {}",
            report.detail.unwrap_or_default()
        ));
    }
    let backup = tempfile::tempdir_in(tools).map_err(|e| e.to_string())?;
    let previous = backup.path().join("previous");
    if destination.exists() {
        fs::rename(destination, &previous).map_err(|e| e.to_string())?;
    }
    // Windows can briefly keep the newly verified Node executable locked after exit.
    let mut publish = fs::rename(staging.path(), destination);
    #[cfg(windows)]
    for _ in 0..20 {
        if !matches!(&publish, Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied) {
            break;
        }
        thread::sleep(Duration::from_millis(150));
        publish = fs::rename(staging.path(), destination);
    }
    if let Err(error) = publish {
        if previous.exists() && fs::rename(&previous, destination).is_err() {
            return Err(format!(
                "{error}. Previous installation retained in {}",
                backup.keep().display()
            ));
        }
        return Err(format!("Publishing Pyright: {error}"));
    }
    report.path = Some(destination.join(entry).to_string_lossy().into_owned());
    Ok(report)
}

#[tauri::command]
pub(crate) async fn install_pyright(
    state: tauri::State<'_, PythonDiagnostics>,
) -> Result<ToolReport, String> {
    static INSTALL: Mutex<()> = Mutex::new(());
    let report = tauri::async_runtime::spawn_blocking(|| {
        let _guard = INSTALL
            .try_lock()
            .map_err(|_| "Pyright installation already in progress.")?;
        let current = probe_pyright(find_pyright());
        if current.status == Status::Ready {
            return Ok(current);
        }
        let python = find_python().ok_or("Python 3 is required.")?;
        let destination = LOCAL_PYRIGHT
            .get()
            .ok_or("Application tools directory unavailable.")?;
        install_pyright_package(&python, destination)
    })
    .await
    .map_err(|e| e.to_string())??;
    state.restart().await;
    Ok(report)
}

fn probe_python_bdb(path: &Path) -> Result<(), Issue> {
    const BDB_PROBE: &str = concat!(
        "import sys\n",
        "from bdb import Bdb\n",
        "from types import MethodDescriptorType, WrapperDescriptorType\n",
        "if not sys.flags.utf8_mode:\n",
        "    raise RuntimeError('Python UTF-8 mode is unavailable')\n",
    );
    probe_editor_tool(path, &["-I", "-B", "-u", "-X", "utf8", "-c", BDB_PROBE])
        .map(|_| ())
        .map_err(|error| Issue {
            status: Status::Failed,
            detail: format!(
                "The selected Python cannot load the standard debugger module bdb.\n{error}"
            ),
            phase: None,
        })
}

fn prerequisites(tools: &[&ToolReport]) -> Result<(), Issue> {
    match tools.iter().find(|tool| tool.status != Status::Ready) {
        Some(tool) => Err(Issue {
            status: tool.status,
            detail: tool.detail.clone().unwrap_or_default(),
            phase: None,
        }),
        None => Ok(()),
    }
}

fn check(
    id: CheckId,
    prerequisites: Result<(), Issue>,
    run_self_tests: bool,
    on_progress: Option<&Channel<CheckReport>>,
    verify: impl FnOnce() -> Result<(), Issue>,
) -> CheckReport {
    let result = prerequisites.and_then(|()| {
        if !run_self_tests {
            return Ok(());
        }
        publish(
            on_progress,
            &CheckReport {
                id,
                status: Status::Checking,
                detail: None,
                phase: None,
            },
        );
        verify()
    });
    let report = match result {
        Ok(()) => CheckReport {
            id,
            status: if run_self_tests {
                Status::Ready
            } else {
                Status::Unchecked
            },
            detail: None,
            phase: None,
        },
        Err(issue) => CheckReport {
            id,
            status: issue.status,
            detail: Some(limited_detail(&issue.detail)),
            phase: issue.phase,
        },
    };
    publish(on_progress, &report);
    report
}

fn publish(channel: Option<&Channel<CheckReport>>, report: &CheckReport) {
    if let Some(channel) = channel {
        let _ = channel.send(report.clone());
    }
}

fn limited_detail(text: &str) -> String {
    const MAX_DETAIL_CHARACTERS: usize = 1000;
    let mut characters = text.chars();
    let mut output = characters
        .by_ref()
        .take(MAX_DETAIL_CHARACTERS)
        .collect::<String>();
    if characters.next().is_some() {
        output.push('…');
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "probes locally installed language servers"]
    fn reports_first_available_clangd_with_provider() {
        let selected = probe_clangd();
        let mut first = None;
        for tool in clangd::candidates() {
            let report = probe_version(ToolId::Clangd, Some(&tool.path));
            println!(
                "{}: {:?} ({})",
                tool.provider,
                report.version,
                tool.path.display()
            );
            if report.status == Status::Ready {
                first.get_or_insert(tool);
            }
        }
        if let Some(tool) = first {
            assert_eq!(selected.provider, Some(tool.provider));
            assert_eq!(selected.path.as_deref(), tool.path.to_str());
        } else {
            assert!(selected.status != Status::Ready);
        }
    }

    #[test]
    fn missing_pyright_has_its_own_tool_status() {
        let report = serde_json::to_value(probe_pyright(None)).unwrap();
        assert_eq!(report["id"], "pyright");
        assert_eq!(report["status"], "missing");
        assert!(report.get("path").is_none());
    }

    #[test]
    #[ignore = "downloads Pyright and Node.js from the Tsinghua mirror"]
    fn installs_isolated_pyright() {
        let root = tempfile::tempdir().unwrap();
        let destination = root.path().join("pyright");
        let report = install_pyright_package(&find_python().unwrap(), &destination).unwrap();
        assert!(report.status == Status::Ready);
        let tool = Pyright::local(&destination).unwrap();
        assert!(probe_pyright(Some(tool)).status == Status::Ready);
    }

    #[test]
    fn failed_install_preserves_existing_executable_and_cleans_staging() {
        let root = tempfile::tempdir().unwrap();
        let destination = root.path().join("pyright");
        fs::write(&destination, b"previous").unwrap();
        let result = install_pyright_package(&root.path().join("missing-python"), &destination);
        assert!(result.is_err());
        assert_eq!(fs::read(destination).unwrap(), b"previous");
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[test]
    fn missing_prerequisite_skips_the_sample() {
        let missing = probe_version(ToolId::Gdb, None);
        let check = check(
            CheckId::CppDebug,
            prerequisites(&[&missing]),
            true,
            None,
            || panic!("missing tools must not launch a self-test"),
        );
        let check = serde_json::to_value(check).unwrap();
        assert_eq!(check["id"], "cppDebug");
        assert_eq!(check["status"], "missing");
    }

    #[test]
    fn probe_only_leaves_ready_checks_unchecked() {
        let check = check(CheckId::PythonRun, Ok(()), false, None, || {
            panic!("a passive probe must not launch a self-test")
        });
        let check = serde_json::to_value(check).unwrap();
        assert_eq!(check["status"], "unchecked");
    }

    #[test]
    fn debug_self_test_reports_the_stage_of_a_timeout() {
        let report = check(CheckId::CppDebug, Ok(()), true, None, || {
            Err(Issue::from_debug_error(DebugError {
                code: "debug_timeout",
                message: "No stop event was received.".into(),
                phase: Some(DebugPhase::ProgramStop),
            }))
        });
        let report = serde_json::to_value(report).unwrap();
        assert_eq!(report["status"], "failed");
        assert_eq!(report["phase"], "programStop");
        assert_eq!(report["detail"], "No stop event was received.");
    }

    #[test]
    fn self_test_publishes_progress_before_and_after_the_sample() {
        use std::sync::{Arc, Mutex};
        use tauri::ipc::InvokeResponseBody;

        let reports = Arc::new(Mutex::new(Vec::new()));
        let received = Arc::clone(&reports);
        let channel = Channel::new(move |message| {
            let InvokeResponseBody::Json(payload) = message else {
                panic!("check progress must be serialized as JSON");
            };
            received
                .lock()
                .unwrap()
                .push(serde_json::from_str::<serde_json::Value>(&payload).unwrap());
            Ok(())
        });
        let complete = check(CheckId::PythonRun, Ok(()), true, Some(&channel), || {
            let reports = reports.lock().unwrap();
            assert_eq!(reports.len(), 1);
            assert_eq!(reports[0]["id"], "pythonRun");
            assert_eq!(reports[0]["status"], "checking");
            Ok(())
        });
        let reports = reports.lock().unwrap();
        assert_eq!(reports.len(), 2);
        assert_eq!(reports[1]["status"], "ready");
        assert_eq!(reports[1], serde_json::to_value(complete).unwrap());
    }

    #[test]
    #[ignore = "requires a C++ compiler, Python, GDB, and permission to debug a child process"]
    fn checks_actual_run_and_debug_toolchains() {
        let report = collect_report(&EditorDebugState::default(), true, None);
        let report = serde_json::to_value(report).unwrap();
        for tool in report["tools"].as_array().unwrap() {
            if (tool["id"] == "pyright" || tool["id"] == "clangd") && tool["status"] == "missing" {
                continue;
            }
            assert_eq!(tool["status"], "ready", "{tool}");
            assert!(tool["path"].is_string());
            assert!(tool["version"].is_string());
        }
        for check in report["checks"].as_array().unwrap() {
            assert_eq!(check["status"], "ready", "{check}");
        }
    }
}
