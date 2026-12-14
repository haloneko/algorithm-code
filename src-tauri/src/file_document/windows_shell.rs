use super::{folder_entry, ShellAction, ShellResult};
use clipboard_win::{formats::CF_HDROP, raw, Clipboard};
use std::{
    fs,
    path::{Path, PathBuf},
};
use windows::{
    core::{HSTRING, PCWSTR},
    Win32::{
        Foundation::HWND,
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_APARTMENTTHREADED,
        },
        UI::Shell::{
            FileOperation, IFileOperation, IShellItem, SHCreateItemFromParsingName,
            SHGetIDListFromObject, SHOpenFolderAndSelectItems, FOF_ALLOWUNDO,
            FOF_RENAMEONCOLLISION,
        },
    },
};

fn message(error: impl ToString) -> String {
    error.to_string()
}

// Explorer takes DOS or UNC paths, while Rust canonicalizes to verbatim paths.
fn shell_path(path: &Path) -> Result<String, String> {
    let text = path.to_str().ok_or("fileInvalidTarget")?;
    if let Some(share) = text.strip_prefix(r"\\?\UNC\") {
        return Ok(format!(r"\\{share}"));
    }
    Ok(text.strip_prefix(r"\\?\").unwrap_or(text).to_owned())
}

fn effect_format() -> Result<u32, String> {
    raw::register_format("Preferred DropEffect")
        .map(|id| id.get())
        .ok_or_else(|| "fileShellUnavailable".into())
}

fn publish(owner: HWND, path: &Path, cut: bool) -> Result<(), String> {
    let file = shell_path(path)?;
    let format = effect_format()?;
    let _open = Clipboard::new_attempts_for(owner.0, 10).map_err(message)?;
    raw::set_file_list(&[file]).map_err(message)?;
    // DROPEFFECT_COPY / DROPEFFECT_MOVE, stored alongside CF_HDROP.
    let effect = if cut { 2u32 } else { 1u32 };
    raw::set_without_clear(format, &effect.to_le_bytes()).map_err(message)
}

struct Transfer {
    paths: Vec<PathBuf>,
    cut: bool,
    sequence: Option<std::num::NonZeroU32>,
}

fn read_clipboard() -> Result<Transfer, String> {
    let _open = Clipboard::new_attempts(10).map_err(message)?;
    if !raw::is_format_avail(CF_HDROP) {
        return Err("fileClipboardEmpty".into());
    }
    let mut paths = Vec::new();
    raw::get_file_list_path(&mut paths).map_err(message)?;
    if paths.is_empty() {
        return Err("fileClipboardEmpty".into());
    }
    let mut bytes = [0; 4];
    let format = effect_format()?;
    let cut = raw::is_format_avail(format)
        && raw::get(format, &mut bytes).map_err(message)? == 4
        && u32::from_le_bytes(bytes) & 3 == 2;
    Ok(Transfer {
        paths,
        cut,
        sequence: raw::seq_num(),
    })
}

struct Apartment;
impl Apartment {
    fn enter() -> Result<Self, String> {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                .ok()
                .map_err(message)?
        };
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn shell_item(path: &Path) -> Result<IShellItem, String> {
    let name = HSTRING::from(shell_path(path)?);
    unsafe { SHCreateItemFromParsingName(&name, None).map_err(message) }
}

fn reveal(path: &Path) -> Result<(), String> {
    let item = shell_item(path)?;
    unsafe {
        let pidl = SHGetIDListFromObject(&item).map_err(message)?;
        let result = SHOpenFolderAndSelectItems(pidl, None, 0);
        CoTaskMemFree(Some(pidl.cast()));
        result.map_err(message)
    }
}

fn paste_folder(path: &Path) -> Result<&Path, String> {
    if path.is_dir() {
        Ok(path)
    } else {
        path.parent().ok_or_else(|| "fileInvalidTarget".into())
    }
}

pub(super) fn can_paste(path: &Path) -> bool {
    read_clipboard()
        .and_then(|request| plan_transfer(paste_folder(path)?, &request))
        .is_ok_and(|items| !items.is_empty())
}

// Use the same checks when opening the menu and when executing the operation.
fn plan_transfer(folder: &Path, request: &Transfer) -> Result<Vec<(PathBuf, PathBuf)>, String> {
    let mut items = Vec::new();
    for path in &request.paths {
        if !path.is_absolute() || fs::symlink_metadata(path).map_err(message)?.is_symlink() {
            return Err("fileInvalidTarget".into());
        }
        let source = path.canonicalize().map_err(message)?;
        if folder.starts_with(&source) {
            return Err("filePasteRecursive".into());
        }
        let target = folder.join(source.file_name().ok_or("fileInvalidTarget")?);
        if request.cut {
            if target == source {
                continue;
            }
            if target.try_exists().map_err(message)?
                || items
                    .iter()
                    .any(|(_, dest): &(PathBuf, PathBuf)| *dest == target)
            {
                return Err("fileNameConflict".into());
            }
        }
        items.push((source, target));
    }
    Ok(items)
}

fn transfer(owner: HWND, folder: &Path, request: &Transfer) -> Result<ShellResult, String> {
    let items = plan_transfer(folder, request)?;
    if items.is_empty() {
        return Ok(ShellResult::default());
    }
    let destination = shell_item(folder)?;
    let operation: IFileOperation =
        unsafe { CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER).map_err(message)? };
    unsafe {
        operation.SetOwnerWindow(owner).map_err(message)?;
        let flags = if request.cut {
            FOF_ALLOWUNDO
        } else {
            FOF_ALLOWUNDO | FOF_RENAMEONCOLLISION
        };
        #[cfg(test)]
        let flags = (flags & !FOF_ALLOWUNDO) | windows::Win32::UI::Shell::FOF_NO_UI;
        operation.SetOperationFlags(flags).map_err(message)?;
    }
    for (source, _) in &items {
        let item = shell_item(source)?;
        unsafe {
            if request.cut {
                operation.MoveItem(&item, &destination, PCWSTR::null(), None)
            } else {
                operation.CopyItem(&item, &destination, PCWSTR::null(), None)
            }
            .map_err(message)?;
        }
    }
    // Explorer may complete only part of a batch before the user cancels it.
    let outcome = unsafe {
        operation
            .PerformOperations()
            .and_then(|_| operation.GetAnyOperationsAborted())
    };
    let error = match outcome {
        Ok(cancelled) if !cancelled.as_bool() => None,
        Ok(_) => Some("filePasteCancelled".into()),
        Err(e) => Some(message(e)),
    };
    let completed = items
        .iter()
        .filter(|(from, to)| request.cut && matches!(from.try_exists(), Ok(false)) && to.exists())
        .map(|(from, to)| {
            (
                folder_entry(from, to.is_dir()),
                folder_entry(to, to.is_dir()),
            )
        })
        .collect::<Vec<_>>();
    Ok(ShellResult {
        moves: completed,
        error,
    })
}

pub(super) fn run(owner: usize, path: &Path, action: ShellAction) -> Result<ShellResult, String> {
    let owner = HWND(owner as _);
    match action {
        ShellAction::Cut | ShellAction::Copy => publish(owner, path, action == ShellAction::Cut)?,
        ShellAction::Reveal => {
            let _apartment = Apartment::enter()?;
            reveal(path)?;
        }
        ShellAction::Paste => {
            let folder = paste_folder(path)?;
            let request = read_clipboard()?;
            let _apartment = Apartment::enter()?;
            let result = transfer(owner, folder, &request)?;
            if request.cut && result.error.is_none() && request.sequence.is_some() {
                if let Ok(_open) = Clipboard::new_attempts_for(owner.0, 10) {
                    // Don't erase newer clipboard data while a long operation finishes.
                    if raw::seq_num() == request.sequence {
                        let _ = raw::empty();
                    }
                }
            }
            return Ok(result);
        }
    }
    Ok(ShellResult::default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explorer_paths() {
        assert_eq!(shell_path(Path::new(r"\\?\C:\目录")).unwrap(), r"C:\目录");
        assert_eq!(
            shell_path(Path::new(r"\\?\UNC\host\share")).unwrap(),
            r"\\host\share"
        );
    }

    #[test]
    fn shell_copy_and_move() {
        let _apartment = Apartment::enter().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let dir = root.join("子目录");
        let file = root.join("abc.txt");
        let dest = root.join("dest");
        fs::create_dir(&dir).unwrap();
        fs::create_dir(&dest).unwrap();
        fs::write(dir.join("test.py"), "pass").unwrap();
        fs::write(&file, "123").unwrap();
        let mut request = Transfer {
            paths: vec![dir.clone(), file.clone()],
            cut: false,
            sequence: None,
        };
        let run = |folder: &Path, req: &Transfer| transfer(HWND::default(), folder, req);
        assert_eq!(
            run(&dir, &request).err().as_deref(),
            Some("filePasteRecursive")
        );
        let copied = run(&dest, &request).unwrap();
        assert_eq!(copied.error, None);
        assert!(dir.exists() && file.exists());
        assert_eq!(fs::read(dest.join("子目录/test.py")).unwrap(), b"pass");
        assert_eq!(fs::read(dest.join("abc.txt")).unwrap(), b"123");
        assert_eq!(plan_transfer(&root, &request).unwrap().len(), 2);
        request.cut = true;
        assert!(plan_transfer(&root, &request).unwrap().is_empty());
        assert_eq!(
            run(&dest, &request).err().as_deref(),
            Some("fileNameConflict")
        );
        let next = root.join("next");
        fs::create_dir(&next).unwrap();
        let moved = run(&next, &request).unwrap();
        assert_eq!(moved.error, None);
        assert_eq!(moved.moves.len(), 2);
        assert!(!dir.exists() && !file.exists());
        assert_eq!(fs::read(next.join("子目录/test.py")).unwrap(), b"pass");
        assert_eq!(fs::read(next.join("abc.txt")).unwrap(), b"123");
    }
}
