use super::process::hidden_command;
use std::{
    env,
    path::{Path, PathBuf},
    process::Command,
    sync::OnceLock,
};

pub(crate) static LOCAL_PYRIGHT: OnceLock<PathBuf> = OnceLock::new();

pub(crate) struct Pyright {
    pub path: PathBuf,
    cli: PathBuf,
    node: Option<PathBuf>,
}

impl Pyright {
    fn scripts(root: &Path, node: PathBuf) -> Option<Self> {
        let path = root.join("langserver.index.js");
        let cli = root.join("index.js");
        (node.is_file() && path.is_file() && cli.is_file()).then_some(Self {
            path,
            cli,
            node: Some(node),
        })
    }

    pub fn local(root: &Path) -> Option<Self> {
        let runtime = root.join("nodejs_wheel");
        let node = ["", "bin"]
            .into_iter()
            .map(|dir| {
                runtime
                    .join(dir)
                    .join(format!("node{}", env::consts::EXE_SUFFIX))
            })
            .find(|path| path.is_file())?;
        Self::scripts(&root.join("pyright/dist"), node)
    }

    fn command(&self, entry: &Path) -> Command {
        if let Some(node) = &self.node {
            let mut cmd = hidden_command(node);
            cmd.arg(entry);
            cmd
        } else {
            hidden_command(entry)
        }
    }

    pub fn server(&self) -> Command {
        self.command(&self.path)
    }
    pub fn version(&self) -> Command {
        let mut cmd = self.command(&self.cli);
        cmd.arg("--version");
        cmd
    }
}

pub(crate) fn find_pyright() -> Option<Pyright> {
    if let Some(local) = LOCAL_PYRIGHT.get().and_then(|root| Pyright::local(root)) {
        return Some(local);
    }
    // npm on Windows exposes .cmd shims. Launch Node directly without a shell.
    if cfg!(windows) {
        if let Some(node) = find_program("node") {
            for dir in env::split_paths(&env::var_os("PATH")?).filter(|dir| dir.is_absolute()) {
                if let Some(tool) =
                    Pyright::scripts(&dir.join("node_modules/pyright"), node.clone())
                {
                    return Some(tool);
                }
            }
        }
    }
    let path = find_program("pyright-langserver")?;
    let cli = path.with_file_name(format!("pyright{}", env::consts::EXE_SUFFIX));
    cli.is_file().then_some(Pyright {
        path,
        cli,
        node: None,
    })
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
