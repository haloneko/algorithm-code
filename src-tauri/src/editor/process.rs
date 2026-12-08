#[cfg(windows)]
use std::{env, path::PathBuf};
use std::{
    path::Path,
    process::{Child, Command, Stdio},
};

pub(crate) fn hidden_command(program: &Path) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;

        command.process_group(0);
    }
    command
}

pub(crate) fn stop_child(child: &mut Child) {
    #[cfg(windows)]
    if let Some(root) = env::var_os("SystemRoot") {
        let taskkill = PathBuf::from(root).join("System32").join("taskkill.exe");
        let _ = hidden_command(&taskkill)
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(unix)]
    stop_process_group(child.id());
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(unix)]
pub(crate) fn stop_process_group(process_id: u32) {
    let _ = Command::new("/bin/kill")
        .args(["-KILL", "--", &format!("-{process_id}")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}
