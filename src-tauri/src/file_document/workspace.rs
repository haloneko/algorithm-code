use super::{
    document, folder_entry, read_editable_text, set_root, write_atomic, FileDocument, FolderEntry,
    FolderState,
};
use crate::storage::Storage;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Component, Path, PathBuf},
};
use tauri::{AppHandle, Manager};

const SESSION: &str = "session.json";
const DRAFT_EDITORS: &str = "backups/editors.json";

#[derive(Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Session {
    folder: Option<String>,
    sidebar_width: Option<u32>,
}

#[derive(Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Workspace {
    folder: Option<String>,
    documents: Vec<Document>,
    ui: Value,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Document {
    id: String,
    path: Option<String>,
    version: Option<String>,
    language: String,
    template_language: Option<String>,
    detached_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    backup: Option<String>,
    #[serde(default, skip_serializing)]
    reuse_backup: bool,
    #[serde(skip)]
    project_backup: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    file: Option<FileDocument>,
}

#[derive(Deserialize, Serialize)]
struct Project {
    version: u32,
    documents: Vec<ProjectFile>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    drafts: Vec<Document>,
    ui: Value,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectFile {
    id: String,
    path: String,
    language: String,
    template_language: Option<String>,
}

fn project_path(root: &Path) -> io::Result<PathBuf> {
    let directory = root.join(".algorithm-code");
    let path = directory.join("workspace.json");
    for item in [&directory, &path] {
        match fs::symlink_metadata(item) {
            Ok(meta) if meta.is_symlink() => {
                return Err(io::Error::other("Unexpected symbolic link"))
            }
            Ok(_) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(e),
        }
    }
    Ok(path)
}

fn project_backups(root: &Path) -> io::Result<Storage> {
    let directory = root.join(".algorithm-code");
    for path in [directory.join("backups"), directory.join(DRAFT_EDITORS)] {
        if fs::symlink_metadata(path).is_ok_and(|info| info.is_symlink()) {
            return Err(io::Error::other("Unexpected backup link"));
        }
    }
    Ok(Storage::new(directory))
}

fn prepare_backup_folder(root: &Path) -> io::Result<()> {
    if !root.is_dir() {
        return Err(io::Error::other("Workspace directory is unavailable"));
    }
    let directory = root.join(".algorithm-code");
    if !directory.is_dir() {
        fs::create_dir(&directory)?;
    }
    let backups = directory.join("backups");
    if !backups.is_dir() {
        fs::create_dir(&backups)?;
    }
    // Keep drafts out of Git without changing the project's own ignore rules.
    let ignore = backups.join(".gitignore");
    if !ignore.try_exists()? {
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(ignore)
            .and_then(|mut file| std::io::Write::write_all(&mut file, b"*\n"))?;
    }
    Ok(())
}

fn read_project(path: &Path) -> io::Result<Option<Project>> {
    let contents = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let project: Project = serde_json::from_slice(&contents)?;
    if project.version != 1 || !project.ui.is_object() {
        return Err(io::Error::other("Unsupported workspace format"));
    }
    Ok(Some(project))
}

fn relative_file(root: &Path, path: &str) -> Option<String> {
    let file = Path::new(path);
    let canonical;
    let path = if let Ok(relative) = file.strip_prefix(root) {
        relative
    } else {
        canonical = file.canonicalize().ok()?;
        canonical.strip_prefix(root).ok()?
    };
    if !path
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
    {
        return None;
    }
    Some(path.to_str()?.replace('\\', "/"))
}

fn is_project_editor(key: &str) -> bool {
    !key.starts_with("draft:")
        && Path::new(key)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
}

fn split_editors(ui: &mut Value, dirty: &HashSet<String>, previous: Option<&Project>) -> Value {
    let mut private = serde_json::Map::new();
    let Some(editors) = ui.get_mut("editors").and_then(Value::as_object_mut) else {
        return Value::Object(private);
    };
    editors.retain(|key, editor| {
        if !is_project_editor(key) {
            private.insert(key.clone(), std::mem::take(editor));
            return false;
        }
        // Breakpoint anchors include source lines. Keep unsaved lines with the draft.
        if dirty.contains(key) {
            if let Some(anchor) = editor.get_mut("breakpoints") {
                private.insert(
                    key.clone(),
                    serde_json::json!({ "breakpoints": std::mem::take(anchor) }),
                );
                *anchor = previous
                    .and_then(|p| p.ui["editors"][key].get("breakpoints"))
                    .cloned()
                    .unwrap_or_default();
            }
        }
        true
    });
    Value::Object(private)
}

fn draft_editor_key(draft: &Document) -> String {
    draft
        .path
        .clone()
        .unwrap_or_else(|| format!("draft:{}", draft.id))
}

fn save_draft_editors(root: &Path, drafts: &[Document], private: &mut Value) -> io::Result<()> {
    let mut editors = serde_json::Map::new();
    let Some(private) = private.as_object_mut() else {
        return Ok(());
    };
    for draft in drafts {
        let Some(editor) = private.remove(&draft_editor_key(draft)) else {
            continue;
        };
        editors.insert(
            draft.id.clone(),
            serde_json::json!({
                "backup": draft.backup, "editor": editor,
            }),
        );
    }
    let local = project_backups(root)?;
    let previous = local.read::<Value>(DRAFT_EDITORS)?;
    if editors.is_empty() {
        if previous.is_some() {
            local.remove(DRAFT_EDITORS)?;
        }
    } else {
        let editors = Value::Object(editors);
        if previous.as_ref() != Some(&editors) {
            local.write(DRAFT_EDITORS, &editors)?;
        }
    }
    Ok(())
}

fn save_project(
    root: &Path,
    workspace: &mut Workspace,
    previous: Option<&Project>,
) -> io::Result<()> {
    if !root.is_dir() {
        return Err(io::Error::other("Workspace directory is unavailable"));
    }
    let path = project_path(root)?;
    if !workspace.ui.is_object() {
        return Err(io::Error::other("Invalid workspace UI"));
    }
    workspace
        .ui
        .as_object_mut()
        .unwrap()
        .remove("projectFallback");
    let mut project = Project {
        version: 1,
        documents: Vec::new(),
        drafts: Vec::new(),
        ui: workspace.ui.clone(),
    };
    let mut project_ids = HashSet::new();
    let mut dirty = HashSet::new();
    for doc in &workspace.documents {
        let relative = doc
            .path
            .as_deref()
            .and_then(|file| relative_file(root, file));
        if doc.project_backup {
            let mut draft = doc.clone();
            draft.path = relative.clone();
            project.drafts.push(draft);
        }
        let Some(relative) = relative else {
            continue;
        };
        project_ids.insert(doc.id.clone());
        if doc.backup.is_some() {
            dirty.insert(relative.clone());
        }
        project.documents.push(ProjectFile {
            id: doc.id.clone(),
            path: relative,
            language: doc.language.clone(),
            template_language: doc.template_language.clone(),
        });
    }
    let mut private = split_editors(&mut project.ui, &dirty, previous);
    save_draft_editors(root, &project.drafts, &mut private)?;
    let content = serde_json::to_string_pretty(&project)?;
    if fs::read_to_string(&path).ok().as_deref() != Some(content.as_str()) {
        let directory = root.join(".algorithm-code");
        if !directory.is_dir() {
            fs::create_dir(directory)?;
        }
        write_atomic(&path, &content)?;
    }
    workspace.documents.retain(|doc| {
        !doc.project_backup && (doc.backup.is_some() || !project_ids.contains(&doc.id))
    });
    workspace.ui = serde_json::json!({ "editors": private });
    Ok(())
}

fn merge_project(root: &Path, project: Project, workspace: &mut Workspace) {
    let mut ui = project.ui;
    if let Some(editors) = workspace
        .ui
        .get_mut("editors")
        .and_then(Value::as_object_mut)
    {
        if !ui["editors"].is_object() {
            ui["editors"] = serde_json::json!({});
        }
        for (key, editor) in std::mem::take(editors) {
            if is_project_editor(&key) && ui["editors"][&key].is_object() {
                ui["editors"][&key]["breakpoints"] = editor["breakpoints"].clone();
            } else {
                ui["editors"][key] = editor;
            }
        }
    }
    workspace.ui = ui;
    let draft_editors = project_backups(root)
        .and_then(|storage| storage.read::<Value>(DRAFT_EDITORS))
        .ok()
        .flatten()
        .unwrap_or_default();
    for mut draft in project.drafts {
        if draft.backup.is_none() || draft.text.is_some() || draft.file.is_some() {
            continue;
        }
        let key = draft_editor_key(&draft);
        if let Some(relative) = draft.path.as_deref() {
            let path = Path::new(relative);
            if !path
                .components()
                .all(|part| matches!(part, Component::Normal(_)))
            {
                continue;
            }
            let full = root.join(path);
            draft.path = match full.canonicalize() {
                Ok(file) if file.starts_with(root) && file.is_file() => {
                    Some(file.to_string_lossy().into_owned())
                }
                _ => {
                    draft.detached_name = path
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned());
                    None
                }
            };
        }
        if workspace.documents.iter().any(|doc| doc.id == draft.id) {
            continue;
        }
        let saved = &draft_editors[&draft.id];
        if saved["backup"].as_str() == draft.backup.as_deref() && saved["editor"].is_object() {
            let key = if draft.path.is_some() {
                key
            } else {
                format!("draft:{}", draft.id)
            };
            let editors = &mut workspace.ui["editors"];
            if !editors.is_object() {
                *editors = serde_json::json!({});
            }
            if !editors[&key].is_object() {
                editors[&key] = serde_json::json!({});
            }
            if let Some(fields) = saved["editor"].as_object() {
                editors[&key]
                    .as_object_mut()
                    .unwrap()
                    .extend(fields.clone());
            }
        }
        draft.project_backup = true;
        workspace.documents.push(draft);
    }
    let mut paths: HashSet<_> = workspace
        .documents
        .iter()
        .filter_map(|doc| doc.path.clone())
        .collect();
    let mut ids: HashSet<_> = workspace
        .documents
        .iter()
        .map(|doc| doc.id.clone())
        .collect();
    let mut next_id = ids
        .iter()
        .chain(project.documents.iter().map(|f| &f.id))
        .filter_map(|id| id.strip_prefix("doc-")?.parse::<u32>().ok())
        .max()
        .unwrap_or_default();
    for mut file in project.documents {
        let relative = Path::new(&file.path);
        if !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
        {
            continue;
        }
        let Ok(path) = root.join(relative).canonicalize() else {
            continue;
        };
        if !path.starts_with(root) || !path.is_file() {
            continue;
        }
        let path = path.to_string_lossy().into_owned();
        if !paths.insert(path.clone()) {
            continue;
        }
        if !ids.insert(file.id.clone()) {
            // A different machine may have reused a private draft's document ID.
            let Some(next) = next_id.checked_add(1) else {
                continue;
            };
            next_id = next;
            file.id = format!("doc-{next_id}");
        }
        workspace.documents.push(Document {
            id: file.id,
            path: Some(path),
            language: file.language,
            template_language: file.template_language,
            version: None,
            detached_name: None,
            backup: None,
            reuse_backup: false,
            project_backup: false,
            text: None,
            file: None,
        });
    }
    workspace.documents.sort_by_key(|doc| {
        doc.id
            .strip_prefix("doc-")
            .and_then(|n| n.parse::<u32>().ok())
            .unwrap_or(u32::MAX)
    });
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Restored {
    folder: Option<FolderEntry>,
    sidebar_width: Option<u32>,
    workspace: Workspace,
}

fn workspace_id(folder: Option<&str>) -> String {
    match folder {
        None => "standalone".into(),
        Some(path) => {
            let path = if cfg!(windows) {
                path.to_lowercase()
            } else {
                path.to_owned()
            };
            format!("{:x}", Sha256::digest(path.as_bytes()))
        }
    }
}

fn backup_path(workspace: &str, id: &str, digest: &str) -> io::Result<String> {
    if !id
        .strip_prefix("doc-")
        .is_some_and(|n| n.parse::<u32>().is_ok())
        || digest.len() != 64
        || !digest.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err(io::Error::other("Invalid draft identifier"));
    }
    // Keep paths short even when the application data directory has a long prefix.
    let name = Sha256::digest(format!("{workspace}-{id}-{digest}").as_bytes());
    Ok(format!("backups/{name:x}.json"))
}

fn project_backup_path(root: &Path, id: &str, hash: &str) -> io::Result<String> {
    let file = backup_path("project", id, hash)?;
    if fs::symlink_metadata(root.join(".algorithm-code").join(&file))
        .is_ok_and(|info| info.is_symlink())
    {
        return Err(io::Error::other("Unexpected draft link"));
    }
    Ok(file)
}

fn backup_text(storage: &Storage, file: &str, hash: &str) -> io::Result<String> {
    let text = storage
        .read::<String>(file)?
        .ok_or_else(|| io::Error::other("Missing draft backup"))?;
    if format!("{:x}", Sha256::digest(text.as_bytes())) != hash {
        return Err(io::Error::other("Invalid draft backup"));
    }
    Ok(text)
}

fn save(storage: &Storage, mut workspace: Workspace) -> io::Result<()> {
    let key = workspace_id(workspace.folder.as_deref());
    let path = format!("workspaces/{key}.json");
    let old = storage.read::<Workspace>(&path)?.unwrap_or_default();
    let root = workspace.folder.as_deref().map(PathBuf::from);
    let project = root
        .as_deref()
        .map(|root| project_path(root).and_then(|path| read_project(&path)))
        .unwrap_or(Ok(None));
    let previous_project = project.as_ref().ok().and_then(Option::as_ref);
    let local = root
        .as_deref()
        .filter(|_| project.is_ok())
        .and_then(|root| project_backups(root).ok());
    let mut retained = HashSet::new();
    let mut retained_local = HashSet::new();
    let local_hashes: HashMap<_, _> = previous_project
        .into_iter()
        .flat_map(|p| &p.drafts)
        .filter_map(|doc| Some((&doc.id, doc.backup.as_ref()?)))
        .collect();
    let previous: HashMap<_, _> = old
        .documents
        .iter()
        .filter_map(|d| Some((&d.id, d.backup.as_ref()?)))
        .collect();
    for doc in &mut workspace.documents {
        doc.file = None;
        doc.backup = None;
        let text = doc.text.take();
        let hash = if let Some(text) = &text {
            format!("{:x}", Sha256::digest(text.as_bytes()))
        } else if std::mem::take(&mut doc.reuse_backup) {
            previous
                .get(&doc.id)
                .or_else(|| local_hashes.get(&doc.id))
                .copied()
                .ok_or_else(|| io::Error::other("Missing previous draft backup"))?
                .clone()
        } else {
            continue;
        };
        let app_path = backup_path(&key, &doc.id, &hash)?;
        let local_path = root
            .as_deref()
            .filter(|root| {
                doc.path
                    .as_deref()
                    .is_none_or(|path| relative_file(root, path).is_some())
            })
            .and_then(|root| project_backup_path(root, &doc.id, &hash).ok());
        if let (Some(root), Some(local), Some(file)) = (root.as_deref(), &local, &local_path) {
            let stored = local_hashes.get(&doc.id).copied() == Some(&hash)
                || prepare_backup_folder(root)
                    .and_then(|_| match &text {
                        Some(text) => local.write(file, text),
                        None => local.write(file, &backup_text(storage, &app_path, &hash)?),
                    })
                    .is_ok();
            if stored {
                doc.project_backup = true;
                retained_local.insert(file.clone());
            }
        }
        if !doc.project_backup {
            if previous.get(&doc.id).copied() != Some(&hash) {
                let text = text.ok_or_else(|| io::Error::other("Missing draft content"))?;
                storage.write(&app_path, &text)?;
            }
            retained.insert(app_path);
        }
        doc.backup = Some(hash);
    }
    let sidebar_width = workspace.ui["sidebarWidth"]
        .as_u64()
        .and_then(|n| n.try_into().ok());
    if let Some(root) = &root {
        let saved = match &project {
            Ok(previous) => save_project(root, &mut workspace, previous.as_ref()),
            Err(error) => Err(io::Error::other(error.to_string())),
        };
        if let Err(error) = saved {
            for doc in workspace
                .documents
                .iter_mut()
                .filter(|doc| doc.project_backup)
            {
                let hash = doc.backup.as_ref().unwrap();
                let file = project_backup_path(root, &doc.id, hash)?;
                let text = backup_text(local.as_ref().unwrap(), &file, hash)?;
                let path = backup_path(&key, &doc.id, hash)?;
                storage.write(&path, &text)?;
                retained.insert(path);
                doc.project_backup = false;
            }
            if workspace.ui.is_object() {
                workspace.ui["projectFallback"] = Value::Bool(true);
            }
            log::warn!(
                "Using local application storage for workspace ({:?})",
                error.kind()
            );
        }
    }
    // The previous manifest remains usable until all new drafts are durable.
    if old != workspace {
        storage.write(&path, &workspace)?;
    }
    let session = Session {
        folder: workspace.folder,
        sidebar_width,
    };
    if storage.read::<Session>(SESSION)?.as_ref() != Some(&session) {
        storage.write(SESSION, &session)?;
    }
    if let (Some(root), Some(local)) = (&root, &local) {
        for (id, hash) in local_hashes {
            let file = project_backup_path(root, id, hash)?;
            if !retained_local.contains(&file) {
                local.remove(&file)?;
            }
        }
    }
    for doc in old.documents {
        if let Some(hash) = doc.backup {
            let backup = backup_path(&key, &doc.id, &hash)?;
            if !retained.contains(&backup) {
                storage.remove(&backup)?;
            }
        }
    }
    Ok(())
}

fn load(
    storage: &Storage,
    folder: Option<String>,
    last: bool,
    restore: bool,
) -> io::Result<Restored> {
    let session = storage.read::<Session>(SESSION)?.unwrap_or_default();
    let requested = if last { session.folder } else { folder };
    let root = requested
        .as_ref()
        .and_then(|p| PathBuf::from(p).canonicalize().ok())
        .filter(|p| p.is_dir());
    let key = workspace_id(requested.as_deref());
    let mut workspace = storage
        .read::<Workspace>(&format!("workspaces/{key}.json"))?
        .unwrap_or_default();
    let missing = requested.is_some() && root.is_none();
    if let Some(root) = root
        .as_deref()
        .filter(|_| workspace.ui["projectFallback"] != true)
    {
        if let Ok(Some(project)) = project_path(root).and_then(|path| read_project(&path)) {
            merge_project(root, project, &mut workspace);
        }
    }
    if last
        && requested.is_some()
        && (missing || !restore)
        && workspace.documents.iter().all(|doc| doc.backup.is_none())
    {
        return load(storage, None, false, restore);
    }
    if !restore || missing {
        workspace.documents.retain(|doc| doc.backup.is_some());
        // Opting out of reopening tabs must not clear saved breakpoints and watches.
        workspace.ui = if !missing && workspace.ui["editors"].is_object() {
            serde_json::json!({ "editors": workspace.ui["editors"].take() })
        } else {
            Value::Null
        };
    }
    for doc in &mut workspace.documents {
        if let Some(hash) = doc.backup.take() {
            let text = if doc.project_backup {
                let root = root
                    .as_deref()
                    .ok_or_else(|| io::Error::other("Missing project"))?;
                backup_text(
                    &project_backups(root)?,
                    &project_backup_path(root, &doc.id, &hash)?,
                    &hash,
                )?
            } else {
                backup_text(storage, &backup_path(&key, &doc.id, &hash)?, &hash)?
            };
            doc.text = Some(text);
        }
        if let Some(path) = doc.path.as_ref().map(PathBuf::from) {
            doc.file = read_editable_text(&path)
                .ok()
                .flatten()
                .map(|text| document(&path, text));
        }
    }
    if missing {
        // A missing project must never replace the unrelated standalone manifest.
        let mut standalone = load(storage, None, false, restore)?;
        let mut next_id = standalone
            .workspace
            .documents
            .iter()
            .filter_map(|doc| doc.id.strip_prefix("doc-")?.parse::<u32>().ok())
            .max()
            .unwrap_or(0);
        for mut draft in workspace.documents {
            next_id = next_id
                .checked_add(1)
                .ok_or_else(|| io::Error::other("Invalid document ID"))?;
            draft.id = format!("doc-{next_id}");
            draft.file = None;
            standalone.workspace.documents.push(draft);
        }
        return Ok(standalone);
    }
    Ok(Restored {
        folder: root.as_deref().map(|p| folder_entry(p, true)),
        sidebar_width: session.sidebar_width,
        workspace,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn unchanged_draft_and_session_are_not_rewritten() -> io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let storage = Storage::new(tmp.path().to_path_buf());
        let snapshot = |draft: Value| {
            serde_json::from_value(json!({
                "ui": {}, "documents": [draft]
            }))
            .unwrap()
        };
        save(
            &storage,
            snapshot(json!({"id":"doc-1","language":"cpp","text":"unsaved"})),
        )?;
        let path = tmp.path().join("workspaces/standalone.json");
        let session = tmp.path().join(SESSION);
        let time =
            std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000);
        for file in [&path, &session] {
            fs::OpenOptions::new()
                .write(true)
                .open(file)?
                .set_modified(time)?;
        }
        save(
            &storage,
            snapshot(json!({"id":"doc-1","language":"cpp","reuseBackup":true})),
        )?;
        assert_eq!(fs::metadata(path)?.modified()?, time);
        assert_eq!(fs::metadata(session)?.modified()?, time);
        let restored = load(&storage, None, true, true)?;
        assert_eq!(
            restored.workspace.documents[0].text.as_deref(),
            Some("unsaved")
        );
        Ok(())
    }

    #[test]
    fn project_state_is_portable_and_never_contains_draft_text_or_external_paths() -> io::Result<()>
    {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("project");
        let moved = tmp.path().join("moved");
        fs::create_dir(&root)?;
        fs::write(root.join("main.py"), "print(1)")?;
        let storage = Storage::new(tmp.path().join("app"));
        save(
            &storage,
            serde_json::from_value(json!({
                "folder": root, "ui": {"sidebarWidth": 312, "editors": {
                    "main.py": {"breakpoints": [{"line":1,"text":"private anchor"}]},
                    "draft:doc-2": {"cursor":2,"breakpoints":[{"line":1,"text":"private draft"}],"watches":["n"]}
                }},
                "documents": [
                    {"id":"doc-1","path":root.join("main.py"),"language":"python","text":"private edits"},
                    {"id":"doc-2","language":"cpp","text":"private draft"},
                    {"id":"doc-3","language":"cpp","path":tmp.path().join("external.cpp")}
                ]
            }))?,
        )?;
        let project = fs::read_to_string(root.join(".algorithm-code/workspace.json"))?;
        assert!(project.contains("main.py") && project.contains("breakpoints"));
        assert!(
            !project.contains("private")
                && !project.contains("external.cpp")
                && !project.contains("draft:")
        );
        let original = load(&storage, None, true, true)?;
        let private = storage
            .read::<Workspace>(&format!(
                "workspaces/{}.json",
                workspace_id(Some(&root.to_string_lossy()))
            ))?
            .unwrap();
        assert!(private.ui["editors"]["main.py"].is_null());
        assert!(private.ui["editors"]["draft:doc-2"].is_null());
        assert!(root.join(".algorithm-code/backups/editors.json").is_file());
        assert_eq!(
            original.workspace.ui["editors"]["main.py"]["breakpoints"][0]["text"],
            "private anchor"
        );
        assert_eq!(
            original.workspace.documents[0].text.as_deref(),
            Some("private edits")
        );
        fs::rename(&root, &moved)?;
        let reopened = load(
            &storage,
            Some(moved.to_string_lossy().into_owned()),
            false,
            true,
        )?;
        assert_eq!(reopened.workspace.documents.len(), 2);
        assert_eq!(
            reopened.workspace.documents[0].text.as_deref(),
            Some("private edits")
        );
        assert_eq!(
            reopened.workspace.documents[1].text.as_deref(),
            Some("private draft")
        );
        assert_eq!(
            fs::read_to_string(moved.join(".algorithm-code/backups/.gitignore"))?,
            "*\n"
        );
        assert_eq!(
            reopened.workspace.documents[0]
                .file
                .as_ref()
                .unwrap()
                .content,
            "print(1)"
        );
        assert_eq!(reopened.workspace.ui["sidebarWidth"], 312);
        assert_eq!(
            reopened.workspace.ui["editors"]["main.py"]["breakpoints"][0]["text"],
            "private anchor"
        );
        assert_eq!(
            reopened.workspace.ui["editors"]["draft:doc-2"]["breakpoints"][0]["text"],
            "private draft"
        );
        assert_eq!(
            reopened.workspace.ui["editors"]["draft:doc-2"]["watches"][0],
            "n"
        );
        Ok(())
    }

    #[test]
    fn project_manifest_cannot_open_paths_outside_the_root() -> io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("project");
        fs::create_dir_all(root.join(".algorithm-code"))?;
        fs::write(tmp.path().join("secret.py"), "external")?;
        let project = json!({
            "version":1,"ui":{},"documents":[{"id":"doc-1","path":"../secret.py","language":"python"}]
        });
        fs::write(
            root.join(".algorithm-code/workspace.json"),
            project.to_string(),
        )?;
        let storage = Storage::new(tmp.path().join("data"));
        let result = load(
            &storage,
            Some(root.to_string_lossy().into_owned()),
            false,
            true,
        )?;
        assert!(result.workspace.documents.is_empty());
        Ok(())
    }

    #[test]
    fn legacy_draft_migrates_to_project_and_is_removed_after_saving() -> io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("project");
        let app = tmp.path().join("app");
        let storage = Storage::new(app.clone());
        fs::create_dir(&root)?;
        let path = root.join("main.py");
        fs::write(&path, "saved")?;
        let folder = root.to_string_lossy().into_owned();
        let key = workspace_id(Some(&folder));
        let hash = format!("{:x}", Sha256::digest(b"draft"));
        let legacy = backup_path(&key, "doc-1", &hash)?;
        storage.write(&legacy, &"draft")?;
        let snapshot = |draft: Value| {
            serde_json::from_value(json!({
                "folder": folder, "ui": {}, "documents": [draft]
            }))
            .unwrap()
        };
        let old = snapshot(json!({"id":"doc-1","path":path,"language":"python","backup":hash}));
        storage.write(&format!("workspaces/{key}.json"), &old)?;
        save(
            &storage,
            snapshot(json!({"id":"doc-1","path":path,"language":"python","reuseBackup":true})),
        )?;
        assert!(!app.join(&legacy).exists());
        let local = root
            .join(".algorithm-code")
            .join(project_backup_path(&root, "doc-1", &hash)?);
        assert!(local.is_file());
        let restored = load(&storage, None, true, true)?;
        assert_eq!(
            restored.workspace.documents[0].text.as_deref(),
            Some("draft")
        );
        save(
            &storage,
            snapshot(json!({"id":"doc-1","path":path,"language":"python","reuseBackup":true})),
        )?;
        assert!(local.is_file());
        save(
            &storage,
            snapshot(json!({"id":"doc-1","path":path,"language":"python"})),
        )?;
        assert!(!local.exists());
        assert!(load(&storage, None, true, true)?.workspace.documents[0]
            .text
            .is_none());
        Ok(())
    }

    #[test]
    fn blocked_backup_directory_falls_back_to_application_data() -> io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("project");
        let app = tmp.path().join("app");
        let storage = Storage::new(app.clone());
        fs::create_dir_all(root.join(".algorithm-code"))?;
        fs::write(root.join(".algorithm-code/backups"), "existing file")?;
        save(
            &storage,
            serde_json::from_value(json!({
                "folder": root, "ui": {}, "documents": [{"id":"doc-1","language":"cpp","text":"draft"}]
            }))?,
        )?;
        assert_eq!(
            fs::read_to_string(root.join(".algorithm-code/backups"))?,
            "existing file"
        );
        assert_eq!(fs::read_dir(app.join("backups"))?.count(), 1);
        assert_eq!(
            load(&storage, None, true, true)?.workspace.documents[0]
                .text
                .as_deref(),
            Some("draft")
        );
        Ok(())
    }

    #[test]
    fn disabling_tab_restore_keeps_debug_state_and_leaves_unknown_project_versions_alone(
    ) -> io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let storage = Storage::new(tmp.path().join("app"));
        let root = tmp.path().join("project");
        fs::create_dir(&root)?;
        let snapshot = || {
            serde_json::from_value(json!({
                "folder": root, "ui": {"editors":{"main.py":{"watches":["n"]}}, "sidebarWidth":300},
                "documents": [{"id":"doc-1","language":"python","text":"draft"}]
            }))
            .unwrap()
        };
        save(&storage, snapshot())?;
        let loaded = load(&storage, None, true, false)?;
        assert_eq!(loaded.workspace.ui["editors"]["main.py"]["watches"][0], "n");
        assert!(loaded.workspace.ui["sidebarWidth"].is_null());
        let path = root.join(".algorithm-code/workspace.json");
        let newer = r#"{"version":2,"ui":{},"documents":[]}"#;
        fs::write(&path, newer)?;
        save(&storage, snapshot())?;
        assert_eq!(fs::read_to_string(&path)?, newer);
        assert_eq!(
            load(&storage, None, true, true)?.workspace.ui["sidebarWidth"],
            300
        );
        Ok(())
    }

    #[test]
    fn workspaces_restore_separately_and_only_back_up_modified_text() -> io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let storage = Storage::new(tmp.path().join("data"));
        let path = tmp.path().join("source.py");
        std::fs::write(&path, "original")?;
        let folder = tmp.path().to_string_lossy().into_owned();
        let workspace = serde_json::from_value(json!({
            "folder": folder, "ui": {"sidebarWidth": 340},
            "documents": [
                {"id":"doc-1","path":path,"language":"python"},
                {"id":"doc-2","language":"cpp","text":"unsaved"},
            ]
        }))?;
        save(&storage, workspace).expect("save workspace");
        std::fs::write(&path, "changed on disk")?;
        let restored = load(&storage, None, true, true).expect("load latest workspace");
        assert_eq!(
            restored.folder.unwrap().path,
            tmp.path().canonicalize()?.to_string_lossy()
        );
        let docs = restored.workspace.documents;
        assert_eq!(docs[0].file.as_ref().unwrap().content, "changed on disk");
        assert!(docs[0].text.is_none());
        assert_eq!(docs[1].text.as_deref(), Some("unsaved"));
        let standalone = load(&storage, None, false, true).expect("load standalone");
        assert!(standalone.workspace.documents.is_empty());
        assert_eq!(standalone.sidebar_width, Some(340));
        let drafts = load(&storage, None, true, false).expect("load drafts");
        assert_eq!(drafts.workspace.documents.len(), 1);
        assert!(drafts.workspace.ui["layout"].is_null());
        assert!(drafts.workspace.ui["sidebarWidth"].is_null());
        Ok(())
    }

    #[test]
    fn failed_backup_keeps_the_previous_manifest() -> io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let storage = Storage::new(tmp.path().to_path_buf());
        let draft = |id: &str, text: &str| {
            serde_json::from_value(json!({
                "ui": {}, "documents": [{"id":id,"language":"python","text":text}]
            }))
            .unwrap()
        };
        save(&storage, draft("doc-1", "first"))?;
        assert!(save(&storage, draft("../escape", "second")).is_err());
        let restored = load(&storage, None, true, true)?;
        assert_eq!(
            restored.workspace.documents[0].text.as_deref(),
            Some("first")
        );
        save(&storage, Workspace::default())?;
        assert_eq!(std::fs::read_dir(tmp.path().join("backups"))?.count(), 0);
        Ok(())
    }

    #[test]
    fn missing_folder_keeps_standalone_drafts_with_distinct_ids() -> io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let storage = Storage::new(tmp.path().to_path_buf());
        for folder in [None, Some(tmp.path().join("missing"))] {
            save(
                &storage,
                serde_json::from_value(json!({
                    "folder": folder, "ui": {}, "documents": [{"id":"doc-1","language":"cpp","text":"draft"}]
                }))?,
            )?;
        }
        let restored = load(&storage, None, true, true)?;
        assert!(restored.folder.is_none());
        assert_eq!(restored.workspace.documents.len(), 2);
        assert_eq!(restored.workspace.documents[1].id, "doc-2");
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn save_workspace(app: AppHandle, workspace: Workspace) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let storage = app.state::<Storage>();
        storage.with_write_lock(|| save(&storage, workspace))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn load_workspace(
    app: AppHandle,
    folder: Option<String>,
    last: bool,
    restore: bool,
) -> Result<Restored, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let storage = app.state::<Storage>();
        let result = storage
            .with_write_lock(|| load(&storage, folder, last, restore))
            .map_err(|e| e.to_string())?;
        let root = result
            .folder
            .as_ref()
            .map(|entry| PathBuf::from(&entry.path));
        set_root(&app.state::<FolderState>(), root.as_deref())?;
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}
