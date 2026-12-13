use super::{
    entries, read_text, resolve, source_path, Definition, LOCK, MANIFEST, MAX_SOURCE_BYTES,
};
use crate::file_document::write_atomic;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, io::Write, path::Path, sync::LazyLock};

pub(super) const STATE: &str = ".builtin-templates.json";

#[derive(Deserialize)]
pub(super) struct Builtin {
    id: String,
    #[serde(flatten)]
    definition: Definition,
    content: String,
}

#[derive(Deserialize, Serialize, PartialEq, Clone)]
struct Snapshot {
    #[serde(flatten)]
    definition: Definition,
    sha256: String,
}

// A null record means a local file, trigger or edit took precedence.
// Never adopt that file on a later upgrade, even if its contents happen to match.
type History = BTreeMap<String, Option<Snapshot>>;

pub(super) static CATALOG: LazyLock<Vec<Builtin>> = LazyLock::new(|| {
    serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/templates.json")))
        .expect("invalid bundled templates")
});

// Frozen baseline of the last release without a distribution history.
// Missing entries in a legacy manifest were disabled or deleted by the user.
const LEGACY: &str = r#"{
  "main-cpp":{"language":"cpp","trigger":"!cpp","file":"main.cpp.tmpl","description":"C++","snippet":true,
    "sha256":"b17107d62c19de09dba1e7484e557307763aa58c90828aa4c44e13443496c774"},
  "main-python":{"language":"python","trigger":"!py","file":"main.py.tmpl","description":"Python","snippet":true,
    "sha256":"47c9d79686efad04ee8d1ab80188c9e346758f9ced20cb261459eabf644a585e"}
}"#;

fn digest(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.replace("\r\n", "\n")))
}

pub(super) fn initialize(root: &Path) -> Result<(), String> {
    let _guard = LOCK.lock().map_err(|e| e.to_string())?;
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    // The bundled catalog is immutable until the next process launch.
    static READY: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();
    if READY.get() == Some(&root) && root.join(MANIFEST).is_file() && root.join(STATE).is_file() {
        return Ok(());
    }
    synchronize(&root, &CATALOG)?;
    let _ = READY.set(root);
    Ok(())
}

fn conflict(rows: &[Value], next: &Definition, except: Option<usize>) -> bool {
    rows.iter().enumerate().any(|(index, row)| {
        Some(index) != except
            && (row["file"]
                .as_str()
                .is_some_and(|file| file.replace('\\', "/").eq_ignore_ascii_case(&next.file))
                || (row["trigger"] == next.trigger
                    && row["language"] == serde_json::to_value(next.language).unwrap()))
    })
}

fn synchronize(root: &Path, catalog: &[Builtin]) -> Result<(), String> {
    let exists = |name: &str| root.join(name).try_exists().map_err(|e| e.to_string());
    let fresh = !exists(MANIFEST)?;
    let tracked = !fresh && exists(STATE)?;
    let mut history: History = if tracked {
        serde_json::from_str(&read_text(root, STATE)?).map_err(|e| format!("{STATE}: {e}"))?
    } else if fresh {
        History::new()
    } else {
        serde_json::from_str(LEGACY).unwrap()
    };
    let mut rows = if fresh { vec![] } else { entries(root)? };
    let mut changed = fresh;
    let mut record = !tracked;
    let mut writes = Vec::new();

    for item in catalog {
        let def = &item.definition;
        let next = Snapshot {
            definition: def.clone(),
            sha256: digest(&item.content),
        };
        match history.get(&item.id) {
            Some(None) => continue,
            Some(Some(old)) if *old == next => continue,
            Some(Some(old)) => {
                // Only replace the exact previous version, including its metadata.
                let position = rows.iter().position(|row| {
                    serde_json::from_value::<Definition>(row.clone())
                        .is_ok_and(|d| d == old.definition)
                });
                let safe = position.is_some()
                    && old.definition.file == def.file
                    && !conflict(&rows, def, position)
                    && resolve(root, &def.file).is_ok_and(|p| p == root.join(&def.file))
                    && read_text(root, &def.file).is_ok_and(|s| digest(&s) == old.sha256);
                if !safe {
                    history.insert(item.id.clone(), None);
                    record = true;
                    continue;
                }
                if old.sha256 != next.sha256 {
                    writes.push((item, false));
                }
                if old.definition != *def {
                    let row = &mut rows[position.unwrap()];
                    let fields = serde_json::to_value(def).unwrap();
                    row.as_object_mut()
                        .unwrap()
                        .extend(fields.as_object().unwrap().clone());
                    changed = true;
                }
            }
            None => {
                if conflict(&rows, def, None) || exists(&def.file)? {
                    // Recreating a missing manifest may encounter existing user sources.
                    if fresh && resolve(root, &def.file).is_ok() {
                        rows.push(serde_json::to_value(def).unwrap());
                    }
                    history.insert(item.id.clone(), None);
                    record = true;
                    continue;
                }
                rows.push(serde_json::to_value(def).unwrap());
                writes.push((item, true));
                changed = true;
            }
        }
        history.insert(item.id.clone(), Some(next));
        record = true;
    }
    if !record {
        return Ok(());
    }

    let state = serde_json::to_string_pretty(&history).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(&rows).map_err(|e| e.to_string())? + "\n";
    if state.len() > MAX_SOURCE_BYTES || (changed && json.len() > MAX_SOURCE_BYTES) {
        return Err("Template metadata exceeds 256 KiB".into());
    }
    for (item, new) in writes {
        let path = source_path(root, &item.definition.file)?;
        if new {
            let mut temp = tempfile::NamedTempFile::new_in(root).map_err(|e| e.to_string())?;
            temp.write_all(item.content.as_bytes())
                .map_err(|e| e.to_string())?;
            temp.persist_noclobber(path).map_err(|e| e.to_string())?;
        } else {
            write_atomic(&path, &item.content).map_err(|e| e.to_string())?;
        }
    }
    if changed {
        write_atomic(&root.join(MANIFEST), &json).map_err(|e| e.to_string())?;
    }
    write_atomic(&root.join(STATE), &state).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, text: &str) -> Builtin {
        Builtin {
            id: id.into(),
            definition: Definition {
                file: format!("alg/{id}.tmpl"),
                trigger: format!("!{id}"),
                description: id.into(),
                language: crate::editor::EditorLanguage::Python,
                snippet: false,
            },
            content: text.into(),
        }
    }

    #[test]
    fn upgrades_once_and_keeps_user_edits_and_removals() {
        let temp = tempfile::tempdir().unwrap();
        let root = &temp.path().canonicalize().unwrap();
        let ids = ["stock", "edited", "renamed", "disabled", "deleted"];
        let release = |text: &str| ids.iter().map(|id| item(id, text)).collect::<Vec<_>>();
        synchronize(root, &release("v1")).unwrap();
        let mut rows = entries(root).unwrap();
        rows[0]["extra"] = true.into();
        rows[2]["trigger"] = "!mine".into();
        rows.truncate(3);
        rows.push(serde_json::json!({"file":"local.py","language":"python","trigger":"!local","custom":42}));
        fs::write(root.join(MANIFEST), serde_json::to_vec(&rows).unwrap()).unwrap();
        fs::write(root.join("alg/edited.tmpl"), "mine").unwrap();
        fs::write(root.join("local.py"), "local code").unwrap();
        fs::remove_file(root.join("alg/deleted.tmpl")).unwrap();

        let mut next = release("v2");
        next[0].definition.description = "updated".into();
        next.push(item("new", "new code"));
        next.push(item("local", "trigger collision"));
        let mut conflict = item("other", "file collision");
        conflict.definition.file = "local.py".into();
        next.push(conflict);
        synchronize(root, &next).unwrap();
        let after = entries(root).unwrap();
        assert_eq!(after.len(), 5);
        assert_eq!(after[0]["extra"], true);
        assert_eq!(after[0]["description"], "updated");
        assert_eq!(after[1..4], rows[1..4]);
        assert_eq!(after[4]["trigger"], "!new");
        assert_eq!(read_text(root, "alg/stock.tmpl").unwrap(), "v2");
        assert_eq!(read_text(root, "alg/new.tmpl").unwrap(), "new code");
        assert_eq!(read_text(root, "local.py").unwrap(), "local code");
        assert!(!root.join("alg/local.tmpl").exists());
        synchronize(root, &next).unwrap();
        assert_eq!(entries(root).unwrap(), after);
        synchronize(root, &release("v3")).unwrap();
        assert_eq!(read_text(root, "alg/stock.tmpl").unwrap(), "v3");
        assert_eq!(read_text(root, "alg/edited.tmpl").unwrap(), "mine");
        assert_eq!(read_text(root, "alg/renamed.tmpl").unwrap(), "v1");
        assert_eq!(read_text(root, "alg/disabled.tmpl").unwrap(), "v1");
        assert!(!root.join("alg/deleted.tmpl").exists());
        assert_eq!(entries(root).unwrap().len(), 5);
    }

    #[test]
    fn legacy_upgrade_does_not_resurrect_removed_defaults() {
        let temp = tempfile::tempdir().unwrap();
        let root = &temp.path().canonicalize().unwrap();
        let legacy: History = serde_json::from_str(LEGACY).unwrap();
        let py = legacy["main-python"].as_ref().unwrap();
        let mut rows = vec![py.definition.clone()];
        rows[0].trigger = "!custom".into();
        fs::write(root.join(MANIFEST), serde_json::to_vec(&rows).unwrap()).unwrap();
        fs::write(root.join("main.py.tmpl"), "custom").unwrap();
        let new = item("new", "code");
        let mut catalog: Vec<Builtin> = legacy
            .iter()
            .map(|(id, snapshot)| Builtin {
                id: id.clone(),
                definition: snapshot.as_ref().unwrap().definition.clone(),
                content: "upgraded".into(),
            })
            .collect();
        catalog.push(new);
        synchronize(root, &catalog).unwrap();
        assert_eq!(entries(root).unwrap().len(), 2);
        assert_eq!(entries(root).unwrap()[0]["trigger"], "!custom");
        assert_eq!(read_text(root, "main.py.tmpl").unwrap(), "custom");
        assert_eq!(read_text(root, "alg/new.tmpl").unwrap(), "code");
        assert!(!root.join("main.cpp.tmpl").exists());
    }
}
