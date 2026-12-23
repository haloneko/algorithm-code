use std::{
    collections::VecDeque,
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, TryLockError},
    thread,
    time::{Duration, SystemTime},
};

use tempfile::TempDir;

use super::super::{compile_cpp, compile_cpp_streams, ActiveDebug, DebugError, Result};

const MAX_DRAFTS: usize = 8;

#[derive(Default)]
pub(super) struct Cache {
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    streams: Option<Arc<Streams>>,
    drafts: VecDeque<Arc<Draft>>,
}

pub(super) struct Draft {
    directory: TempDir,
    source: String,
    dependencies: Option<Vec<Dependency>>,
    streams: Arc<Streams>,
}

impl Draft {
    pub(super) fn binary(&self) -> PathBuf {
        self.directory
            .path()
            .join(format!("solution{}", std::env::consts::EXE_SUFFIX))
    }

    fn valid(&self, source: &str, streams: &Arc<Streams>) -> bool {
        self.source == source
            && Arc::ptr_eq(&self.streams, streams)
            && self.binary().is_file()
            && dependencies_valid(&self.dependencies)
    }
}

pub(super) struct Streams {
    directory: TempDir,
    compiler: PathBuf,
    compiler_stamp: Stamp,
    environment: Vec<Option<OsString>>,
    dependencies: Option<Vec<Dependency>>,
}

impl Streams {
    fn object(&self) -> PathBuf {
        self.directory.path().join("debug_streams.o")
    }

    fn valid(&self, compiler: &Path) -> bool {
        self.compiler == compiler
            && Stamp::read(compiler).is_some_and(|stamp| stamp == self.compiler_stamp)
            && self.environment == environment()
            && self.object().is_file()
            && dependencies_valid(&self.dependencies)
    }
}

impl Cache {
    fn lock(&self, active: &ActiveDebug) -> Result<MutexGuard<'_, State>> {
        loop {
            active.check_cancelled()?;
            match self.state.try_lock() {
                Ok(state) => return Ok(state),
                Err(TryLockError::WouldBlock) => thread::sleep(Duration::from_millis(5)),
                Err(TryLockError::Poisoned(_)) => {
                    return Err(DebugError::failed(
                        "The C++ debug build cache is unavailable.",
                    ));
                }
            }
        }
    }

    pub(super) fn streams(&self, compiler: &Path, active: &ActiveDebug) -> Result<Arc<Streams>> {
        self.lock(active)?.streams(compiler, active)
    }

    pub(super) fn draft(
        &self,
        compiler: &Path,
        root: &Path,
        active: &ActiveDebug,
    ) -> Result<Arc<Draft>> {
        let source = fs::read_to_string(root.join("solution.cpp"))?;
        self.draft_source(compiler, &source, active)
    }

    fn draft_source(
        &self,
        compiler: &Path,
        source: &str,
        active: &ActiveDebug,
    ) -> Result<Arc<Draft>> {
        let mut state = self.lock(active)?;
        let streams = state.streams(compiler, active)?;
        if let Some(index) = state
            .drafts
            .iter()
            .position(|draft| draft.valid(source, &streams))
        {
            let draft = state.drafts.remove(index).unwrap();
            state.drafts.push_front(Arc::clone(&draft));
            log::debug!("Reusing the C++ debug executable");
            return Ok(draft);
        }

        let directory = tempfile::tempdir()?;
        fs::write(directory.path().join("solution.cpp"), source)?;
        let binary = format!("solution{}", std::env::consts::EXE_SUFFIX);
        compile_cpp(
            compiler,
            directory.path(),
            &binary,
            &streams.object(),
            active,
        )?;
        let dependencies = read_dependencies(directory.path());
        let draft = Arc::new(Draft {
            directory,
            source: source.to_owned(),
            dependencies,
            streams,
        });
        // Time-dependent macros must be evaluated for each fresh compilation.
        if !["__TIME__", "__DATE__", "__TIMESTAMP__"]
            .iter()
            .any(|name| draft.source.contains(name))
        {
            state.drafts.push_front(Arc::clone(&draft));
            state.drafts.truncate(MAX_DRAFTS);
        }
        Ok(draft)
    }
}

impl State {
    fn streams(&mut self, compiler: &Path, active: &ActiveDebug) -> Result<Arc<Streams>> {
        // Keep the executable path in the toolchain's directory. Canonicalizing a
        // Windows junction can otherwise change GCC's lookup of cc1plus and DLLs.
        if let Some(cached) = self
            .streams
            .as_ref()
            .filter(|cached| cached.valid(compiler))
        {
            return Ok(Arc::clone(cached));
        }
        let directory = tempfile::tempdir()?;
        let stamp = Stamp::read(compiler)
            .ok_or_else(|| DebugError::failed("The C++ compiler is unavailable."))?;
        let environment = environment();
        compile_cpp_streams(compiler, directory.path(), active)?;
        let dependencies = read_dependencies(directory.path());
        let streams = Arc::new(Streams {
            directory,
            compiler: compiler.to_owned(),
            compiler_stamp: stamp,
            environment,
            dependencies,
        });
        self.streams = Some(Arc::clone(&streams));
        self.drafts.clear();
        Ok(streams)
    }
}

#[derive(PartialEq, Eq)]
struct Stamp {
    length: u64,
    modified: SystemTime,
}

impl Stamp {
    fn read(path: &Path) -> Option<Self> {
        let metadata = fs::metadata(path).ok()?;
        Some(Self {
            length: metadata.len(),
            modified: metadata.modified().ok()?,
        })
    }
}

struct Dependency {
    path: PathBuf,
    stamp: Stamp,
}

fn environment() -> Vec<Option<OsString>> {
    [
        "PATH",
        "CPATH",
        "CPLUS_INCLUDE_PATH",
        "C_INCLUDE_PATH",
        "GCC_EXEC_PREFIX",
        "COMPILER_PATH",
        "LIBRARY_PATH",
        "SOURCE_DATE_EPOCH",
    ]
    .into_iter()
    .map(std::env::var_os)
    .collect()
}

fn dependencies_valid(dependencies: &Option<Vec<Dependency>>) -> bool {
    dependencies.as_ref().is_some_and(|dependencies| {
        dependencies.iter().all(|dependency| {
            Stamp::read(&dependency.path).is_some_and(|stamp| stamp == dependency.stamp)
        })
    })
}

fn read_dependencies(root: &Path) -> Option<Vec<Dependency>> {
    let text = fs::read_to_string(root.join("dependencies.d")).ok()?;
    let paths = dependency_paths(&text)?;
    if paths.is_empty() {
        return None;
    }
    paths
        .into_iter()
        .map(|path| {
            let path = root.join(path);
            let stamp = Stamp::read(&path)?;
            Some(Dependency { path, stamp })
        })
        .collect()
}

// GCC and Clang escape whitespace and backslashes in Make dependency files.
// A fixed target avoids treating a Windows drive colon as the rule delimiter.
fn dependency_paths(text: &str) -> Option<Vec<PathBuf>> {
    let text = text.replace("\\\r\n", "").replace("\\\n", "");
    let text = text.strip_prefix("debug-draft:")?;
    let mut paths = Vec::new();
    let mut word = String::new();
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\\' if chars
                .peek()
                .is_some_and(|next| next.is_whitespace() || matches!(next, '\\' | '#')) =>
            {
                word.push(chars.next()?);
            }
            '$' if chars.peek() == Some(&'$') => {
                word.push(chars.next()?);
            }
            ch if ch.is_whitespace() => {
                if !word.is_empty() {
                    paths.push(PathBuf::from(std::mem::take(&mut word)));
                }
            }
            ch => word.push(ch),
        }
    }
    if !word.is_empty() {
        paths.push(PathBuf::from(word));
    }
    Some(paths)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dependency_paths_preserve_windows_drives_spaces_and_continuations() {
        let text = "debug-draft: solution.cpp \\\n C:/MinGW/include/stdio.h \\\r\n C:/Program\\ Files/tool/header.hpp C:\\headers\\item.hpp dollar$$.h\\#\n";
        assert_eq!(
            dependency_paths(text).unwrap(),
            vec![
                PathBuf::from("solution.cpp"),
                PathBuf::from("C:/MinGW/include/stdio.h"),
                PathBuf::from("C:/Program Files/tool/header.hpp"),
                PathBuf::from(r"C:\headers\item.hpp"),
                PathBuf::from("dollar$.h#"),
            ]
        );
        assert!(dependency_paths("unrecognized-target: a.cpp").is_none());
    }

    #[test]
    fn missing_and_changed_dependencies_invalidate_cached_builds() {
        let directory = tempfile::tempdir().unwrap();
        let header = directory.path().join("header.hpp");
        fs::write(&header, "#define VALUE 1\n").unwrap();
        fs::write(
            directory.path().join("dependencies.d"),
            "debug-draft: header.hpp\n",
        )
        .unwrap();
        let dependencies = read_dependencies(directory.path());
        assert!(dependencies_valid(&dependencies));
        fs::write(&header, "#define VALUE 1234\n").unwrap();
        assert!(!dependencies_valid(&dependencies));
        fs::remove_file(&header).unwrap();
        assert!(!dependencies_valid(&dependencies));
        assert!(!dependencies_valid(&None));
    }

    #[test]
    fn cancelled_cache_wait_returns_without_blocking() {
        let cache = Cache::default();
        let _guard = cache.state.lock().unwrap();
        let active = ActiveDebug::default();
        active.cancel();
        assert!(matches!(cache.lock(&active), Err(error) if error.code == "debug_cancelled"));
    }

    #[test]
    #[ignore = "requires a local C++ compiler"]
    fn shares_streams_and_executables_and_rebuilds_changed_source() {
        let Some((_, compiler)) = crate::editor::toolchain::find_cpp() else {
            return;
        };
        let cache = Cache::default();
        let active = ActiveDebug::default();
        let first = cache.streams(&compiler, &active).unwrap();
        let second = cache.streams(&compiler, &active).unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("solution.cpp");
        fs::write(&path, "int main() { return 0; }\n").unwrap();
        let a = cache.draft(&compiler, directory.path(), &active).unwrap();
        let b = cache.draft(&compiler, directory.path(), &active).unwrap();
        assert!(Arc::ptr_eq(&a, &b));
        fs::write(&path, "int main() { return 1; }\n").unwrap();
        let c = cache.draft(&compiler, directory.path(), &active).unwrap();
        assert!(!Arc::ptr_eq(&a, &c));
        assert!(Arc::ptr_eq(&a.streams, &c.streams));
    }
}
