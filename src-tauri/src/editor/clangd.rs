//! Discovery in known installation locations only. Never scan a user's workspace.
use super::toolchain::find_program;
use std::{
    env, fs,
    path::{Path, PathBuf},
};

pub(crate) struct Candidate {
    pub path: PathBuf,
    pub provider: &'static str,
}

#[derive(Default)]
struct Search(Vec<Candidate>);

impl Search {
    fn add(&mut self, provider: &'static str, path: PathBuf) {
        // Use native separators in the settings panel and for duplicate detection.
        let path: PathBuf = path.components().collect();
        if path.is_absolute() && path.is_file() && !self.0.iter().any(|entry| entry.path == path) {
            self.0.push(Candidate { path, provider });
        }
    }

    fn jetbrains(&mut self, provider: &'static str, root: &Path, platform: &str) {
        let plugins = root.join("plugins");
        for plugin in ["cidr-clangd", "clion"] {
            let clang = plugins.join(plugin).join("bin/clang").join(platform);
            self.add(provider, clang.join("bin").join(executable()));
        }
    }

    fn vscode(&mut self, config: &Path) {
        let installs =
            config.join("Code/User/globalStorage/llvm-vs-code-extensions.vscode-clangd/install");
        for version in subdirs(&installs, "") {
            self.add("VS Code", version.join("bin").join(executable()));
            for release in subdirs(&version, "clangd_") {
                self.add("VS Code", release.join("bin").join(executable()));
            }
        }
    }

    #[cfg(windows)]
    fn windows(&mut self, roots: &[PathBuf], config: Option<&Path>) {
        for root in roots {
            self.add("LLVM", root.join("LLVM/bin/clangd.exe"));
        }
        for root in roots {
            for studio in subdirs(&root.join("Android"), "Android Studio") {
                self.jetbrains("Android Studio", &studio, "win/x64");
            }
            for parent in [root.join("JetBrains"), root.clone()] {
                for clion in subdirs(&parent, "CLion") {
                    self.jetbrains("CLion", &clion, "win/x64");
                }
            }
        }
        if let Some(config) = config {
            self.vscode(config);
        }
        // Arduino commonly ships an older release. Prefer general C++ installations.
        for root in roots {
            self.add(
                "Arduino IDE",
                root.join("Arduino IDE/resources/app/lib/backend/resources/clangd.exe"),
            );
        }
    }
}

fn executable() -> &'static str {
    if cfg!(windows) {
        "clangd.exe"
    } else {
        "clangd"
    }
}

// Look just one level down for versioned installations, newest first.
fn subdirs(root: &Path, prefix: &str) -> Vec<PathBuf> {
    let mut paths: Vec<_> = fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with(prefix))
        .map(|e| e.path())
        .filter(|path| path.is_dir())
        .collect();
    paths.sort_by_cached_key(|path| {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let version: Vec<u32> = name
            .split(|c: char| !c.is_ascii_digit())
            .filter_map(|n| n.parse().ok())
            .collect();
        std::cmp::Reverse(version)
    });
    paths
}

fn directory(key: &str) -> Option<PathBuf> {
    env::var_os(key)
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}

pub(crate) fn candidates() -> Vec<Candidate> {
    let mut search = Search::default();
    if let Some(path) = find_program("clangd") {
        search.add("PATH", path);
    }
    #[cfg(windows)]
    {
        let roots: Vec<_> = [
            directory("ProgramFiles"),
            directory("LOCALAPPDATA").map(|p| p.join("Programs")),
            directory("ProgramFiles(x86)"),
        ]
        .into_iter()
        .flatten()
        .collect();
        search.windows(&roots, directory("APPDATA").as_deref());
    }
    #[cfg(target_os = "macos")]
    {
        let arch = if cfg!(target_arch = "aarch64") {
            "mac/aarch64"
        } else {
            "mac/x64"
        };
        search.jetbrains(
            "Android Studio",
            Path::new("/Applications/Android Studio.app/Contents"),
            arch,
        );
        search.jetbrains("CLion", Path::new("/Applications/CLion.app/Contents"), arch);
        if let Some(home) = directory("HOME") {
            search.vscode(&home.join("Library/Application Support"));
        }
        search.add(
            "Arduino IDE",
            PathBuf::from(
                "/Applications/Arduino IDE.app/Contents/Resources/app/lib/backend/resources/clangd",
            ),
        );
    }
    #[cfg(target_os = "linux")]
    {
        let arch = if cfg!(target_arch = "aarch64") {
            "linux/aarch64"
        } else {
            "linux/x64"
        };
        search.jetbrains("Android Studio", Path::new("/opt/android-studio"), arch);
        for clion in subdirs(Path::new("/opt"), "clion") {
            search.jetbrains("CLion", &clion, arch);
        }
        if let Some(config) =
            directory("XDG_CONFIG_HOME").or_else(|| directory("HOME").map(|p| p.join(".config")))
        {
            search.vscode(&config);
        }
        search.add(
            "Arduino IDE",
            PathBuf::from("/opt/arduino-ide/resources/app/lib/backend/resources/clangd"),
        );
    }
    search.0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b"").unwrap();
    }

    #[test]
    fn versioned_extension_prefers_newest_and_ignores_unrelated_files() {
        let dir = tempfile::tempdir().unwrap();
        let installs = dir
            .path()
            .join("Code/User/globalStorage/llvm-vs-code-extensions.vscode-clangd/install");
        for version in ["19.1.9", "19.1.10"] {
            fixture(
                &installs
                    .join(format!("{version}/clangd_{version}/bin"))
                    .join(executable()),
            );
        }
        fixture(&dir.path().join("random/project").join(executable()));
        let mut search = Search::default();
        search.vscode(dir.path());
        assert_eq!(search.0.len(), 2);
        assert!(search.0[0].path.starts_with(installs.join("19.1.10")));
    }

    #[cfg(windows)]
    #[test]
    fn explicit_installations_precede_studio_clion_and_arduino() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let explicit = root.join("custom/clangd.exe");
        fixture(&explicit);
        fixture(&root.join("LLVM/bin/clangd.exe"));
        fixture(
            &root.join(
                "Android/Android Studio/plugins/cidr-clangd/bin/clang/win/x64/bin/clangd.exe",
            ),
        );
        fixture(
            &root.join("JetBrains/CLion 2026.1/plugins/clion/bin/clang/win/x64/bin/clangd.exe"),
        );
        fixture(&root.join("Arduino IDE/resources/app/lib/backend/resources/clangd.exe"));
        let mut search = Search::default();
        search.add("PATH", explicit);
        search.windows(&[root.to_owned()], None);
        assert_eq!(
            search
                .0
                .iter()
                .map(|tool| tool.provider)
                .collect::<Vec<_>>(),
            ["PATH", "LLVM", "Android Studio", "CLion", "Arduino IDE"]
        );
    }
}
