use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use serde::Serialize;
use tauri::{AppHandle, State};
#[cfg(desktop)]
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Default)]
pub(crate) struct FileState(Arc<Mutex<Option<PathBuf>>>);

#[derive(Clone, Default)]
pub(crate) struct FolderState(Arc<Mutex<Option<PathBuf>>>);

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

fn set_root(state: &FolderState, path: &Path) -> Result<(), String> {
    *state.0.lock().map_err(|error| error.to_string())? = Some(path.to_path_buf());
    Ok(())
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
            let path = path.canonicalize().map_err(|error| error.to_string())?;
            set_root(&state, &path)?;
            Ok(Some(folder_entry(&path, true)))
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
        let content = fs::read_to_string(&path).map_err(|error| error.to_string())?;
        *state.0.lock().map_err(|error| error.to_string())? = Some(path.clone());
        Ok(document(&path, content))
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

fn document(path: &Path, content: String) -> FileDocument {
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

#[tauri::command]
pub(crate) fn new_file(state: State<'_, FileState>) -> Result<(), String> {
    *state.0.lock().map_err(|error| error.to_string())? = None;
    Ok(())
}

#[tauri::command]
pub(crate) async fn open_file(
    app: AppHandle,
    state: State<'_, FileState>,
    folder: State<'_, FolderState>,
) -> Result<Option<FileDocument>, String> {
    let state = state.inner().clone();
    let folder = folder.inner().clone();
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
            let content = fs::read_to_string(&path).map_err(|error| error.to_string())?;
            *state.0.lock().map_err(|error| error.to_string())? = Some(path.clone());
            if let Some(parent) = path.parent() {
                set_root(
                    &folder,
                    &parent.canonicalize().map_err(|error| error.to_string())?,
                )?;
            }
            Ok(Some(document(&path, content)))
        }
        #[cfg(not(desktop))]
        {
            let _ = (app, state, folder);
            Err("文件选择仅支持桌面端".to_string())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

fn write_atomic(path: &Path, content: &str) -> io::Result<()> {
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
    folder: State<'_, FolderState>,
    content: String,
    save_as: bool,
    suggested_name: String,
    existing_path: Option<String>,
) -> Result<Option<FileDocument>, String> {
    if content.len() > 8 * 1024 * 1024 {
        return Err("文件不能超过 8 MiB".into());
    }
    let state = state.inner().clone();
    let folder = folder.inner().clone();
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
        if let Some(parent) = path.parent() {
            let parent = parent.canonicalize().map_err(|error| error.to_string())?;
            if !root_path(&folder)?.is_some_and(|root| parent.starts_with(root)) {
                set_root(&folder, &parent)?;
            }
        }
        Ok(Some(document(&path, content)))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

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
