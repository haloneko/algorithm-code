import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { redoDepth, undoDepth } from "@codemirror/commands";
import { useEffect, useState, type MouseEvent } from "react";
import { t, type MessageKey } from "../i18n";
import { menuEditor, runEditorMenuCommand, type EditorMenuCommand } from "../features/files/editorMenu";
import { Icon } from "../shared/Icon";
import { ContextMenu, type MenuEntry } from "../shared/ContextMenu";
import { StatusMessage } from "../shared/StatusMessage";
import { useFileSession } from "../shared/fileSession";

const desktopWindow = isTauri() ? getCurrentWindow() : undefined;
type TopMenu = "file" | "edit" | "selection";

const editItems: { command: EditorMenuCommand; label: MessageKey; shortcut?: string; group?: boolean }[] = [
  { command: "undo", label: "editorUndo", shortcut: "Ctrl+Z" },
  { command: "redo", label: "editorRedo", shortcut: "Ctrl+Shift+Z" },
  { command: "cut", label: "editorCut", shortcut: "Ctrl+X", group: true },
  { command: "copy", label: "editorCopy", shortcut: "Ctrl+C" },
  { command: "paste", label: "editorPaste", shortcut: "Ctrl+V" },
  { command: "find", label: "editorFind", shortcut: "Ctrl+F", group: true },
  { command: "replace", label: "editorReplace", shortcut: "Ctrl+H" },
];
const selectionItems: { command: EditorMenuCommand; label: MessageKey; shortcut?: string; group?: boolean }[] = [
  { command: "selectAll", label: "editorSelectAll", shortcut: "Ctrl+A" },
  { command: "selectLine", label: "editorSelectLine", shortcut: "Ctrl+L" },
  { command: "expandSelection", label: "editorExpandSelection", group: true },
  { command: "cursorAbove", label: "editorCursorAbove" },
  { command: "cursorBelow", label: "editorCursorBelow" },
];

interface TitleBarProps {
  sidebar?: { visible: boolean; toggle: () => void };
  feedback?: { state: "loading" | "error"; message: string };
}

export function TitleBar({ sidebar, feedback }: TitleBarProps) {
  const files = useFileSession();
  const [openMenu, setOpenMenu] = useState<{ id: TopMenu; x: number; y: number; anchor: HTMLElement } | null>(null);
  const activeEditor = menuEditor(files.activeId);
  const [maximized, setMaximized] = useState(false);
  const [actionState, setActionState] = useState<"idle" | "loading" | "error">("idle");
  const [windowStateFailed, setWindowStateFailed] = useState(false);
  const maximizeLabel = maximized ? t("restore") : t("maximize");
  const controlsDisabled = !desktopWindow || actionState === "loading";
  const sidebarLabel = sidebar?.visible ? t("collapseSidebar") : t("expandSidebar");
  const status = actionState === "loading"
    ? { state: "loading" as const, message: t("windowActionPending") }
    : actionState === "error" || windowStateFailed
      ? { state: "error" as const, message: actionState === "error" ? t("windowActionFailed") : t("windowStateFailed") }
      : feedback;

  function editorMenuItems(items: typeof editItems): MenuEntry[] {
    return items.map(({ command, label, shortcut, group }) => {
      const disabled = !activeEditor || ((command === "undo" || command === "redo" || command === "cut" || command === "paste") && activeEditor.state.readOnly)
        || command === "undo" && undoDepth(activeEditor.state) === 0
        || command === "redo" && redoDepth(activeEditor.state) === 0
        || command === "cut" && activeEditor.state.selection.main.empty;
      return { id: command, label: t(label), shortcut, separated: group,
        run: disabled ? undefined : () => { void runEditorMenuCommand(files.activeId, command); } };
    });
  }

  function toggleMenu(event: MouseEvent<HTMLButtonElement>, id: TopMenu) {
    const anchor = event.currentTarget;
    const { left, bottom } = anchor.getBoundingClientRect();
    setOpenMenu((current) => current?.id === id ? null : { id, x: left, y: bottom, anchor });
  }

  const menuEntries: MenuEntry[] = openMenu?.id === "file" ? [
    { id: "new", label: t("fileNew"), shortcut: "Ctrl+N", run: () => { void files.newFile(); } },
    { id: "open", label: t("fileOpen"), shortcut: "Ctrl+O", run: desktopWindow ? () => { void files.openFile(); } : undefined },
    { id: "folder", label: t("fileOpenFolder"), run: desktopWindow ? () => { void files.openFolder(); } : undefined },
    { id: "save", label: t("fileSave"), shortcut: "Ctrl+S", separated: true,
      run: desktopWindow ? () => { void files.saveFile(); } : undefined },
    { id: "saveAs", label: t("fileSaveAs"), shortcut: "Ctrl+Shift+S",
      run: desktopWindow ? () => { void files.saveFile(true); } : undefined },
  ] : openMenu?.id === "edit" ? editorMenuItems(editItems)
    : openMenu?.id === "selection" ? editorMenuItems(selectionItems) : [];

  async function runAction(action: "minimize" | "toggleMaximize" | "close") {
    if (!desktopWindow || controlsDisabled) return;
    setActionState("loading");
    try {
      await desktopWindow[action]();
      setActionState("idle");
    } catch {
      setActionState("error");
    }
  }

  useEffect(() => {
    if (!desktopWindow) return;

    const currentWindow = desktopWindow;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let latestQuery = 0;

    async function syncMaximized() {
      const query = ++latestQuery;
      try {
        const next = await currentWindow.isMaximized();
        if (!disposed && query === latestQuery) {
          setMaximized(next);
          setWindowStateFailed(false);
        }
      } catch {
        if (!disposed && query === latestQuery) setWindowStateFailed(true);
      }
    }

    void currentWindow.onResized(() => {
      void syncMaximized();
    }).then((stop) => {
      if (disposed) {
        stop();
        return;
      }
      unlisten = stop;
      return syncMaximized();
    }).catch(() => {
      if (!disposed) setWindowStateFailed(true);
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return (
    <header className="title-bar">
      {sidebar && <div className="title-bar__menus" role="menubar" aria-label={t("menuBar")}>
        {(["file", "edit", "selection"] as const).map((menu) =>
          <div key={menu} className="title-bar__menu">
            <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={openMenu?.id === menu}
              onClick={(event) => toggleMenu(event, menu)}>
              {t(menu === "file" ? "files" : menu === "edit" ? "editMenu" : "selectionMenu")}
            </button>
          </div>)}
      </div>}
      {openMenu && <ContextMenu key={openMenu.id} x={openMenu.x} y={openMenu.y}
        anchor={openMenu.anchor}
        label={t(openMenu.id === "file" ? "files" : openMenu.id === "edit" ? "editMenu" : "selectionMenu")}
        entries={menuEntries} onDismiss={(restoreFocus) => {
          if (restoreFocus) openMenu.anchor.focus({ preventScroll: true });
          setOpenMenu(null);
        }} />}
      <div className="title-bar__drag" data-tauri-drag-region />
      <div className="title-bar__controls" role="group" aria-label={t("windowControls")}>
        {sidebar && (
          <button type="button" className="title-bar__sidebar" title={sidebarLabel} aria-label={sidebarLabel}
            aria-expanded={sidebar.visible} aria-controls="workspace-sidebar" onClick={sidebar.toggle}>
            <Icon name={sidebar.visible ? "sidebarVisible" : "sidebarHidden"} />
          </button>
        )}
        <button type="button" aria-label={t("minimize")} title={t("minimize")} disabled={controlsDisabled}
          onClick={() => void runAction("minimize")}>
          <Icon name="minimize" size={13} />
        </button>
        <button type="button" aria-label={maximizeLabel} title={maximizeLabel} disabled={controlsDisabled}
          onClick={() => void runAction("toggleMaximize")}>
          <Icon name={maximized ? "restore" : "maximize"} size={13} />
        </button>
        <button type="button" className="title-bar__close" aria-label={t("close")} title={t("close")}
          disabled={controlsDisabled} onClick={() => void runAction("close")}>
          <Icon name="close" size={13} />
        </button>
      </div>
      {status && (
        <div className="title-bar-status">
          <StatusMessage state={status.state}>{status.message}</StatusMessage>
        </div>
      )}
    </header>
  );
}
