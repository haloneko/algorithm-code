use std::{env, path::PathBuf, sync::OnceLock};

// The app-local executable is shared by settings and every editor window.
pub(crate) static LOCAL_RUFF: OnceLock<PathBuf> = OnceLock::new();

pub(crate) fn find_ruff() -> Option<PathBuf> {
    LOCAL_RUFF
        .get()
        .filter(|path| path.is_file())
        .cloned()
        .or_else(|| find_program("ruff"))
}

pub(crate) fn find_program(name: &str) -> Option<PathBuf> {
    let paths = env::var_os("PATH")?;
    let executable = format!("{name}{}", env::consts::EXE_SUFFIX);
    env::split_paths(&paths)
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(&executable))
        .find(|path| path.is_file())
}

pub(crate) fn find_cpp() -> Option<(&'static str, PathBuf)> {
    ["g++", "clang++"]
        .into_iter()
        .find_map(|name| find_program(name).map(|path| (name, path)))
}

pub(crate) fn find_python() -> Option<PathBuf> {
    let names = if cfg!(windows) {
        ["python", "python3"]
    } else {
        ["python3", "python"]
    };
    names.into_iter().find_map(find_program)
}
