import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { registerShortcutScope, registerWindowShortcuts } from "../shared/keybindings";
import { useSettings } from "../shared/settings";
import { useFileSession } from "../shared/fileSession";
import { locale, t } from "../i18n";
import { useLanguagePreference } from "../i18n/languagePreference";
import { StatusMessage } from "../shared/StatusMessage";
import { WorkspaceSidebar } from "../workspace/sidebar";
import { applyMainWindowOptions, currentWindow, isMainWindow } from "./routes";
import { TitleBar } from "./TitleBar";
import "./window-shell.css";

export function WindowShell() {
  const { settings } = useSettings();
  useLanguagePreference(settings?.uiLanguage);
  const [configuration, setConfiguration] = useState<"ready" | "failed">();
  const { session } = useFileSession();
  const [sidebarVisible, setSidebarVisible] = useState(session.ui.sidebarVisible ?? true);
  useLayoutEffect(() => {
    setSidebarVisible(session.ui.sidebarVisible ?? true);
  }, [session]);
  const [fullscreenFailed, setFullscreenFailed] = useState(false);
  const fullscreenInFlight = useRef(false);
  const Page = currentWindow?.Page;

  const toggleSidebar = useCallback(() => setSidebarVisible((visible) => !visible), []);
  useLayoutEffect(() => {
    if (isMainWindow) {
      return registerShortcutScope(document, "workspace", { "workbench.toggleSidebar": toggleSidebar });
    }
  }, [toggleSidebar]);

  useLayoutEffect(() => {
    if (!isTauri()) return;
    const nativeWindow = getCurrentWindow();

    async function toggleFullscreen() {
      if (fullscreenInFlight.current) return;
      fullscreenInFlight.current = true;
      setFullscreenFailed(false);
      try {
        await nativeWindow.setFullscreen(!(await nativeWindow.isFullscreen()));
      } catch (error) {
        console.error(error);
        setFullscreenFailed(true);
      } finally {
        fullscreenInFlight.current = false;
      }
    }

    return registerWindowShortcuts({ "window.toggleFullscreen": toggleFullscreen });
  }, []);

  useLayoutEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useLayoutEffect(() => {
    if (!settings) return;
    const root = document.documentElement;
    root.dataset.theme = settings.theme;
    root.style.setProperty("--ui-font-family", `var(--font-${settings.uiFont})`);
    root.style.setProperty("--ui-font-size", `${settings.uiFontSize}px`);
    root.style.setProperty("--editor-font-family", settings.editorFont === "interface"
      ? "var(--ui-font-family)"
      : `var(--font-${settings.editorFont})`);
    root.style.setProperty("--editor-font-size", settings.editorFontSizeMode === "interface"
      ? "var(--ui-font-size)"
      : `${settings.editorFontSize}px`);
  }, [settings]);

  useEffect(() => {
    let active = true;
    void applyMainWindowOptions().then(
      () => { if (active) setConfiguration("ready"); },
      () => { if (active) setConfiguration("failed"); },
    );
    return () => { active = false; };
  }, []);

  return (
    <div className="window-shell">
      <TitleBar
        sidebar={isMainWindow ? {
          visible: sidebarVisible,
          toggle: toggleSidebar,
        } : undefined}
        feedback={configuration === "failed" ? {
          state: "error",
          message: t("windowConfigurationFailed"),
        } : fullscreenFailed ? {
          state: "error",
          message: t("windowActionFailed"),
        } : undefined}
      />
      <div className="window-content">
        {Page ? (
          <WorkspaceSidebar.Provider key={session.folder?.path ?? "standalone"}
            value={{ visible: sidebarVisible, show: () => setSidebarVisible(true), toggle: toggleSidebar }}>
            <Page />
          </WorkspaceSidebar.Provider>
        ) : (
          <main className="workspace">
            <StatusMessage state="error">{t("windowPageUnavailable")}</StatusMessage>
          </main>
        )}
      </div>
    </div>
  );
}
