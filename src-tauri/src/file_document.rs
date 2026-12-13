use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(desktop)]
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Default)]
pub(crate) struct FileState(Arc<Mutex<Option<PathBuf>>>);

#[derive(Clone, Default)]
pub(crate) struct FolderState(Arc<Mutex<Option<PathBuf>>>);

#[derive(Default)]
pub(crate) struct PendingOpenPaths(Mutex<Vec<String>>);

fn resolve_open_paths(paths: impl IntoIterator<Item = PathBuf>, cwd: &Path) -> Vec<String> {
    paths
        .into_iter()
        .filter_map(|path| {
            let path = if path.is_absolute() {
                path
            } else {
                cwd.join(path)
            };
            path.canonicalize()
                .ok()
                .filter(|path| path.is_file() || path.is_dir())
        })
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}

pub(crate) fn queue_open_paths(
    app: &AppHandle,
    paths: impl IntoIterator<Item = PathBuf>,
    cwd: &Path,
) {
    let paths = resolve_open_paths(paths, cwd);
    if paths.is_empty() {
        return;
    }
    match app.state::<PendingOpenPaths>().0.lock() {
        Ok(mut pending) => pending.extend(paths),
        Err(error) => {
            log::error!("Could not queue paths from another launch: {error}");
            return;
        }
    }
    let _ = app.emit_to("main", "open-paths-requested", ());
}

#[tauri::command]
pub(crate) fn take_pending_open_paths(
    pending: State<'_, PendingOpenPaths>,
) -> Result<Vec<String>, String> {
    let mut pending = pending.0.lock().map_err(|error| error.to_string())?;
    Ok(std::mem::take(&mut *pending))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderEntry {
    name: String,
    path: String,
    is_directory: bool,
}

fn folder_entry(path: &Path, is_directory: bool) -> FolderEntry {
    FolderEntry {
        name: path
            .file_name()
            .unwrap_or(path.as_os_str())
            .to_string_lossy()
            .into_owned(),
        path: path.to_string_lossy().into_owned(),
        is_directory,
    }
}

fn root_path(state: &FolderState) -> Result<Option<PathBuf>, String> {
    Ok(state.0.lock().map_err(|error| error.to_string())?.clone())
}

fn set_root(state: &FolderState, path: Option<&Path>) -> Result<(), String> {
    *state.0.lock().map_err(|error| error.to_string())? = path.map(Path::to_path_buf);
    Ok(())
}

fn open_folder_at_path(state: &FolderState, path: &Path) -> Result<FolderEntry, String> {
    let path = path.canonicalize().map_err(|error| error.to_string())?;
    if !path.is_dir() {
        return Err("所选路径不是文件夹".into());
    }
    set_root(state, Some(&path))?;
    Ok(folder_entry(&path, true))
}

fn checked_path(state: &FolderState, path: &Path) -> Result<PathBuf, String> {
    let root = root_path(state)?.ok_or("请先打开文件夹")?;
    let canonical = path.canonicalize().map_err(|error| error.to_string())?;
    if !canonical.starts_with(root) {
        return Err("文件不在打开的文件夹中".into());
    }
    Ok(canonical)
}

#[tauri::command]
pub(crate) fn current_folder(state: State<'_, FolderState>) -> Result<Option<FolderEntry>, String> {
    Ok(root_path(&state)?.map(|path| folder_entry(&path, true)))
}

#[tauri::command]
pub(crate) fn close_folder(state: State<'_, FolderState>) -> Result<(), String> {
    set_root(&state, None)
}

#[tauri::command]
pub(crate) async fn open_folder(
    app: AppHandle,
    state: State<'_, FolderState>,
) -> Result<Option<FolderEntry>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(desktop)]
        {
            let Some(selected) = app.dialog().file().blocking_pick_folder() else {
                return Ok(None);
            };
            let path = selected.into_path().map_err(|error| error.to_string())?;
            Ok(Some(open_folder_at_path(&state, &path)?))
        }
        #[cfg(not(desktop))]
        {
            let _ = (app, state);
            Err("文件夹选择仅支持桌面端".to_string())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn read_directory(
    state: State<'_, FolderState>,
    path: String,
) -> Result<Vec<FolderEntry>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let directory = checked_path(&state, Path::new(&path))?;
        let mut entries = fs::read_dir(directory)
            .map_err(|error| error.to_string())?
            .map(|item| {
                let item = item.map_err(|error| error.to_string())?;
                let kind = item.file_type().map_err(|error| error.to_string())?;
                Ok(folder_entry(&item.path(), kind.is_dir()))
            })
            .collect::<Result<Vec<_>, String>>()?;
        entries.sort_by(|left, right| {
            right
                .is_directory
                .cmp(&left.is_directory)
                .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
        });
        Ok(entries)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn open_file_path(
    state: State<'_, FileState>,
    folder: State<'_, FolderState>,
    path: String,
) -> Result<FileDocument, String> {
    let state = state.inner().clone();
    let folder = folder.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = checked_path(&folder, Path::new(&path))?;
        read_file_at_path(&state, &path)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileDocument {
    name: String,
    path: String,
    content: String,
}

pub(crate) fn document(path: &Path, content: String) -> FileDocument {
    FileDocument {
        name: path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        path: path.to_string_lossy().into_owned(),
        content,
    }
}

fn read_file_at_path(state: &FileState, path: &Path) -> Result<FileDocument, String> {
    let path = path.canonicalize().map_err(|error| error.to_string())?;
    if !path.is_file() {
        return Err("所选路径不是文件".into());
    }
    let content = fs::read_to_string(&path).map_err(|error| error.to_string())?;
    *state.0.lock().map_err(|error| error.to_string())? = Some(path.clone());
    Ok(document(&path, content))
}

#[derive(Serialize)]
#[serde(tag = "kind", content = "entry", rename_all = "camelCase")]
pub(crate) enum OpenedPath {
    File(FileDocument),
    Folder(FolderEntry),
}

fn open_external_at_path(
    state: &FileState,
    folder: &FolderState,
    path: &Path,
) -> Result<OpenedPath, String> {
    if path.is_dir() {
        open_folder_at_path(folder, path).map(OpenedPath::Folder)
    } else {
        read_file_at_path(state, path).map(OpenedPath::File)
    }
}

#[tauri::command]
pub(crate) async fn open_external_path(
    state: State<'_, FileState>,
    folder: State<'_, FolderState>,
    path: String,
) -> Result<OpenedPath, String> {
    let state = state.inner().clone();
    let folder = folder.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        open_external_at_path(&state, &folder, Path::new(&path))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) fn new_file(state: State<'_, FileState>) -> Result<(), String> {
    *state.0.lock().map_err(|error| error.to_string())? = None;
    Ok(())
}

#[tauri::command]
pub(crate) async fn open_file(
    app: AppHandle,
    state: State<'_, FileState>,
) -> Result<Option<FileDocument>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(desktop)]
        {
            let selected = app
                .dialog()
                .file()
                .add_filter(
                    "代码文件",
                    &["cpp", "cc", "cxx", "h", "hh", "hpp", "py", "pyw", "txt"],
                )
                .blocking_pick_file();
            let Some(selected) = selected else {
                return Ok(None);
            };
            let path = selected.into_path().map_err(|error| error.to_string())?;
            Ok(Some(read_file_at_path(&state, &path)?))
        }
        #[cfg(not(desktop))]
        {
            let _ = (app, state);
            Err("文件选择仅支持桌面端".to_string())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn write_atomic(path: &Path, content: &str) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("无效的保存位置"))?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
    std::io::Write::write_all(&mut temporary, content.as_bytes())?;
    temporary.as_file().sync_all()?;
    temporary.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn save_file(
    app: AppHandle,
    state: State<'_, FileState>,
    content: String,
    save_as: bool,
    suggested_name: String,
    existing_path: Option<String>,
) -> Result<Option<FileDocument>, String> {
    if content.len() > 8 * 1024 * 1024 {
        return Err("文件不能超过 8 MiB".into());
    }
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let previous = existing_path.map(PathBuf::from);
        let path = if save_as || previous.is_none() {
            #[cfg(desktop)]
            {
                let mut dialog = app.dialog().file();
                let name = previous
                    .as_ref()
                    .and_then(|path| path.file_name())
                    .and_then(|name| name.to_str())
                    .unwrap_or(&suggested_name);
                dialog = dialog.set_file_name(name);
                let Some(selected) = dialog.blocking_save_file() else {
                    return Ok(None);
                };
                selected.into_path().map_err(|error| error.to_string())?
            }
            #[cfg(not(desktop))]
            {
                return Err("文件选择仅支持桌面端".to_string());
            }
        } else {
            previous.expect("checked above")
        };
        write_atomic(&path, &content).map_err(|error| error.to_string())?;
        *state.0.lock().map_err(|error| error.to_string())? = Some(path.clone());
        Ok(Some(document(&path, content)))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_paths_resolve_relative_files_and_folders() {
        let directory = tempfile::tempdir().unwrap();
        fs::write(directory.path().join("sample.py"), "print(1)\n").unwrap();
        fs::create_dir(directory.path().join("workspace")).unwrap();
        let paths = resolve_open_paths(
            [
                PathBuf::from("sample.py"),
                PathBuf::from("workspace"),
                PathBuf::from("missing.py"),
            ],
            directory.path(),
        );
        assert_eq!(paths.len(), 2);
        assert_eq!(
            Path::new(&paths[0]),
            directory.path().join("sample.py").canonicalize().unwrap()
        );
        assert_eq!(
            Path::new(&paths[1]),
            directory.path().join("workspace").canonicalize().unwrap()
        );
    }

    #[test]
    fn external_paths_open_folder_or_file_without_changing_the_file_parent() {
        let directory = tempfile::tempdir().unwrap();
        let workspace = directory.path().join("workspace");
        fs::create_dir(&workspace).unwrap();
        let external = directory.path().join("external.py");
        fs::write(&external, "print(1)\n").unwrap();
        let file = FileState::default();
        let folder = FolderState::default();
        let opened_folder = open_external_at_path(&file, &folder, &workspace).unwrap();
        assert!(matches!(opened_folder, OpenedPath::Folder(_)));

        let opened = open_external_at_path(&file, &folder, &external).unwrap();
        assert!(matches!(opened, OpenedPath::File(file) if file.content == "print(1)\n"));
        assert_eq!(
            root_path(&folder).unwrap(),
            Some(workspace.canonicalize().unwrap())
        );
    }

    #[test]
    fn closing_folder_clears_root_and_keeps_files_intact() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("sample.py");
        fs::write(&path, "print(1)").unwrap();
        let folder = FolderState::default();
        open_folder_at_path(&folder, directory.path()).unwrap();
        assert!(checked_path(&folder, &path).is_ok());

        set_root(&folder, None).unwrap();
        assert_eq!(root_path(&folder).unwrap(), None);
        assert!(checked_path(&folder, &path).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "print(1)");

        open_folder_at_path(&folder, directory.path()).unwrap();
        assert!(checked_path(&folder, &path).is_ok());
    }

    #[test]
    fn atomic_save_replaces_existing_utf8_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("example.cpp");
        fs::write(&path, "旧内容").unwrap();
        write_atomic(&path, "int main() { return 0; }\n").unwrap();
        assert_eq!(
            fs::read_to_string(path).unwrap(),
            "int main() { return 0; }\n"
        );
    }
}
