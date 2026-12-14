import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { redoDepth, undoDepth } from "@codemirror/commands";
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import appIcon from "../../src-tauri/app-icon.svg?no-inline";
import { locale, t } from "../i18n";
import { workspaceView as helpView } from "../features/help/view";
import { workspaceView as aboutView } from "../features/settings/about/view";
import { editorClipboardTarget, menuEditor, runEditorMenuCommand, type EditorMenuCommand } from "../features/files/editorMenu";
import { clipboardCommands, focusedClipboardTarget, type ClipboardTarget } from "../shared/ClipboardMenu";
import { Icon } from "../shared/Icon";
import { foldState, foldedRanges } from "@codemirror/language";
import { canFormat } from "../shared/editor/formatDocument";
import { commands, type CommandHandlers } from "../shared/commands";
import { canRenameVariable } from "../shared/editor/variableTools";
import { registerWindowShortcuts } from "../shared/keybindings";
import { commandEntries, ContextMenu, type MenuEntry } from "../shared/ContextMenu";
import { StatusMessage } from "../shared/StatusMessage";
import { useFileSession } from "../shared/fileSession";
import { openTerminal, openWorkspaceTarget, useCloseActiveFile } from "../workspace/navigation";

const desktopWindow = isTauri() ? getCurrentWindow() : undefined;
const topMenus = ["menu.file", "menu.edit", "menu.selection", "menu.help"] as const;
type TopMenu = typeof topMenus[number];
const selectionItems: EditorMenuCommand[] = [
  "selectAll", "selectLine", "expandSelection",
  "cursorAbove", "cursorBelow", "columnSelectUp", "columnSelectDown", "cursorsAtLineEnds", "undoSelection",
  "selectNextOccurrence", "selectAllOccurrences",
];

interface TitleBarProps {
  sidebar?: { visible: boolean; toggle: () => void };
  feedback?: { state: "loading" | "error"; message: string };
}

export function TitleBar({ sidebar, feedback }: TitleBarProps) {
  const files = useFileSession();
  const closeActiveFile = useCloseActiveFile();
  const menuButtons = useRef<Partial<Record<TopMenu, HTMLButtonElement>>>({});
  const [openMenu, setOpenMenu] = useState<{
    id: TopMenu; x: number; y: number; anchor: HTMLElement; clipboard?: ClipboardTarget;
  } | null>(null);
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

  const fileActions = {
    "file.new": files.newFile,
    "file.newPython": () => files.newFile("python"),
    "file.newCpp": () => files.newFile("cpp"),
    "file.open": desktopWindow ? files.openFile : undefined,
    "file.openFolder": desktopWindow ? files.openFolder : undefined,
    "file.save": desktopWindow ? () => files.saveFile() : undefined,
    "file.saveAs": desktopWindow ? () => files.saveFile(true) : undefined,
  } satisfies CommandHandlers<"window">;

  useLayoutEffect(() => {
    if (!sidebar) return;
    const handlers: CommandHandlers<"window"> = { ...fileActions, "window.openTerminal": openTerminal };
    for (const id of topMenus) handlers[id] = () => menuButtons.current[id]?.click();
    return registerWindowShortcuts(handlers);
  });

  function editorMenuItems(items: EditorMenuCommand[]): MenuEntry[] {
    return items.map((command) => {
      const disabled = !activeEditor || ((command === "undo" || command === "redo") && activeEditor.state.readOnly)
        || command === "undo" && undoDepth(activeEditor.state) === 0
        || command === "redo" && redoDepth(activeEditor.state) === 0
        || command === "rename" && !canRenameVariable(activeEditor.state)
        || command === "formatDocument" && !canFormat(activeEditor)
        || command === "toggleComment" && (activeEditor.state.readOnly ||
          !activeEditor.state.languageDataAt("commentTokens", activeEditor.state.selection.main.from).length)
        || (command === "fold" || command === "foldAll") && !activeEditor.state.field(foldState, false)
        || (command === "unfold" || command === "unfoldAll") && !foldedRanges(activeEditor.state).size
        || command === "cursorsAtLineEnds" && activeEditor.state.selection.ranges.every((range) => range.empty);
      return { command: `editor.${command}`, separated: ["find", "fold", "cursorAbove", "selectNextOccurrence"].includes(command),
        run: disabled ? undefined : () => runEditorMenuCommand(files.activeId, command) };
    });
  }

  function toggleMenu(event: MouseEvent<HTMLButtonElement>, id: TopMenu) {
    const anchor = event.currentTarget;
    const { left, bottom } = anchor.getBoundingClientRect();
    const clipboard = id === "menu.edit" ? focusedClipboardTarget() : undefined;
    setOpenMenu((current) => current?.id === id ? null : { id, x: left, y: bottom, anchor, clipboard });
  }

  function menuEntries(id: TopMenu): MenuEntry[] {
    switch (id) {
      case "menu.file": return [
        ...commandEntries(fileActions, "file.save"),
        { command: "workbench.closeActiveTab", label: t("fileClose"), separated: true, run: closeActiveFile },
        { command: "file.closeFolder", run: files.folder && !files.busy ? files.closeFolder : undefined },
        { command: "window.openTerminal", separated: true, run: openTerminal },
      ];
      case "menu.edit": return [
        ...editorMenuItems(["undo", "redo"]),
        ...commandEntries(clipboardCommands(openMenu?.clipboard ?? editorClipboardTarget(files.activeId)), "editor.cut"),
        ...editorMenuItems(["find", "replace", "rename", "toggleComment", "formatDocument"]),
        ...editorMenuItems(["fold", "unfold", "foldAll", "unfoldAll"]),
      ];
      case "menu.selection": return editorMenuItems(selectionItems);
      case "menu.help": return [
        ...Object.values(helpView.variants).map(({ title, params }) => ({
          id: title, label: t(title), run: () => openWorkspaceTarget({ id: helpView.id, params }),
        })),
        { id: aboutView.id, label: t("helpAbout"), separated: true,
          run: () => openWorkspaceTarget({ id: aboutView.id, params: {} }) },
      ];
    }
  }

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
      <div className="title-bar__brand" data-tauri-drag-region>
        <img src={appIcon} alt="Algorithm Code" width="14" height="14" draggable={false} />
      </div>
      {sidebar && <div className="title-bar__menus" role="menubar" aria-label={t("menuBar")}>
        {topMenus.map((id) => {
          const { titleKey, defaultKey } = commands[id];
          return (
            <button key={id} ref={(button) => { menuButtons.current[id] = button ?? undefined; }}
              type="button" role="menuitem" aria-haspopup="menu" aria-expanded={openMenu?.id === id}
              onMouseDown={(event) => { if (id === "menu.edit") event.preventDefault(); }}
              aria-keyshortcuts={defaultKey} onClick={(event) => toggleMenu(event, id)}>
              {t(titleKey)}
              {locale.startsWith("zh") && <span aria-hidden="true">({defaultKey.slice(-1)})</span>}
            </button>
          );
        })}
      </div>}
      {openMenu && <ContextMenu key={openMenu.id} x={openMenu.x} y={openMenu.y}
        anchor={openMenu.anchor}
        label={t(commands[openMenu.id].titleKey)}
        entries={menuEntries(openMenu.id)} onDismiss={(restoreFocus) => {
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
