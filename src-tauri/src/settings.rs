use std::io;

use serde_json::{Map, Value};
use tauri::{App, AppHandle, Emitter, Manager, State};

use crate::{logging, storage::Storage};

const SETTINGS_FILE: &str = "settings.json";
const SETTINGS_CHANGED: &str = "algorithm-code:settings-changed";
const THEME_KEY: &str = "theme";
const LOG_MAX_SIZE_KEY: &str = "logMaxSizeMib";
const EDITOR_DEFAULT_LANGUAGE_KEY: &str = "editorDefaultLanguage";
const SYSTEM_LANGUAGE: &str = "system";
const CURSOR_STYLES: &[&str] = &[
    "line",
    "line-thin",
    "block",
    "block-outline",
    "underline",
    "underline-thin",
];
const UI_LOCALES: &str = include_str!(concat!(env!("OUT_DIR"), "/ui-locales.txt"));
const FONT_PRESETS: &[&str] = &["system", "yahei", "serif", "monospace", "fira-code"];
pub const DEFAULT_LOG_MAX_SIZE_MIB: u32 = 5;

type Settings = Map<String, Value>;

enum Rule {
    UiLanguage,
    Keybindings,
    Choice {
        default: &'static str,
        alternatives: &'static [&'static [&'static str]],
    },
    Integer {
        default: u32,
        min: u64,
        max: u64,
    },
}

const RULES: &[(&str, Rule)] = &[
    (
        THEME_KEY,
        Rule::Choice {
            default: "system",
            alternatives: &[&["light", "dark", "mint", "lavender"]],
        },
    ),
    ("uiLanguage", Rule::UiLanguage),
    ("keybindings", Rule::Keybindings),
    (
        "restoreWorkspace",
        Rule::Choice {
            default: "on",
            alternatives: &[&["off"]],
        },
    ),
    (
        "uiFont",
        Rule::Choice {
            default: "system",
            alternatives: &[FONT_PRESETS],
        },
    ),
    (
        "uiFontSize",
        Rule::Integer {
            default: 16,
            min: 12,
            max: 20,
        },
    ),
    (
        "editorFont",
        Rule::Choice {
            default: "fira-code",
            alternatives: &[FONT_PRESETS, &["interface"]],
        },
    ),
    (
        "editorCursorStyle",
        Rule::Choice {
            default: "line",
            alternatives: &[CURSOR_STYLES],
        },
    ),
    (
        "editorCursorBlinking",
        Rule::Choice {
            default: "blink",
            alternatives: &[&["smooth", "phase", "expand", "solid"]],
        },
    ),
    (
        "editorOvertypeCursorStyle",
        Rule::Choice {
            default: "block",
            alternatives: &[CURSOR_STYLES],
        },
    ),
    (
        "editorLineHighlight",
        Rule::Choice {
            default: "all",
            alternatives: &[&["line", "gutter", "none"]],
        },
    ),
    (
        "editorFontSize",
        Rule::Integer {
            default: 13,
            min: 8,
            max: 40,
        },
    ),
    (
        "editorFontSizeMode",
        Rule::Choice {
            default: "custom",
            alternatives: &[&["interface"]],
        },
    ),
    (
        EDITOR_DEFAULT_LANGUAGE_KEY,
        Rule::Choice {
            default: "cpp",
            alternatives: &[&["python"]],
        },
    ),
    (
        "editorDiagnosticLanguage",
        Rule::Choice {
            default: "original",
            alternatives: &[&["localized"]],
        },
    ),
    (
        "terminalScrollbackLines",
        Rule::Integer {
            default: 1_000,
            min: 1,
            max: 100_000,
        },
    ),
    (
        LOG_MAX_SIZE_KEY,
        Rule::Integer {
            default: DEFAULT_LOG_MAX_SIZE_MIB,
            min: 1,
            max: 100,
        },
    ),
];

fn normalize(mut settings: Settings) -> Settings {
    for (key, rule) in RULES {
        let current = settings.get(*key);
        let fallback = match rule {
            Rule::UiLanguage => current
                .and_then(Value::as_str)
                .filter(|value| {
                    *value == SYSTEM_LANGUAGE || UI_LOCALES.lines().any(|locale| locale == *value)
                })
                .is_none()
                .then(|| Value::from(SYSTEM_LANGUAGE)),
            Rule::Keybindings => Some(Value::Object(
                current
                    .and_then(Value::as_object)
                    .into_iter()
                    .flatten()
                    .filter(|(_, value)| {
                        value.is_null()
                            || value.as_str().is_some_and(crate::shortcuts::valid_binding)
                    })
                    .map(|(id, binding)| (id.clone(), binding.clone()))
                    .collect(),
            )),
            Rule::Choice {
                default,
                alternatives,
            } => {
                let valid = current.and_then(Value::as_str).is_some_and(|value| {
                    value == *default || alternatives.iter().any(|options| options.contains(&value))
                });
                (!valid).then(|| Value::from(*default))
            }
            Rule::Integer { default, min, max } => {
                let valid = current
                    .and_then(Value::as_u64)
                    .is_some_and(|value| (*min..=*max).contains(&value));
                (!valid).then(|| Value::from(*default))
            }
        };
        if let Some(fallback) = fallback {
            settings.insert((*key).to_owned(), fallback);
        }
    }
    settings
}

fn log_max_size(settings: &Settings) -> u32 {
    settings
        .get(LOG_MAX_SIZE_KEY)
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .unwrap_or(DEFAULT_LOG_MAX_SIZE_MIB)
}

pub fn startup_log_limit(app: &App) -> io::Result<u32> {
    let storage = app.state::<Storage>();
    Ok(log_max_size(&read_settings(&storage)?))
}

fn read_settings(storage: &Storage) -> io::Result<Settings> {
    Ok(normalize(storage.read(SETTINGS_FILE)?.unwrap_or_default()))
}

fn save_settings(
    storage: &Storage,
    changes: Settings,
    notify: impl FnOnce(Option<u32>),
) -> io::Result<()> {
    let log_limit_changed = changes.contains_key(LOG_MAX_SIZE_KEY);
    storage.with_write_lock(|| {
        let mut settings = storage.read::<Settings>(SETTINGS_FILE)?.unwrap_or_default();
        settings.extend(changes);
        let settings = normalize(settings);
        storage.write(SETTINGS_FILE, &settings)?;
        notify(log_limit_changed.then(|| log_max_size(&settings)));
        Ok(())
    })
}

fn notify_settings_changed(app: &AppHandle) {
    if let Err(error) = app.emit(SETTINGS_CHANGED, ()) {
        log::warn!("Could not notify settings listeners: {error}");
    }
}

#[tauri::command]
pub fn get_system_languages() -> Vec<String> {
    sys_locale::get_locales().collect()
}

#[tauri::command]
pub async fn get_settings(storage: State<'_, Storage>) -> Result<Settings, String> {
    read_settings(&storage).map_err(|error| {
        log::warn!("Could not read settings ({:?})", error.kind());
        error.to_string()
    })
}

#[tauri::command]
pub async fn update_settings(
    app: AppHandle,
    storage: State<'_, Storage>,
    changes: Settings,
) -> Result<(), String> {
    save_settings(&storage, changes, |log_limit| {
        if let Some(size) = log_limit {
            if let Err(error) = logging::set_max_size_mib(size) {
                log::warn!("Could not apply the log size limit ({:?})", error.kind());
            }
        }
        notify_settings_changed(&app);
        log::info!("Settings saved");
    })
    .map_err(|error| {
        log::warn!("Could not save settings ({:?})", error.kind());
        error.to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn defaults_and_partial_updates_share_one_settings_file() -> io::Result<()> {
        let directory = tempfile::tempdir()?;
        let storage = Storage::new(directory.path().to_owned());
        assert_eq!(read_settings(&storage)?[THEME_KEY], "system");

        save_settings(
            &storage,
            serde_json::from_value(json!({
                "uiLanguage": "zh-CN",
                "uiFont": "monospace",
                "editorFont": "monospace",
                "editorDefaultLanguage": "python",
                "terminalScrollbackLines": 2_500,
                "editorPrefs": { "wordWrap": true, "extra": null },
            }))?,
            |log_limit| assert_eq!(log_limit, None),
        )?;
        save_settings(
            &storage,
            serde_json::from_value(json!({ "theme": "mint", "uiFontSize": 18 }))?,
            |log_limit| assert_eq!(log_limit, None),
        )?;

        let reopened = Storage::new(directory.path().to_owned());
        let settings = read_settings(&reopened)?;
        assert_eq!(settings[THEME_KEY], "mint");
        assert_eq!(settings["uiLanguage"], "zh-CN");
        assert_eq!(settings["uiFont"], "monospace");
        assert_eq!(settings["editorFont"], "monospace");
        assert_eq!(settings["uiFontSize"], 18);
        assert_eq!(settings[EDITOR_DEFAULT_LANGUAGE_KEY], "python");
        assert_eq!(settings["terminalScrollbackLines"], 2_500);
        assert_eq!(
            settings["editorPrefs"],
            json!({ "wordWrap": true, "extra": null })
        );
        Ok(())
    }

    #[test]
    fn invalid_and_missing_values_use_the_rules_defaults() -> io::Result<()> {
        let directory = tempfile::tempdir()?;
        let storage = Storage::new(directory.path().to_owned());
        storage.write(
            SETTINGS_FILE,
            &json!({
                "theme": "dark",
                "uiLanguage": false,
                "uiFont": "interface",
                "uiFontSize": 17.5,
                "editorCursorBlinking": "invalid",
                "logMaxSizeMib": -1,
            }),
        )?;
        let loaded = read_settings(&storage)?;
        assert_eq!(loaded[THEME_KEY], "dark");
        assert_eq!(loaded["uiLanguage"], "system");
        assert_eq!(loaded["uiFont"], "system");
        assert_eq!(loaded["uiFontSize"], 16);
        assert_eq!(loaded["editorFont"], "fira-code");
        assert_eq!(loaded["editorFontSize"], 13);
        assert_eq!(loaded["editorCursorStyle"], "line");
        assert_eq!(loaded["editorCursorBlinking"], "blink");
        assert_eq!(loaded["editorOvertypeCursorStyle"], "block");
        assert_eq!(loaded["editorLineHighlight"], "all");
        assert_eq!(loaded["editorFontSizeMode"], "custom");
        assert_eq!(loaded[EDITOR_DEFAULT_LANGUAGE_KEY], "cpp");
        assert_eq!(loaded["editorDiagnosticLanguage"], "original");
        assert_eq!(loaded["terminalScrollbackLines"], 1_000);
        assert_eq!(log_max_size(&loaded), DEFAULT_LOG_MAX_SIZE_MIB);

        save_settings(
            &storage,
            serde_json::from_value(json!({
                "uiLanguage": "en",
                "theme": "lavender",
                "uiFont": "fira-code",
                "uiFontSize": 20,
                "editorFont": "interface",
                "editorFontSize": 40,
                "editorCursorStyle": "underline-thin",
                "editorCursorBlinking": "smooth",
                "editorOvertypeCursorStyle": "block-outline",
                "editorLineHighlight": "gutter",
                "editorFontSizeMode": "interface",
                "editorDefaultLanguage": "python",
                "editorDiagnosticLanguage": "localized",
                "logMaxSizeMib": 12,
            }))?,
            |log_limit| assert_eq!(log_limit, Some(12)),
        )?;
        let followed = read_settings(&storage)?;
        assert_eq!(followed[THEME_KEY], "lavender");
        assert_eq!(followed["uiFont"], "fira-code");
        assert_eq!(followed["editorFont"], "interface");
        assert_eq!(followed["editorFontSize"], 40);
        assert_eq!(followed["editorCursorStyle"], "underline-thin");
        assert_eq!(followed["editorCursorBlinking"], "smooth");
        assert_eq!(followed["editorOvertypeCursorStyle"], "block-outline");
        assert_eq!(followed["editorLineHighlight"], "gutter");
        assert_eq!(followed["editorFontSizeMode"], "interface");
        assert_eq!(followed[EDITOR_DEFAULT_LANGUAGE_KEY], "python");
        assert_eq!(followed["editorDiagnosticLanguage"], "localized");

        save_settings(
            &storage,
            serde_json::from_value(json!({
                "uiFontSize": 21,
                "editorFont": "invalid-preset",
                "editorFontSize": 41,
                "editorFontSizeMode": false,
                "editorDefaultLanguage": "javascript",
                "editorDiagnosticLanguage": "invalid",
                "terminalScrollbackLines": 100_001,
                "logMaxSizeMib": "12",
            }))?,
            |log_limit| assert_eq!(log_limit, Some(DEFAULT_LOG_MAX_SIZE_MIB)),
        )?;

        let saved = storage.read::<Settings>(SETTINGS_FILE)?.unwrap();
        assert_eq!(saved[THEME_KEY], "lavender");
        assert_eq!(saved["uiLanguage"], "en");
        assert_eq!(saved["uiFont"], "fira-code");
        assert_eq!(saved["uiFontSize"], 16);
        assert_eq!(saved["editorFont"], "fira-code");
        assert_eq!(saved["editorFontSize"], 13);
        assert_eq!(saved["editorFontSizeMode"], "custom");
        assert_eq!(saved[EDITOR_DEFAULT_LANGUAGE_KEY], "cpp");
        assert_eq!(saved["editorDiagnosticLanguage"], "original");
        assert_eq!(saved["terminalScrollbackLines"], 1_000);
        assert_eq!(saved[LOG_MAX_SIZE_KEY], DEFAULT_LOG_MAX_SIZE_MIB);
        Ok(())
    }

    #[test]
    fn keybindings_preserve_overrides_and_disabled_commands_until_reset() -> io::Result<()> {
        let directory = tempfile::tempdir()?;
        let storage = Storage::new(directory.path().to_owned());
        assert_eq!(read_settings(&storage)?["keybindings"], json!({}));

        let bindings = json!({
            "editor.toggleBreakpoint": "Ctrl+Shift+F8",
            "workbench.toggleSidebar": null,
        });
        let mut incoming = bindings.clone();
        incoming["editor.invalidText"] = json!("A");
        incoming["editor.invalidKey"] = json!("F08");
        save_settings(
            &storage,
            serde_json::from_value(json!({ "keybindings": incoming }))?,
            |_| {},
        )?;
        save_settings(
            &storage,
            serde_json::from_value(json!({ "theme": "dark" }))?,
            |_| {},
        )?;
        let reopened = Storage::new(directory.path().to_owned());
        assert_eq!(read_settings(&reopened)?["keybindings"], bindings);

        save_settings(
            &reopened,
            serde_json::from_value(json!({ "keybindings": {} }))?,
            |_| {},
        )?;
        assert_eq!(read_settings(&reopened)?["keybindings"], json!({}));
        Ok(())
    }
}
