use crate::file_document::write_atomic;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Core,
    Acm,
}

#[derive(Deserialize, Serialize)]
struct Case {
    input: String,
    expected: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    args: Option<Vec<String>>,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct SampleFile {
    version: u32,
    mode: Mode,
    entry: Option<String>,
    suites: BTreeMap<String, Vec<Case>>,
}

fn location(source: &Path) -> io::Result<PathBuf> {
    let source = source.canonicalize()?;
    if !source.is_file() {
        return Err(io::Error::other("Expected a source file"));
    }
    let mut name = source.file_name().unwrap().to_owned();
    name.push(".samples.json");
    let directory = source.with_file_name(".algorithm-code");
    let path = directory.join(name);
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

fn validate(data: &SampleFile) -> io::Result<()> {
    if data.version != 1
        || data
            .suites
            .keys()
            .any(|key| key != "acm" && !key.starts_with("core:"))
    {
        return Err(io::Error::other("Invalid or unsupported sample file"));
    }
    Ok(())
}

fn read(source: &Path) -> io::Result<Option<SampleFile>> {
    let path = location(source)?;
    match fs::read(path) {
        Ok(bytes) => {
            let data = serde_json::from_slice(&bytes)?;
            validate(&data)?;
            Ok(Some(data))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn save(source: &Path, data: &SampleFile) -> io::Result<()> {
    validate(data)?;
    let path = location(source)?;
    fs::create_dir_all(path.parent().unwrap())?;
    write_atomic(&path, &serde_json::to_string_pretty(data)?)
}

#[tauri::command]
pub(crate) async fn load_sample_file(path: PathBuf) -> Result<Option<SampleFile>, String> {
    tauri::async_runtime::spawn_blocking(move || read(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn save_sample_file(path: PathBuf, data: SampleFile) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || save(&path, &data))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn cleared_suites_stay_empty_after_reopening() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("main.py");
        fs::write(&source, "").unwrap();
        let data = json!({
            "version": 1, "mode": "core", "entry": "solve",
            "suites": { "acm": [], "core:solve": [] }
        });
        save(&source, &serde_json::from_value(data.clone()).unwrap()).unwrap();
        assert_eq!(serde_json::to_value(read(&source).unwrap()).unwrap(), data);
    }

    #[test]
    fn round_trip_by_source_name_without_touching_code() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("题解.cpp");
        let other = root.path().join("题解.py");
        fs::write(&source, "code").unwrap();
        fs::write(&other, "").unwrap();
        assert!(read(&source).unwrap().is_none());
        assert!(!root.path().join(".algorithm-code").exists());
        let data = json!({
            "version": 1, "mode": "acm", "entry": "Solution.solve",
            "suites": {
                "acm": [{"input":"1\n2\n","expected":"3"}],
                "core:Solution.solve": [{"input":"","expected":"3","args":["1","2"]}]
            }
        });
        save(&source, &serde_json::from_value(data.clone()).unwrap()).unwrap();
        assert!(root
            .path()
            .join(".algorithm-code/题解.cpp.samples.json")
            .is_file());
        assert_eq!(serde_json::to_value(read(&source).unwrap()).unwrap(), data);
        assert!(read(&other).unwrap().is_none());
        assert_eq!(fs::read_to_string(&source).unwrap(), "code");
        let path = location(&source).unwrap();
        fs::write(&path, "bad JSON").unwrap();
        assert!(read(&source).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "bad JSON");
    }
}
