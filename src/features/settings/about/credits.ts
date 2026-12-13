export interface ProjectCredit {
  name: string;
  version: string;
  license: string;
}

export const frontendProjects = [
  { name: "React", version: "19.3.0", license: "MIT" },
  { name: "React DOM", version: "19.3.0", license: "MIT" },
  { name: "scheduler", version: "0.28.0", license: "MIT" },
  { name: "i18next", version: "27.2.9", license: "MIT" },
  { name: "react-i18next", version: "18.0.3", license: "MIT" },
  { name: "Tauri JavaScript API", version: "2.12.1", license: "Apache-2.0 OR MIT" },
  { name: "@codemirror/autocomplete", version: "6.20.4", license: "MIT" },
  { name: "@codemirror/commands", version: "6.11.1", license: "MIT" },
  { name: "@codemirror/lang-cpp", version: "6.0.3", license: "MIT" },
  { name: "@codemirror/lang-python", version: "6.2.1", license: "MIT" },
  { name: "@codemirror/language", version: "6.13.1", license: "MIT" },
  { name: "@codemirror/lint", version: "6.9.8", license: "MIT" },
  { name: "@codemirror/search", version: "6.7.2", license: "MIT" },
  { name: "@codemirror/state", version: "6.7.6", license: "MIT" },
  { name: "@codemirror/view", version: "6.43.15", license: "MIT" },
  { name: "@lezer/common", version: "1.5.6", license: "MIT" },
  { name: "@lezer/cpp", version: "1.1.6", license: "MIT" },
  { name: "@lezer/highlight", version: "1.2.5", license: "MIT" },
  { name: "@lezer/lr", version: "1.4.12", license: "MIT" },
  { name: "@lezer/python", version: "1.1.19", license: "MIT" },
  { name: "@marijn/find-cluster-break", version: "1.0.4", license: "MIT" },
  { name: "crelt", version: "1.0.7", license: "MIT" },
  { name: "style-mod", version: "4.1.5", license: "MIT" },
  { name: "w3c-keyname", version: "2.2.8", license: "MIT" },
  { name: "Fira Code", version: "6.2.0", license: "OFL-1.1" },
] as const satisfies readonly ProjectCredit[];

export const desktopProjects = [
  { name: "Tauri", version: "2.12.4", license: "Apache-2.0 OR MIT" },
  { name: "tauri-plugin-clipboard-manager", version: "2.5.0", license: "Apache-2.0 OR MIT" },
  { name: "tauri-plugin-dialog", version: "2.8.4", license: "Apache-2.0 OR MIT" },
  { name: "tauri-plugin-single-instance", version: "2.5.5", license: "Apache-2.0 OR MIT" },
  { name: "chrono", version: "0.4.45", license: "MIT OR Apache-2.0" },
  { name: "env_filter", version: "2.1.0", license: "MIT OR Apache-2.0" },
  { name: "log", version: "0.4.34", license: "MIT OR Apache-2.0" },
  { name: "rolling-file", version: "0.2.0", license: "MIT OR Apache-2.0" },
  { name: "serde", version: "1.0.229", license: "MIT OR Apache-2.0" },
  { name: "serde_json", version: "1.0.154", license: "MIT OR Apache-2.0" },
  { name: "sys-locale", version: "0.3.2", license: "MIT OR Apache-2.0" },
  { name: "tempfile", version: "3.27.0", license: "MIT OR Apache-2.0" },
  { name: "tokio", version: "1.53.3", license: "MIT" },
  ...(typeof navigator !== "undefined" && navigator.platform.startsWith("Win") ? [
    { name: "webview2-com", version: "0.39.1", license: "MIT" },
    { name: "windows", version: "0.62.2", license: "MIT OR Apache-2.0" },
  ] : []),
] as const satisfies readonly ProjectCredit[];
