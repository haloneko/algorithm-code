use super::{run_process, ProcessFinish, COMPILE_TIMEOUT};
use crate::editor::{process::hidden_command, toolchain::find_program};
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
    time::{Duration, SystemTime},
};

const TRACE: &str = "cpp-fault.txt";

struct Handler {
    directory: tempfile::TempDir,
    compiler: PathBuf,
    modified: SystemTime,
}

static HANDLER: Mutex<Option<Handler>> = Mutex::new(None);

pub(super) fn symbolizer() -> Option<PathBuf> {
    if !cfg!(any(windows, target_os = "linux")) {
        return None;
    }
    find_program("addr2line").or_else(|| find_program("llvm-addr2line"))
}

pub(super) fn link(
    compile: &mut Command,
    compiler: &Path,
    cancelled: impl Fn() -> bool,
) -> io::Result<bool> {
    let modified = compiler.metadata()?.modified()?;
    let mut cache = HANDLER
        .lock()
        .map_err(|_| io::Error::other("C++ handler cache unavailable"))?;
    let handler = cache.as_ref().filter(|handler| {
        handler.compiler == compiler
            && handler.modified == modified
            && handler.directory.path().join("cpp_fault.o").is_file()
    });
    let handler = match handler {
        Some(handler) => handler,
        None => {
            let directory = tempfile::tempdir()?;
            let root = directory.path();
            fs::write(root.join("cpp_fault.cpp"), include_str!("cpp_fault.cpp"))?;
            let mut build = hidden_command(compiler);
            build.args([
                "-std=gnu++17",
                "-O2",
                "-c",
                "cpp_fault.cpp",
                "-o",
                "cpp_fault.o",
            ]);
            let output = run_process(&mut build, root, "", COMPILE_TIMEOUT, cancelled)?;
            if !matches!(output.finish, ProcessFinish::Exited(status) if status.success()) {
                // An unavailable optional handler should not prevent the sample from running.
                return Ok(false);
            }
            cache.insert(Handler {
                directory,
                compiler: compiler.to_owned(),
                modified,
            })
        }
    };
    compile
        .args(["-g", "-fno-optimize-sibling-calls"])
        .arg(handler.directory.path().join("cpp_fault.o"));
    Ok(true)
}

pub(super) fn clear(root: &Path) -> io::Result<()> {
    match fs::remove_file(root.join(TRACE)) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

pub(super) fn locate(
    tool: &Path,
    binary: &Path,
    root: &Path,
    cancelled: impl Fn() -> bool,
) -> Option<u32> {
    let path = root.join(TRACE);
    if !path.is_file() {
        return None;
    }
    let mut trace = String::new();
    fs::File::open(path)
        .ok()?
        .take(1024)
        .read_to_string(&mut trace)
        .ok()?;
    let mut command = hidden_command(tool);
    command.arg("-i").arg("-e").arg(binary);
    #[cfg(windows)]
    command.args(["-j", ".text"]);
    for address in trace.lines().take(64) {
        let address = u64::from_str_radix(address, 16).ok()?;
        command.arg(format!("0x{address:x}"));
    }
    if trace.is_empty() {
        return None;
    }
    let output = run_process(&mut command, root, "", Duration::from_secs(2), cancelled).ok()?;
    if !matches!(output.finish, ProcessFinish::Exited(status) if status.success()) {
        return None;
    }
    user_line(&String::from_utf8_lossy(&output.stdout))
}

fn user_line(output: &str) -> Option<u32> {
    output.lines().find_map(|row| {
        let (path, line) = row.rsplit_once(':')?;
        if path.rsplit(['/', '\\']).next()? != "solution.cpp" {
            return None;
        }
        line.split_whitespace()
            .next()?
            .parse::<u32>()
            .ok()
            .filter(|line| *line > 0)
    })
}
