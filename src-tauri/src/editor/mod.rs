pub(crate) mod clangd;
pub(crate) mod cpp;
pub(crate) mod format;
mod lsp;
pub(crate) mod process;
pub(crate) mod python;
pub(crate) mod templates;
pub(crate) mod toolchain;

use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path, process::Command};

pub(crate) const MAX_SOURCE_BYTES: usize = 256 * 1024;

pub(crate) fn python_command(python: &Path, root: &Path) -> Command {
    let mut command = process::hidden_command(python);
    command
        .current_dir(root)
        .args(["-I", "-B", "-u", "-X", "utf8"]);
    // Isolated mode still loads system site-packages. Core samples use only the standard library.
    if root.join("core.py").is_file() {
        command.arg("-S");
    }
    command
}

pub(crate) fn write_python_draft(
    root: &Path,
    source: &str,
    imports: Option<&str>,
) -> io::Result<()> {
    fs::write(root.join("solution.py"), source)?;
    if let Some(imports) = imports {
        fs::write(root.join("imports.json"), imports)?;
        fs::write(root.join("core.py"), include_str!("python_core.py"))?;
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum EditorLanguage {
    Cpp,
    Python,
}
