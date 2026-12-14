use super::{
    clangd,
    process::hidden_command,
    toolchain::{find_program, find_python},
    EditorLanguage, MAX_SOURCE_BYTES,
};
use crate::editor_run::run_editor_tool;
use std::{env, fs, path::PathBuf, process::Command, time::Duration};

fn executable(name: &str) -> String {
    format!("{name}{}", env::consts::EXE_SUFFIX)
}

fn python_tool(name: &str) -> Option<PathBuf> {
    find_program(name).or_else(|| {
        let python = find_python()?;
        let bin = python.parent()?;
        let file = executable(name);
        [bin.join(&file), bin.join("Scripts").join(&file)]
            .into_iter()
            .find(|path| path.is_file())
    })
}

fn clang_format() -> Option<PathBuf> {
    find_program("clang-format")
        .or_else(|| {
            clangd::candidates()
                .into_iter()
                .map(|candidate| candidate.path.with_file_name(executable("clang-format")))
                .find(|path| path.is_file())
        })
        .or_else(|| python_tool("clang-format"))
}

fn formatter(language: EditorLanguage) -> Option<Command> {
    match language {
        EditorLanguage::Python => {
            if let Some(path) = python_tool("ruff") {
                let mut tool = hidden_command(&path);
                tool.args(["format", "--isolated", "--no-cache", "--line-length", "100"]);
                Some(tool)
            } else {
                let mut tool = hidden_command(&python_tool("black")?);
                tool.args(["--quiet", "--line-length", "100"]);
                Some(tool)
            }
        }
        EditorLanguage::Cpp => {
            let mut tool = hidden_command(&clang_format()?);
            tool.args(["-i", "--style={BasedOnStyle: LLVM, IndentWidth: 4, ColumnLimit: 100, SortIncludes: false, AllowShortFunctionsOnASingleLine: Empty}"]);
            Some(tool)
        }
    }
}

fn format_source(language: EditorLanguage, source: &str) -> Result<String, String> {
    if source.len() > MAX_SOURCE_BYTES {
        return Err("too_large".into());
    }
    let mut command = formatter(language).ok_or("missing")?;
    // Only the temporary copy is writable by the formatter. Never pass a user path.
    let root = tempfile::tempdir().map_err(|err| err.to_string())?;
    let file = root.path().join(match language {
        EditorLanguage::Python => "solution.py",
        EditorLanguage::Cpp => "solution.cpp",
    });
    fs::write(&file, source).map_err(|err| err.to_string())?;
    run_editor_tool(command.arg(&file), Duration::from_secs(10))
        .map_err(|error| error.replace(file.to_string_lossy().as_ref(), "solution"))?;
    let result = fs::read_to_string(file).map_err(|err| err.to_string())?;
    if result.len() > MAX_SOURCE_BYTES {
        return Err("too_large".into());
    }
    if result.trim().is_empty() && !source.trim().is_empty() {
        return Err("empty_output".into());
    }
    Ok(result.replace("\r\n", "\n"))
}

#[tauri::command]
pub(crate) async fn format_document(
    language: EditorLanguage,
    source: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || format_source(language, &source))
        .await
        .map_err(|err| err.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_document_python() {
        if formatter(EditorLanguage::Python).is_none() {
            return;
        }
        let source = "def f(x,y):\n    return [x+y,'中文']\n";
        let result = format_source(EditorLanguage::Python, source).unwrap();
        assert!(result.contains("def f(x, y):\n    return [x + y, \"中文\"]"));
        assert_eq!(
            format_source(EditorLanguage::Python, &result).unwrap(),
            result
        );
        assert!(format_source(EditorLanguage::Python, "def broken(:").is_err());
    }

    #[test]
    fn format_document_cpp() {
        if formatter(EditorLanguage::Cpp).is_none() {
            return;
        }
        let source = "#include <vector>\n#include <algorithm>\nint main(){int x=1;return x;}\n";
        let result = format_source(EditorLanguage::Cpp, source).unwrap();
        assert_eq!(result, "#include <vector>\n#include <algorithm>\nint main() {\n    int x = 1;\n    return x;\n}\n");
        assert_eq!(format_source(EditorLanguage::Cpp, &result).unwrap(), result);
    }
}
