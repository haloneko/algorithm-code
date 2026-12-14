use std::{env, fs, io, path::PathBuf};

fn main() -> io::Result<()> {
    let catalogs = "../src/i18n/locales";
    println!("cargo:rerun-if-changed={catalogs}");

    let mut locales = Vec::new();
    for entry in fs::read_dir(catalogs)? {
        let entry = entry?;
        let filename = entry.file_name();
        let Some(locale) = filename
            .to_str()
            .and_then(|name| name.strip_suffix(".json"))
        else {
            continue;
        };
        if entry.file_type()?.is_file() {
            locales.push(locale.to_owned());
        }
    }
    locales.sort_unstable();

    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo should set OUT_DIR"));
    fs::write(out_dir.join("ui-locales.txt"), locales.join("\n"))?;
    let templates = PathBuf::from("../src/shared/editor/templates");
    println!("cargo:rerun-if-changed={}", templates.display());
    let mut catalog: Vec<serde_json::Value> =
        serde_json::from_slice(&fs::read(templates.join("templates.json"))?)?;
    let mut ids = std::collections::HashSet::new();
    for item in &mut catalog {
        let id = item["id"].as_str().expect("missing template id");
        assert!(
            !id.is_empty() && ids.insert(id.to_owned()),
            "invalid template id: {id}"
        );
        let file = item["file"].as_str().expect("missing template file");
        assert!(
            file.ends_with(".tmpl")
                && file
                    .split('/')
                    .all(|part| !matches!(part, "" | "." | "..") && !part.contains([':', '\\'])),
            "invalid template path: {file}"
        );
        item["content"] = fs::read_to_string(templates.join(file))?.into();
    }
    fs::write(
        out_dir.join("templates.json"),
        serde_json::to_vec(&catalog)?,
    )?;
    tauri_build::build();
    Ok(())
}
