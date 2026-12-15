use notify::{
    event::{AccessKind, AccessMode, MetadataKind, ModifyKind},
    Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};
use tauri::{ipc::Channel, Manager, Resource, ResourceId, Webview};

struct OpenFiles {
    _watcher: RecommendedWatcher,
}

impl Resource for OpenFiles {}

// Match even when an atomic save temporarily removes the file, so don't canonicalize.
fn path_key(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy().replace('/', "\\").to_lowercase();
        if let Some(share) = text.strip_prefix(r"\\?\unc\") {
            return PathBuf::from(format!(r"\\{share}"));
        }
        PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(&text))
    }
    #[cfg(not(windows))]
    path.to_owned()
}

fn subscribe(
    paths: Vec<PathBuf>,
    changed: impl Fn(Vec<PathBuf>) + Send + 'static,
) -> Result<OpenFiles, String> {
    let mut files = HashMap::new();
    let mut directories = HashMap::new();
    for path in paths {
        let parent = path
            .parent()
            .filter(|p| p.is_absolute())
            .ok_or("fileInvalidTarget")?;
        directories.insert(path_key(parent), parent.to_owned());
        files.insert(path_key(&path), path);
    }
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        let event = match result {
            Ok(event) if !event.need_rescan() && !event.paths.is_empty() => event,
            _ => return changed(Vec::new()),
        };
        match event.kind {
            EventKind::Access(AccessKind::Close(AccessMode::Write)) => (),
            EventKind::Access(_)
            | EventKind::Modify(ModifyKind::Metadata(MetadataKind::AccessTime)) => return,
            _ => (),
        }
        let matched: Vec<_> = event
            .paths
            .iter()
            .filter_map(|path| files.get(&path_key(path)).cloned())
            .collect();
        if !matched.is_empty() {
            changed(matched);
        }
    })
    .map_err(|error| error.to_string())?;
    // Watching the parent keeps notifications alive across replace-by-rename saves.
    for directory in directories.values() {
        watcher
            .watch(directory, RecursiveMode::NonRecursive)
            .map_err(|error| error.to_string())?;
    }
    Ok(OpenFiles { _watcher: watcher })
}

#[tauri::command]
pub(crate) async fn watch_open_files(
    webview: Webview,
    paths: Vec<PathBuf>,
    on_change: Channel<Vec<PathBuf>>,
) -> Result<ResourceId, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let resource = subscribe(paths, move |paths| {
            let _ = on_change.send(paths);
        })?;
        Ok(webview.resources_table().add(resource))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};

    #[test]
    fn reports_in_place_edits_to_canonical_paths() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("source.py");
        std::fs::write(&file, "a=1").unwrap();
        let canonical = file.canonicalize().unwrap();
        let (tx, rx) = mpsc::channel();
        let _subscription = subscribe(vec![canonical.clone()], move |paths| {
            let _ = tx.send(paths);
        })
        .unwrap();
        std::fs::write(&file, "a=2").unwrap();
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(5)).unwrap(),
            vec![canonical]
        );
    }

    #[test]
    fn only_open_files_report_atomic_replacements() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("source.py");
        std::fs::write(&file, "before").unwrap();
        let (tx, rx) = mpsc::channel();
        let _subscription = subscribe(vec![file.clone()], move |paths| {
            let _ = tx.send(paths);
        })
        .unwrap();
        std::fs::write(dir.path().join("other.py"), "unrelated").unwrap();
        super::super::write_atomic(&file, "after").unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), vec![file]);
    }

    #[cfg(windows)]
    #[test]
    fn matches_windows_canonical_paths_and_dialog_paths() {
        assert_eq!(
            path_key(Path::new(r"\\?\C:\Dir\File.py")),
            path_key(Path::new("c:/dir/file.py"))
        );
        assert_eq!(
            path_key(Path::new(r"\\?\UNC\Server\Dir\f")),
            path_key(Path::new(r"\\server\dir\f"))
        );
    }
}
