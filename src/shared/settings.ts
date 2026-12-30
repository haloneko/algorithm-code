import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import type { UiLanguage } from "../i18n";
import type { CodeLanguage } from "./codeLanguages";
import type { ShortcutOverrides } from "./commands";
import type { FontPreset } from "./fonts";

const settingsChanged = "algorithm-code:settings-changed";

export const themes = ["system", "light", "dark", "mint", "lavender"] as const;
export type Theme = (typeof themes)[number];
export type CursorStyle = "line" | "line-thin" | "block" | "block-outline" | "underline" | "underline-thin";

export interface AppSettings {
  theme: Theme;
  uiLanguage: UiLanguage;
  uiFont: FontPreset;
  uiFontSize: number;
  editorDefaultLanguage: CodeLanguage;
  restoreWorkspace: "on" | "off";
  editorDiagnosticLanguage: "original" | "localized";
  editorFont: FontPreset | "interface";
  editorFontSizeMode: "custom" | "interface";
  editorFontSize: number;
  editorCursorStyle: CursorStyle;
  editorCursorBlinking: "blink" | "smooth" | "phase" | "expand" | "solid";
  editorOvertypeCursorStyle: CursorStyle;
  editorLineHighlight: "line" | "gutter" | "all" | "none";
  terminalScrollbackLines: number;
  logMaxSizeMib: number;
  keybindings: ShortcutOverrides;
}

interface SettingsSnapshot {
  settings?: AppSettings;
  loadFailed: boolean;
}

const initialSnapshot: SettingsSnapshot = { loadFailed: false };
let snapshot = initialSnapshot;
let initialization: Promise<void> | undefined;
let pendingUpdate = Promise.resolve();
let latestRead = 0;
const subscribers = new Set<() => void>();

function publish(next: SettingsSnapshot) {
  snapshot = next;
  for (const notify of subscribers) notify();
}

async function refreshSettings(): Promise<boolean> {
  const request = ++latestRead;
  try {
    const settings = await invoke<AppSettings>("get_settings");
    if (request === latestRead) publish({ settings, loadFailed: false });
    return true;
  } catch {
    if (request === latestRead) publish({ ...snapshot, loadFailed: true });
    return false;
  }
}

async function initializeSettings() {
  if (!isTauri()) {
    publish({ loadFailed: true });
    return;
  }

  try {
    const unlisten = await listen(settingsChanged, () => void refreshSettings());
    import.meta.hot?.dispose(unlisten);
  } catch (error) {
    console.error(error);
  }

  await refreshSettings();
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  initialization ??= initializeSettings();
  return () => { subscribers.delete(notify); };
}

export function getSettingsSnapshot() {
  return snapshot;
}

export function useSettings() {
  return useSyncExternalStore(subscribe, getSettingsSnapshot, () => initialSnapshot);
}

export function updateSettings(changes: Partial<AppSettings>) {
  const update = pendingUpdate.then(async () => {
    if (!isTauri()) throw new Error("Settings can only be saved by the desktop app");

    await (initialization ??= initializeSettings());
    await invoke("update_settings", { changes });
    await refreshSettings();
  });
  pendingUpdate = update.catch(() => {});
  return update;
}
