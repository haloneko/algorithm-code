use super::{folder_entry, ShellAction, ShellResult};
use clipboard_win::{formats::CF_HDROP, raw, Clipboard};
use std::{
    collections::HashSet,
    fs, io,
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
            FOF_RENAMEONCOLLISION, FOF_SILENT,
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
    raw::empty().map_err(message)?;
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

pub(super) fn can_paste(root: &Path, path: &Path) -> bool {
    read_clipboard()
        .and_then(|request| plan_transfer(root, path, &request))
        .is_ok_and(|items| !items.is_empty())
}

fn next_copy_name(name: &str, directory: bool) -> String {
    let split = name.rfind('.').filter(|&i| !directory && i > 0);
    let (stem, ext) = name.split_at(split.unwrap_or(name.len()));
    if stem
        .strip_suffix(" copy")
        .is_some_and(|base| !base.is_empty())
    {
        return format!("{stem} 2{ext}");
    }
    if let Some((base, digits)) = stem.rsplit_once(" copy ") {
        if !base.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
            match digits.parse::<u32>() {
                Ok(0) => return format!("{base} copy{ext}"),
                Ok(n) if n < 1 << 30 => return format!("{base} copy {}{ext}", n + 1),
                _ => {}
            }
        }
    }
    format!("{stem} copy{ext}")
}

fn occupied(path: &Path) -> Result<bool, String> {
    // A dangling link also occupies the destination name.
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(message(e)),
    }
}

// Use the same checks when opening the menu and when executing the operation.
fn plan_transfer(
    root: &Path,
    path: &Path,
    request: &Transfer,
) -> Result<Vec<(PathBuf, PathBuf)>, String> {
    let mut items = Vec::new();
    let mut reserved = HashSet::new();
    let directory = path.metadata().map_err(message)?.is_dir();
    for input in &request.paths {
        if !input.is_absolute() {
            return Err("fileInvalidTarget".into());
        }
        let meta = fs::symlink_metadata(input).map_err(message)?;
        if meta.is_symlink() {
            return Err("fileInvalidTarget".into());
        }
        let source = input.canonicalize().map_err(message)?;
        // Pasting onto the copied folder duplicates it beside the original.
        let folder = if directory && path != source {
            path
        } else {
            path.parent().ok_or("fileInvalidTarget")?
        };
        if !folder.starts_with(root) {
            return Err("fileInvalidTarget".into());
        }
        if folder.starts_with(&source) {
            return Err("filePasteRecursive".into());
        }
        let mut target = folder.join(source.file_name().ok_or("fileInvalidTarget")?);
        if request.cut && target == source {
            continue;
        }
        while occupied(&target)? || !reserved.insert(target.to_string_lossy().to_lowercase()) {
            if request.cut {
                return Err("fileNameConflict".into());
            }
            let name = target
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or("fileInvalidTarget")?;
            target = folder.join(next_copy_name(name, meta.is_dir()));
        }
        items.push((source, target));
    }
    Ok(items)
}

fn transfer(
    owner: HWND,
    root: &Path,
    path: &Path,
    request: &Transfer,
) -> Result<ShellResult, String> {
    let items = plan_transfer(root, path, request)?;
    if items.is_empty() {
        return Ok(ShellResult::default());
    }
    // An owned Shell progress window briefly deactivates the WebView even
    // when the copy finishes before the dialog becomes visible.
    let quiet = items.len() == 1
        && items[0]
            .0
            .metadata()
            .is_ok_and(|meta| meta.is_file() && meta.len() <= super::MAX_DOCUMENT_BYTES as u64);
    let operation: IFileOperation =
        unsafe { CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER).map_err(message)? };
    unsafe {
        let mut flags = FOF_ALLOWUNDO;
        if quiet {
            flags |= FOF_SILENT;
        } else {
            operation.SetOwnerWindow(owner).map_err(message)?;
        }
        if !request.cut {
            flags |= FOF_RENAMEONCOLLISION;
        }
        #[cfg(test)]
        let flags = (flags & !FOF_ALLOWUNDO) | windows::Win32::UI::Shell::FOF_NO_UI;
        operation.SetOperationFlags(flags).map_err(message)?;
    }
    for (source, target) in &items {
        let item = shell_item(source)?;
        let destination = shell_item(target.parent().ok_or("fileInvalidTarget")?)?;
        unsafe {
            if request.cut {
                operation.MoveItem(&item, &destination, PCWSTR::null(), None)
            } else {
                let name = HSTRING::from(target.file_name().ok_or("fileInvalidTarget")?);
                operation.CopyItem(&item, &destination, &name, None)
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
    let mut result = ShellResult {
        error,
        ..ShellResult::default()
    };
    for (from, to) in items {
        if !to.exists() || (request.cut && !matches!(from.try_exists(), Ok(false))) {
            continue;
        }
        let pasted = folder_entry(&to, to.is_dir());
        if request.cut {
            result
                .moves
                .push((folder_entry(&from, pasted.is_directory), pasted.clone()));
        }
        result.pasted.push(pasted);
    }
    Ok(result)
}

pub(super) fn run(
    owner: usize,
    root: &Path,
    path: &Path,
    action: ShellAction,
) -> Result<ShellResult, String> {
    let owner = HWND(owner as _);
    match action {
        ShellAction::Cut | ShellAction::Copy => publish(owner, path, action == ShellAction::Cut)?,
        ShellAction::Reveal => {
            let _apartment = Apartment::enter()?;
            reveal(path)?;
        }
        ShellAction::Paste => {
            let request = read_clipboard()?;
            let _apartment = Apartment::enter()?;
            let result = transfer(owner, root, path, &request)?;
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
    fn copy_names_follow_explorer_simple_naming() {
        for (name, expected) in [
            ("README.md", "README copy.md"),
            ("README copy.md", "README copy 2.md"),
            ("README copy 9.md", "README copy 10.md"),
            ("README copy 0.md", "README copy.md"),
            ("a.tar.gz", "a.tar copy.gz"),
            (".env", ".env copy"),
            ("副本", "副本 copy"),
        ] {
            assert_eq!(next_copy_name(name, false), expected);
        }
        assert_eq!(next_copy_name("folder.ext", true), "folder.ext copy");
    }

    #[test]
    fn paste_on_self_creates_a_sibling_within_the_open_root() {
        let _apartment = Apartment::enter().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let folder = root.join("dir.ext");
        let nested = folder.join("nested");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("test.py"), "pass").unwrap();
        let mut request = Transfer {
            paths: vec![folder.clone()],
            cut: false,
            sequence: None,
        };
        assert_eq!(
            plan_transfer(&root, &nested, &request).unwrap_err(),
            "filePasteRecursive"
        );
        let copied = transfer(HWND::default(), &root, &folder, &request).unwrap();
        assert_eq!(copied.error, None);
        assert!(copied.pasted[0].is_directory);
        assert_eq!(copied.pasted[0].name, "dir.ext copy");
        assert_eq!(
            fs::read(root.join("dir.ext copy/nested/test.py")).unwrap(),
            b"pass"
        );
        request.cut = true;
        assert!(plan_transfer(&root, &folder, &request).unwrap().is_empty());
        request.cut = false;
        request.paths = vec![root.clone()];
        assert_eq!(
            plan_transfer(&root, &root, &request).unwrap_err(),
            "fileInvalidTarget"
        );
    }

    #[test]
    fn file_target_resolves_to_parent_and_reserves_batch_names() {
        let _apartment = Apartment::enter().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let file = root.join("file.txt");
        let other = root.join("src/file.txt");
        fs::create_dir(root.join("src")).unwrap();
        fs::write(&file, "one").unwrap();
        fs::write(&other, "two").unwrap();
        fs::write(root.join("file copy.txt"), "prior").unwrap();
        let request = Transfer {
            paths: vec![file.clone(), other],
            cut: false,
            sequence: None,
        };
        let copied = transfer(HWND::default(), &root, &file, &request).unwrap();
        assert_eq!(copied.error, None);
        assert!(copied.moves.is_empty());
        assert_eq!(copied.pasted.len(), 2);
        assert_eq!(copied.pasted[0].name, "file copy 2.txt");
        assert_eq!(copied.pasted[1].name, "file copy 3.txt");
        assert_eq!(fs::read(&copied.pasted[0].path).unwrap(), b"one");
        assert_eq!(fs::read(&copied.pasted[1].path).unwrap(), b"two");
        assert_eq!(fs::read(root.join("file copy.txt")).unwrap(), b"prior");
        assert_eq!(fs::read(&file).unwrap(), b"one");
    }

    #[test]
    fn repeated_pastes_follow_each_newly_selected_copy() {
        let _apartment = Apartment::enter().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let mut selected = root.join("sample.txt");
        fs::write(&selected, "original").unwrap();
        let request = Transfer {
            paths: vec![selected.clone()],
            cut: false,
            sequence: None,
        };
        for n in 1..=6 {
            let result = transfer(HWND::default(), &root, &selected, &request).unwrap();
            assert_eq!(result.error, None);
            assert_eq!(result.pasted.len(), 1);
            selected = PathBuf::from(&result.pasted[0].path);
            let suffix = if n == 1 {
                String::new()
            } else {
                format!(" {n}")
            };
            assert_eq!(selected, root.join(format!("sample copy{suffix}.txt")));
            assert_eq!(fs::read(&selected).unwrap(), b"original");
            assert_eq!(fs::read_dir(&root).unwrap().count(), n + 1);
        }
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
        let run = |folder: &Path, req: &Transfer| transfer(HWND::default(), &root, folder, req);
        let copied = run(&dest, &request).unwrap();
        assert_eq!(copied.error, None);
        assert!(dir.exists() && file.exists());
        assert_eq!(fs::read(dest.join("子目录/test.py")).unwrap(), b"pass");
        assert_eq!(fs::read(dest.join("abc.txt")).unwrap(), b"123");
        assert_eq!(plan_transfer(&root, &root, &request).unwrap().len(), 2);
        request.cut = true;
        assert!(plan_transfer(&root, &root, &request).unwrap().is_empty());
        assert_eq!(
            run(&dest, &request).err().as_deref(),
            Some("fileNameConflict")
        );
        let next = root.join("next");
        fs::create_dir(&next).unwrap();
        let moved = run(&next, &request).unwrap();
        assert_eq!(moved.error, None);
        assert_eq!(moved.moves.len(), 2);
        assert_eq!(moved.pasted.len(), 2);
        assert_eq!(moved.pasted[1].path, moved.moves[1].1.path);
        assert!(!dir.exists() && !file.exists());
        assert_eq!(fs::read(next.join("子目录/test.py")).unwrap(), b"pass");
        assert_eq!(fs::read(next.join("abc.txt")).unwrap(), b"123");
    }
}
