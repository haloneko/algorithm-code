use super::{EditorLanguage, MAX_SOURCE_BYTES};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Read},
    path::{Component, Path, PathBuf},
};
use tauri::{AppHandle, Manager};

const MANIFEST: &str = "templates.json";
mod distribution;
use distribution::initialize;

#[derive(Clone, Deserialize, Serialize, PartialEq)]
pub(crate) struct Definition {
    language: EditorLanguage,
    trigger: String,
    file: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    snippet: bool,
}

#[derive(Serialize)]
struct Template {
    #[serde(flatten)]
    definition: Definition,
    content: String,
}

#[derive(Default, Serialize)]
pub(crate) struct Report {
    templates: Vec<Template>,
    errors: Vec<String>,
}

fn relative_path(file: &str) -> Result<&Path, String> {
    let relative = Path::new(file);
    if file.contains([':', '\0'])
        || relative
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("expected a relative path inside templates/".into());
    }
    Ok(relative)
}

fn resolve(root: &Path, file: &str) -> Result<PathBuf, String> {
    let path = root
        .join(relative_path(file)?)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if !path.starts_with(root) || !path.is_file() {
        return Err("expected a file inside templates/".into());
    }
    Ok(path)
}

fn read_text(root: &Path, file: &str) -> Result<String, String> {
    let path = resolve(root, file)?;
    let mut text = String::new();
    fs::File::open(path)
        .and_then(|f| {
            f.take(MAX_SOURCE_BYTES as u64 + 1)
                .read_to_string(&mut text)
        })
        .map_err(|e| e.to_string())?;
    if text.len() > MAX_SOURCE_BYTES {
        return Err("file exceeds 256 KiB".into());
    }
    Ok(text
        .strip_prefix('\u{feff}')
        .map(str::to_owned)
        .unwrap_or(text))
}

fn valid_trigger(trigger: &str) -> bool {
    trigger.strip_prefix('!').is_some_and(|s| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-'))
    })
}

fn load(root: &Path, language: Option<EditorLanguage>) -> Result<Report, String> {
    let sync_error = initialize(root).err();
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let entries = entries(&root)?;
    let mut report = Report::default();
    report.errors.extend(sync_error);
    let mut bytes = 0;
    for (index, entry) in entries.into_iter().enumerate() {
        let definition = match serde_json::from_value::<Definition>(entry) {
            Ok(item) => item,
            Err(error) => {
                report
                    .errors
                    .push(format!("{MANIFEST} #{}: {error}", index + 1));
                continue;
            }
        };
        if language.is_some_and(|lang| lang != definition.language) {
            continue;
        }
        let trigger = &definition.trigger;
        if !valid_trigger(trigger) {
            report.errors.push(format!(
                "{MANIFEST} #{}: invalid trigger {trigger}",
                index + 1
            ));
            continue;
        }
        if report.templates.iter().any(|t| {
            t.definition.language == definition.language && t.definition.trigger == *trigger
        }) {
            report.errors.push(format!(
                "{MANIFEST} #{}: duplicate trigger {trigger}",
                index + 1
            ));
            continue;
        }
        match read_text(&root, &definition.file) {
            Ok(content) if !content.trim().is_empty() => {
                bytes += content.len();
                if bytes > 4 * 1024 * 1024 {
                    report.errors.push("templates exceed 4 MiB".into());
                    break;
                }
                report.templates.push(Template {
                    definition,
                    content,
                });
            }
            Ok(_) => report
                .errors
                .push(format!("{}: empty template", definition.file)),
            Err(error) => report.errors.push(format!("{}: {error}", definition.file)),
        }
    }
    Ok(report)
}

fn folder(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|path| path.join("templates"))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn load_code_templates(
    app: AppHandle,
    language: Option<EditorLanguage>,
) -> Result<Report, String> {
    let root = folder(&app)?;
    tauri::async_runtime::spawn_blocking(move || load(&root, language))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn open_template_folder(app: AppHandle) -> Result<(), String> {
    let root = folder(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        // Keep the folder accessible even if the manifest needs manual repair.
        let _ = initialize(&root);
        fs::create_dir_all(&root)?;
        let program = if cfg!(windows) {
            "explorer.exe"
        } else if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        std::process::Command::new(program)
            .arg(root)
            .spawn()?
            .wait()?;
        Ok::<_, io::Error>(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub(crate) struct Directory {
    root: PathBuf,
    definitions: Vec<Definition>,
    files: Vec<String>,
    errors: Vec<String>,
}

fn is_template_file(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|s| s.to_str()),
        Some("tmpl" | "py" | "cpp" | "cc" | "hpp" | "txt")
    )
}

fn directory(root: &Path) -> Result<Directory, String> {
    let sync_error = initialize(root).err();
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let mut files = Vec::new();
    let mut pending = vec![root.clone()];
    while let Some(dir) = pending.pop() {
        for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let kind = entry.file_type().map_err(|e| e.to_string())?;
            let path = entry.path();
            if kind.is_dir() {
                pending.push(path);
            } else if kind.is_file() && is_template_file(&path) {
                files.push(
                    path.strip_prefix(&root)
                        .unwrap()
                        .to_string_lossy()
                        .replace('\\', "/"),
                );
            }
        }
    }
    let mut definitions = Vec::new();
    let mut errors = Vec::new();
    match entries(&root) {
        Ok(items) => {
            errors.extend(sync_error);
            for (i, value) in items.into_iter().enumerate() {
                match serde_json::from_value::<Definition>(value) {
                    Ok(item) => match resolve(&root, &item.file) {
                        Ok(_) => definitions.push(item),
                        Err(e) => errors.push(format!("{}: {e}", item.file)),
                    },
                    Err(e) => errors.push(format!("{MANIFEST} #{}: {e}", i + 1)),
                }
            }
        }
        Err(e) => errors.push(e),
    }
    Ok(Directory {
        root,
        definitions,
        files,
        errors,
    })
}

fn entries(root: &Path) -> Result<Vec<serde_json::Value>, String> {
    serde_json::from_str(&read_text(root, MANIFEST)?).map_err(|e| format!("{MANIFEST}: {e}"))
}

fn source_path(root: &Path, file: &str) -> Result<PathBuf, String> {
    let relative = relative_path(file)?;
    if file.is_empty()
        || file.eq_ignore_ascii_case(MANIFEST)
        || file.eq_ignore_ascii_case(distribution::STATE)
    {
        return Err("Invalid template filename".into());
    }
    let mut parent = root.to_owned();
    for part in relative.parent().unwrap_or(Path::new("")).components() {
        parent.push(part);
        if !parent.exists() {
            fs::create_dir(&parent).map_err(|e| e.to_string())?;
        }
        parent = parent.canonicalize().map_err(|e| e.to_string())?;
        if !parent.starts_with(root) {
            return Err("Folder outside templates/".into());
        }
    }
    Ok(root.join(relative))
}

fn ensure_source(root: &Path, file: &str) -> Result<(), String> {
    match fs::File::create_new(source_path(root, file)?) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => read_text(root, file).map(|_| ()),
        Err(e) => Err(e.to_string()),
    }
}

fn update(
    root: &Path,
    previous: Option<Definition>,
    next: Option<Definition>,
) -> Result<(), String> {
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let mut values = entries(&root)?;
    let mut value = serde_json::json!({});
    let mut pos = values.len();
    if let Some(old) = previous {
        pos = values
            .iter()
            .position(|v| {
                serde_json::from_value::<Definition>(v.clone())
                    .as_ref()
                    .ok()
                    == Some(&old)
            })
            .ok_or("templates.json changed")?;
        value = values.remove(pos);
    }
    if let Some(item) = &next {
        if !valid_trigger(&item.trigger) {
            return Err("Invalid trigger".into());
        }
        if values.iter().any(|v| {
            serde_json::from_value::<Definition>(v.clone())
                .is_ok_and(|d| d.language == item.language && d.trigger == item.trigger)
        }) {
            return Err(format!("Duplicate trigger {}", item.trigger));
        }
        let fields = serde_json::to_value(item).map_err(|e| e.to_string())?;
        value
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        values.insert(pos, value);
    }
    let json = serde_json::to_string_pretty(&values).map_err(|e| e.to_string())? + "\n";
    if json.len() > MAX_SOURCE_BYTES {
        return Err("templates.json exceeds 256 KiB".into());
    }
    if let Some(item) = next {
        ensure_source(&root, &item.file)?;
    }
    crate::file_document::write_atomic(&root.join(MANIFEST), &json).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn template_directory(app: AppHandle) -> Result<Directory, String> {
    let root = folder(&app)?;
    tauri::async_runtime::spawn_blocking(move || directory(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn open_code_template(
    app: AppHandle,
    file: String,
) -> Result<crate::file_document::FileDocument, String> {
    let root = folder(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = root.canonicalize().map_err(|e| e.to_string())?;
        Ok(crate::file_document::document(
            &resolve(&root, &file)?,
            read_text(&root, &file)?,
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn delete(root: &Path, file: &str, previous: Option<Definition>) -> Result<(), String> {
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let path = resolve(&root, file)?;
    if path == resolve(&root, MANIFEST)?
        || path == root.join(distribution::STATE)
        || path != root.join(relative_path(file)?)
    {
        return Err("Invalid template path".into());
    }
    let original = read_text(&root, MANIFEST)?;
    let values: Vec<serde_json::Value> =
        serde_json::from_str(&original).map_err(|e| e.to_string())?;
    let mut references = values.iter().filter(|v| {
        v.get("file")
            .and_then(|f| f.as_str())
            .is_some_and(|f| resolve(&root, f).as_ref() == Ok(&path))
    });
    if let Some(expected) = previous {
        let current = references
            .next()
            .and_then(|v| serde_json::from_value::<Definition>(v.clone()).ok());
        if references.next().is_some() {
            return Err("templateShared".into());
        }
        if current.as_ref() != Some(&expected) {
            return Err("templates.json changed".into());
        }
        update(&root, Some(expected), None)?;
        if let Err(error) = fs::remove_file(&path) {
            crate::file_document::write_atomic(&root.join(MANIFEST), &original)
                .map_err(|rollback| format!("{error}; templates.json: {rollback}"))?;
            return Err(error.to_string());
        }
        Ok(())
    } else {
        if references.next().is_some() {
            return Err("templateShared".into());
        }
        if !is_template_file(&path) {
            return Err("Invalid template file".into());
        }
        fs::remove_file(path).map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub(crate) async fn delete_code_template(
    app: AppHandle,
    file: String,
    previous: Option<Definition>,
) -> Result<(), String> {
    let root = folder(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = LOCK.lock().map_err(|e| e.to_string())?;
        delete(&root, &file, previous)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn update_code_template(
    app: AppHandle,
    previous: Option<Definition>,
    next: Option<Definition>,
) -> Result<(), String> {
    let root = folder(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = LOCK.lock().map_err(|e| e.to_string())?;
        update(&root, previous, next)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delete_checks_references_and_preserves_unrelated_files() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let mut items = directory(root).unwrap().definitions;
        let item = items.pop().unwrap();
        let file = item.file.clone();
        assert!(delete(root, MANIFEST, None).is_err());
        assert!(delete(root, "../outside.py", None).is_err());
        assert!(delete(root, &file, None).is_err());
        let mut other = item.clone();
        other.trigger = "!shared".into();
        update(root, None, Some(other.clone())).unwrap();
        for shared in [item, other] {
            assert_eq!(
                delete(root, &file, Some(shared)).unwrap_err(),
                "templateShared"
            );
        }
        assert!(root.join(&file).exists());
        let single = items.pop().unwrap();
        let name = single.file.clone();
        delete(root, &name, Some(single)).unwrap();
        assert!(!root.join(name).exists());
        assert_eq!(
            directory(root).unwrap().definitions.len(),
            distribution::CATALOG.len()
        );
        ensure_source(&root.canonicalize().unwrap(), "nested/example.py").unwrap();
        delete(root, "nested/example.py", None).unwrap();
        assert!(!root.join("nested/example.py").exists());
    }

    #[test]
    fn manages_nested_files_without_overwriting_source() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let item = |trigger: &str, file: &str| {
            Some(Definition {
                language: EditorLanguage::Python,
                trigger: trigger.into(),
                file: file.into(),
                description: String::new(),
                snippet: false,
            })
        };
        let file = "graph/bfs.py";
        assert_eq!(
            directory(root).unwrap().definitions.len(),
            distribution::CATALOG.len()
        );
        assert!(update(root, None, item("!py", file)).is_err());
        assert!(update(root, None, item("!bad", "../escape.py")).is_err());
        assert!(update(root, None, item("!bad", MANIFEST)).is_err());
        update(root, None, item("!bfs", file)).unwrap();
        assert!(directory(root).unwrap().files.contains(&file.to_owned()));
        fs::write(root.join(file), "print(42)").unwrap();
        update(root, item("!bfs", file), item("!graph", file)).unwrap();
        assert!(update(root, item("!bfs", file), None).is_err());
        update(root, item("!graph", file), None).unwrap();
        assert_eq!(
            directory(root).unwrap().definitions.len(),
            distribution::CATALOG.len()
        );
        update(root, None, item("!bfs", file)).unwrap();
        assert_eq!(
            load(root, None).unwrap().templates.last().unwrap().content,
            "print(42)"
        );
        fs::write(root.join(MANIFEST), "{").unwrap();
        assert!(update(root, item("!bfs", file), None).is_err());
        assert_eq!(directory(root).unwrap().errors.len(), 1);
    }

    #[test]
    fn seeds_once_and_reloads_edits() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("templates");
        let first = load(&root, None).unwrap();
        assert!(first.errors.is_empty());
        assert_eq!(first.templates.len(), distribution::CATALOG.len());
        fs::write(root.join("main.py.tmpl"), "print(42)").unwrap();
        let python = load(&root, Some(EditorLanguage::Python)).unwrap();
        assert!(python
            .templates
            .iter()
            .any(|item| item.definition.file == "main.py.tmpl" && item.content == "print(42)"));
        fs::write(root.join(MANIFEST), "{").unwrap();
        assert!(load(&root, None).is_err());
        assert_eq!(fs::read_to_string(root.join(MANIFEST)).unwrap(), "{");
    }

    #[test]
    fn skips_bad_entries_without_exposing_other_files() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("templates");
        initialize(&root).unwrap();
        fs::create_dir_all(root.join("py")).unwrap();
        fs::write(temp.path().join("outside"), "outside").unwrap();
        fs::write(root.join("py/test.py"), "\u{feff}print(1)").unwrap();
        fs::write(
            root.join(MANIFEST),
            r#"[
            {"trigger":"!test","language":"python","file":"../outside"},
            {"trigger":"!测试","language":"python","file":"py/test.py"},
            {"trigger":"!测试","language":"python","file":"py/test.py"},
            {"trigger":"bad","language":"cpp","file":"py/test.py"},
            {"trigger":"!missing","language":"cpp","file":"missing.cpp"},
            {}
        ]"#,
        )
        .unwrap();
        let result = load(&root, None).unwrap();
        assert_eq!(result.errors.len(), 5);
        assert_eq!(result.templates[0].content, "print(1)");
        assert_eq!(result.templates.len(), 1);
    }
}
