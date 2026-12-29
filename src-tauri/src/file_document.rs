use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(desktop)]
use tauri_plugin_dialog::DialogExt;

pub(crate) mod watch;
pub(crate) mod workspace;
#[cfg(windows)]
mod windows_shell;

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

fn checked_path_with_root(state: &FolderState, path: &Path) -> Result<(PathBuf, PathBuf), String> {
    let root = root_path(state)?.ok_or("请先打开文件夹")?;
    let canonical = path.canonicalize().map_err(|error| error.to_string())?;
    if !canonical.starts_with(&root) {
        return Err("文件不在打开的文件夹中".into());
    }
    Ok((canonical, root))
}

fn checked_path(state: &FolderState, path: &Path) -> Result<PathBuf, String> {
    checked_path_with_root(state, path).map(|(canonical, _)| canonical)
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

#[derive(Clone, serde::Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(crate) enum FileEdit {
    Create { name: String },
    CreateFolder { name: String },
    Rename { name: String, directory: bool },
    Trash { directory: bool },
}

fn file_destination(parent: &Path, name: &str) -> Result<PathBuf, String> {
    if name.trim().is_empty()
        || name.ends_with([' ', '.'])
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(char::is_control)
    {
        return Err("fileInvalidName".into());
    }
    #[cfg(windows)]
    {
        let stem = name
            .split('.')
            .next()
            .unwrap_or("")
            .trim_end()
            .to_ascii_uppercase();
        if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || ["COM", "LPT"].iter().any(|prefix| {
                stem.strip_prefix(prefix)
                    .is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
            })
        {
            return Err("fileInvalidName".into());
        }
    }
    Ok(parent.join(name))
}

fn edit_error(error: io::Error) -> String {
    if error.kind() == io::ErrorKind::AlreadyExists {
        "fileNameConflict".into()
    } else {
        error.to_string()
    }
}

fn apply_file_edit(
    folder: &FolderState,
    path: &Path,
    edit: FileEdit,
    recycle: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<Option<FolderEntry>, String> {
    let source = checked_path(folder, path)?;
    let entry = fs::symlink_metadata(path).map_err(edit_error)?;
    if !entry.is_file() && !entry.is_dir() {
        return Err("fileInvalidTarget".into());
    }

    let directory = match &edit {
        FileEdit::Create { name } | FileEdit::CreateFolder { name } => {
            if !entry.is_dir() {
                return Err("fileInvalidTarget".into());
            }
            let target = file_destination(&source, name)?;
            let creating_folder = matches!(edit, FileEdit::CreateFolder { .. });
            if creating_folder {
                fs::create_dir(&target).map_err(edit_error)?;
            } else {
                fs::File::create_new(&target).map_err(edit_error)?;
            }
            return Ok(Some(folder_entry(&target, creating_folder)));
        }
        FileEdit::Rename { directory, .. } | FileEdit::Trash { directory } => *directory,
    };
    // A stale file row must never authorize recycling a directory in its place.
    let parent = source.parent().ok_or("fileInvalidTarget")?;
    if directory != entry.is_dir() || source != path {
        return Err("fileInvalidTarget".into());
    }
    let root = root_path(folder)?.ok_or("fileInvalidTarget")?;
    let result = if let FileEdit::Rename { name, .. } = edit {
        let target = file_destination(parent, &name)?;
        if target != source {
            match fs::symlink_metadata(&target) {
                Ok(meta)
                    if cfg!(windows)
                        && !meta.is_symlink()
                        && target.canonicalize().ok().as_ref() == Some(&source) => {}
                Ok(_) => return Err("fileNameConflict".into()),
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(edit_error(e)),
            }
            fs::rename(&source, &target).map_err(edit_error)?;
        }
        Some(target)
    } else {
        recycle(&source)?;
        None
    };
    if source == root {
        set_root(folder, result.as_deref())?;
    }
    Ok(result.as_deref().map(|p| folder_entry(p, directory)))
}

#[tauri::command]
pub(crate) async fn edit_folder_file(
    folder: State<'_, FolderState>,
    state: State<'_, FileState>,
    path: String,
    edit: FileEdit,
) -> Result<Option<FolderEntry>, String> {
    let folder = folder.inner().clone();
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut current = state.0.lock().map_err(|error| error.to_string())?;
        let path = Path::new(&path);
        let entry = apply_file_edit(&folder, path, edit.clone(), |source| {
            trash::delete(source).map_err(|error| error.to_string())
        })?;
        match edit {
            FileEdit::Create { .. } => {
                *current = entry.as_ref().map(|item| PathBuf::from(&item.path))
            }
            FileEdit::CreateFolder { .. } => {}
            _ => {
                if let Some(rest) = current
                    .as_deref()
                    .and_then(|file| file.strip_prefix(path).ok())
                {
                    *current = entry.as_ref().map(|item| {
                        let mut next = PathBuf::from(&item.path);
                        if !rest.as_os_str().is_empty() {
                            next.push(rest);
                        }
                        next
                    });
                }
            }
        }
        Ok(entry)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn can_paste_files(
    folder: State<'_, FolderState>,
    path: String,
) -> Result<bool, String> {
    #[cfg(windows)]
    {
        let folder = folder.inner().clone();
        tauri::async_runtime::spawn_blocking(move || {
            checked_path_with_root(&folder, Path::new(&path)).is_ok_and(|(source, root)| {
                source == Path::new(&path) && windows_shell::can_paste(&root, &source)
            })
        })
        .await
        .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (folder, path);
        Ok(false)
    }
}

#[tauri::command]
pub(crate) async fn file_shell_action(
    window: tauri::WebviewWindow,
    folder: State<'_, FolderState>,
    state: State<'_, FileState>,
    path: String,
    action: ShellAction,
) -> Result<ShellResult, String> {
    let folder = folder.inner().clone();
    let state = state.inner().clone();
    #[cfg(windows)]
    let owner = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
    tauri::async_runtime::spawn_blocking(move || {
        let (source, root) = checked_path_with_root(&folder, Path::new(&path))?;
        if source != Path::new(&path) {
            return Err("fileInvalidTarget".into());
        }
        #[cfg(windows)]
        {
            let result = windows_shell::run(owner, &root, &source, action)?;
            if !result.moves.is_empty() {
                let mut current = state.0.lock().map_err(|e| e.to_string())?;
                for (old, new) in &result.moves {
                    if let Some(tail) = current
                        .as_ref()
                        .and_then(|p| p.strip_prefix(&old.path).ok())
                    {
                        let mut path = PathBuf::from(&new.path);
                        if !tail.as_os_str().is_empty() {
                            path.push(tail);
                        }
                        *current = Some(path);
                        break;
                    }
                }
            }
            Ok(result)
        }
        #[cfg(not(windows))]
        {
            let _ = (window, state, root, action);
            Err("fileShellUnavailable".into())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ShellAction {
    Reveal,
    Copy,
    Cut,
    Paste,
}

#[derive(Default, Serialize)]
pub(crate) struct ShellResult {
    moves: Vec<(FolderEntry, FolderEntry)>,
    pasted: Vec<FolderEntry>,
    error: Option<String>,
}

#[tauri::command]
pub(crate) async fn open_file_path(
    state: State<'_, FileState>,
    folder: State<'_, FolderState>,
    path: String,
    after_paste: Option<bool>,
) -> Result<Option<FileDocument>, String> {
    let state = state.inner().clone();
    let folder = folder.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = checked_path(&folder, Path::new(&path))?;
        if after_paste.unwrap_or(false) {
            return open_pasted_file(&state, &path);
        }
        read_file_at_path(&state, &path).map(Some)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Clone, Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileDocument {
    name: String,
    path: String,
    content: String,
    version: Option<String>,
}

pub(crate) fn document(path: &Path, content: String) -> FileDocument {
    document_at_version(path, content, file_version(path))
}

fn document_at_version(path: &Path, content: String, version: Option<String>) -> FileDocument {
    FileDocument {
        name: path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        path: path.to_string_lossy().into_owned(),
        content,
        version,
    }
}

const MAX_DOCUMENT_BYTES: usize = 8 * 1024 * 1024;

// Use a string so IPC preserves sub-millisecond timestamps.
fn file_version(path: &Path) -> Option<String> {
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_DOCUMENT_BYTES as u64 {
        return None;
    }
    let modified = metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    Some(format!("{}:{}", modified.as_nanos(), metadata.len()))
}

fn read_editable_text(path: &Path) -> Result<Option<String>, String> {
    use std::io::Read;

    let file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut content = String::new();
    if file
        .take(MAX_DOCUMENT_BYTES as u64 + 1)
        .read_to_string(&mut content)
        .is_err()
        || content.len() > MAX_DOCUMENT_BYTES
        || content.contains('\0')
    {
        return Ok(None);
    }
    Ok(Some(content))
}

#[derive(serde::Deserialize)]
pub(crate) struct FileCheck {
    path: PathBuf,
    version: Option<String>,
}

// Refreshing a background tab must not change FileState or the workspace folder.
fn changed_file(check: FileCheck) -> Option<FileDocument> {
    let path = &check.path;
    let version = file_version(path)?;
    if check.version.as_ref() == Some(&version) {
        return None;
    }
    let content = read_editable_text(path).ok()??;
    // A writer may have replaced the file while it was being read.
    if file_version(path).as_ref() != Some(&version) {
        return None;
    }
    Some(document_at_version(path, content, Some(version)))
}

#[tauri::command]
pub(crate) async fn read_changed_files(files: Vec<FileCheck>) -> Result<Vec<FileDocument>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        files.into_iter().filter_map(changed_file).collect()
    })
    .await
    .map_err(|error| error.to_string())
}

// Pasting arbitrary files is valid even when the text editor cannot open them.
fn open_pasted_file(state: &FileState, path: &Path) -> Result<Option<FileDocument>, String> {
    let version = file_version(path);
    let Some(content) = read_editable_text(path)? else {
        return Ok(None);
    };
    *state.0.lock().map_err(|error| error.to_string())? = Some(path.to_path_buf());
    Ok(Some(document_at_version(path, content, version)))
}

fn read_file_at_path(state: &FileState, path: &Path) -> Result<FileDocument, String> {
    let path = path.canonicalize().map_err(|error| error.to_string())?;
    if !path.is_file() {
        return Err("所选路径不是文件".into());
    }
    let version = file_version(&path);
    let content = fs::read_to_string(&path).map_err(|error| error.to_string())?;
    *state.0.lock().map_err(|error| error.to_string())? = Some(path.clone());
    Ok(document_at_version(&path, content, version))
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
    if content.len() > MAX_DOCUMENT_BYTES {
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

    fn apply_file_edit(
        folder: &FolderState,
        path: &Path,
        edit: FileEdit,
    ) -> Result<Option<FolderEntry>, String> {
        super::apply_file_edit(folder, path, edit, |source| {
            fs::rename(source, source.with_file_name("recycled")).map_err(edit_error)
        })
    }

    #[test]
    fn refresh_detects_replacement_and_skips_unchanged_files() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("demo.py");
        fs::write(&path, "old").unwrap();
        let initial = read_file_at_path(&FileState::default(), &path).unwrap();
        let check = |version| {
            changed_file(FileCheck {
                path: path.clone(),
                version,
            })
        };
        assert!(check(initial.version.clone()).is_none());
        write_atomic(&path, "new\r\ncontent").unwrap();
        let updated = check(initial.version).unwrap();
        assert_eq!(updated.content, "new\r\ncontent");
        assert!(check(updated.version).is_none());
        // Native notifications force a read even if timestamp and size match.
        assert_eq!(check(None).unwrap().content, "new\r\ncontent");
    }

    #[test]
    fn refresh_ignores_missing_or_invalid_files_and_accepts_empty_text() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("demo.txt");
        let read = || {
            changed_file(FileCheck {
                path: path.clone(),
                version: None,
            })
        };
        assert!(read().is_none());
        for bytes in [b"a\0b", b"a\xffb"] {
            fs::write(&path, bytes).unwrap();
            assert!(read().is_none());
        }
        fs::write(&path, "").unwrap();
        assert_eq!(read().unwrap().content, "");
    }

    #[test]
    fn pasting_only_opens_editable_text_files() {
        let directory = tempfile::tempdir().unwrap();
        let state = FileState::default();
        let text = directory.path().join("example copy.py");
        fs::write(&text, "print(1)").unwrap();
        let opened = open_pasted_file(&state, &text).unwrap().unwrap();
        assert_eq!(opened.content, "print(1)");

        let binary = directory.path().join("data");
        for bytes in [b"a\0b", b"a\xffb"] {
            fs::write(&binary, bytes).unwrap();
            assert!(open_pasted_file(&state, &binary).unwrap().is_none());
        }
        fs::write(&binary, vec![b'a'; MAX_DOCUMENT_BYTES + 1]).unwrap();
        assert!(open_pasted_file(&state, &binary).unwrap().is_none());
        assert_eq!(*state.0.lock().unwrap(), Some(text));
    }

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
    fn folder_files_keep_custom_extensions_and_never_replace_a_sibling() {
        let temp = tempfile::tempdir().unwrap();
        let folder = FolderState::default();
        open_folder_at_path(&folder, temp.path()).unwrap();
        let dir = temp.path().join("src");
        fs::create_dir(&dir).unwrap();
        let create =
            |name: &str| apply_file_edit(&folder, &dir, FileEdit::Create { name: name.into() });
        let file = create("示例.test.in").unwrap().unwrap();
        assert_eq!(file.name, "示例.test.in");
        let path = Path::new(&file.path);
        fs::write(path, "data").unwrap();
        assert!(create("示例.test.in").is_err());
        create("taken.py").unwrap();
        let rename = |name: &str| {
            apply_file_edit(
                &folder,
                path,
                FileEdit::Rename {
                    name: name.into(),
                    directory: false,
                },
            )
        };
        assert!(rename("taken.py").is_err());
        assert!(rename("../other").is_err());
        let next = rename("new.cpp").unwrap().unwrap();
        assert!(!path.exists());
        assert_eq!(fs::read_to_string(&next.path).unwrap(), "data");
        assert_eq!(fs::read_to_string(dir.join("taken.py")).unwrap(), "");
        apply_file_edit(
            &folder,
            Path::new(&next.path),
            FileEdit::Trash { directory: false },
        )
        .unwrap();
        assert!(!Path::new(&next.path).exists());
    }

    #[test]
    fn folder_edits_reject_invalid_names_directories_and_external_paths() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("root");
        fs::create_dir(&root).unwrap();
        let folder = FolderState::default();
        open_folder_at_path(&folder, &root).unwrap();
        for name in [
            "",
            "  ",
            "..",
            ".",
            "bad.",
            "../a",
            "a/b",
            "a\\b",
            "a:b",
            "bad\0name",
        ] {
            assert!(
                apply_file_edit(&folder, &root, FileEdit::Create { name: name.into() }).is_err()
            );
        }
        let outside = temp.path().join("other");
        fs::write(&outside, "keep").unwrap();
        for path in [&root, &outside] {
            assert!(apply_file_edit(&folder, path, FileEdit::Trash { directory: false }).is_err());
            assert!(apply_file_edit(
                &folder,
                path,
                FileEdit::Rename {
                    name: "new".into(),
                    directory: false
                }
            )
            .is_err());
        }
        assert_eq!(fs::read_to_string(outside).unwrap(), "keep");
        assert!(root.exists());
    }

    #[test]
    fn folder_edits_preserve_contents_and_failure_never_falls_back_to_delete() {
        let temp = tempfile::tempdir().unwrap();
        let folder = FolderState::default();
        let root = temp.path().join("workspace");
        fs::create_dir(&root).unwrap();
        open_folder_at_path(&folder, &root).unwrap();
        let root = root.canonicalize().unwrap();
        let create = || {
            apply_file_edit(
                &folder,
                &root,
                FileEdit::CreateFolder {
                    name: "nested".into(),
                },
            )
        };
        let sub = create().unwrap().unwrap();
        assert!(sub.is_directory && create().is_err());
        let path = Path::new(&sub.path);
        fs::write(path.join("keep.py"), "code").unwrap();
        let rename = |name: &str| FileEdit::Rename {
            name: name.into(),
            directory: true,
        };
        let moved = apply_file_edit(&folder, path, rename("moved"))
            .unwrap()
            .unwrap();
        let moved = Path::new(&moved.path);
        let trash = FileEdit::Trash { directory: true };
        assert!(
            super::apply_file_edit(&folder, moved, trash.clone(), |_| Err("unavailable".into()))
                .is_err()
        );
        assert_eq!(fs::read_to_string(moved.join("keep.py")).unwrap(), "code");
        apply_file_edit(&folder, moved, trash.clone()).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("recycled/keep.py")).unwrap(),
            "code"
        );
        let changed = apply_file_edit(&folder, &root, rename("renamed"))
            .unwrap()
            .unwrap();
        let renamed = Path::new(&changed.path);
        assert_eq!(root_path(&folder).unwrap().as_deref(), Some(renamed));
        apply_file_edit(&folder, renamed, trash).unwrap();
        assert!(root_path(&folder).unwrap().is_none());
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
