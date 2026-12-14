import {
  addCursorAbove, addCursorBelow, defaultKeymap, historyKeymap, redo, selectAll, selectLine, selectParentSyntax,
  redoSelection, toggleComment, toggleTabFocusMode, undo, undoSelection,
} from "@codemirror/commands";
import { searchKeymap, selectNextOccurrence } from "@codemirror/search";
import { foldAll, foldCode, unfoldAll, unfoldCode } from "@codemirror/language";
import type { KeyBinding } from "@codemirror/view";
import type { MessageKey } from "../i18n";
import { columnSelectDown, columnSelectUp, cursorsAtLineEnds, selectAllOccurrences, selectionOnly } from "./editor/multiCursor";

export const scopeLabels = {
  editor: "editor",
  workspace: "workspace",
  navigation: "shortcutNavigationScope",
  window: "shortcutWindowScope",
} as const satisfies Record<string, MessageKey>;
export type CommandScope = keyof typeof scopeLabels;

type CommandDefinition = {
  scope: CommandScope;
  defaultKey?: string;
  repeat?: true;
} & (
  | { configurable: true; titleKey: MessageKey; alternateKey?: never }
  | { configurable?: false; titleKey?: MessageKey; alternateKey?: string }
);

const mac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
const undoCursor = selectionOnly(undoSelection);
const redoCursor = selectionOnly(redoSelection);
export const editorKeymap: KeyBinding[] = [
  ...historyKeymap.map((binding) => {
    if (binding.run === undoSelection) return { ...binding, run: undoCursor };
    if (binding.run === redoSelection) return { ...binding, run: redoCursor };
    return binding;
  }),
  ...searchKeymap.filter(({ run }) => run === selectNextOccurrence),
  { key: "Mod-Shift-l", run: selectAllOccurrences, preventDefault: true },
  { key: "Alt-Shift-i", run: cursorsAtLineEnds, preventDefault: true },
  { key: "Ctrl-Alt-Shift-ArrowUp", run: columnSelectUp, preventDefault: true },
  { key: "Ctrl-Alt-Shift-ArrowDown", run: columnSelectDown, preventDefault: true },
  // The configurable editor shortcut owns comment toggling, including when unbound.
  ...defaultKeymap.filter(({ run }) => run !== toggleTabFocusMode && run !== toggleComment),
  // An unhandled Escape would temporarily put CodeMirror into Tab-to-focus mode.
  { key: "Escape", preventDefault: true },
];

// Look up the shortcut by the same command the menu executes.
export const editorActions = {
  toggleComment, fold: foldCode, unfold: unfoldCode, foldAll, unfoldAll,
  undo, redo, selectAll, selectLine, expandSelection: selectParentSyntax,
  cursorAbove: addCursorAbove, cursorBelow: addCursorBelow, cursorsAtLineEnds, undoSelection: undoCursor,
  columnSelectUp, columnSelectDown, selectNextOccurrence, selectAllOccurrences,
};

function editorKey(action: keyof typeof editorActions) {
  const binding = editorKeymap.find(({ run }) => run === editorActions[action]);
  const key = mac ? binding?.mac ?? binding?.key : binding?.key;
  return key?.split("-").map((part) => part.length === 1 ? part.toUpperCase() : part).join("+");
}

// Configurable command IDs are persisted in user profiles.
export const commands = {
  "file.new": { scope: "window", titleKey: "fileNew", defaultKey: "Ctrl+N", alternateKey: "Meta+N" },
  "file.newPython": { scope: "window", titleKey: "fileNewPython" },
  "file.newCpp": { scope: "window", titleKey: "fileNewCpp" },
  "file.open": { scope: "window", titleKey: "fileOpen", defaultKey: "Ctrl+O", alternateKey: "Meta+O" },
  "file.openFolder": { scope: "window", titleKey: "fileOpenFolder" },
  "file.save": { scope: "window", titleKey: "fileSave", defaultKey: "Ctrl+S", alternateKey: "Meta+S" },
  "file.saveAs": { scope: "window", titleKey: "fileSaveAs", defaultKey: "Ctrl+Shift+S", alternateKey: "Meta+Shift+S" },
  "file.closeFolder": { scope: "window", titleKey: "fileCloseFolder" },
  "menu.file": { scope: "window", titleKey: "files", defaultKey: "Alt+F" },
  "menu.edit": { scope: "window", titleKey: "editMenu", defaultKey: "Alt+E" },
  "menu.selection": { scope: "window", titleKey: "selectionMenu", defaultKey: "Alt+S" },
  "menu.help": { scope: "window", titleKey: "helpMenu", defaultKey: "Alt+H" },
  "editor.undo": { scope: "editor", titleKey: "editorUndo", defaultKey: editorKey("undo") },
  "editor.redo": { scope: "editor", titleKey: "editorRedo", defaultKey: editorKey("redo") },
  "editor.cut": { scope: "editor", titleKey: "editorCut", defaultKey: "Mod+X" },
  "editor.copy": { scope: "editor", titleKey: "editorCopy", defaultKey: "Mod+C" },
  "editor.paste": { scope: "editor", titleKey: "editorPaste", defaultKey: "Mod+V" },
  "editor.selectAll": { scope: "editor", titleKey: "editorSelectAll", defaultKey: editorKey("selectAll") },
  "editor.selectLine": { scope: "editor", titleKey: "editorSelectLine", defaultKey: editorKey("selectLine") },
  "editor.expandSelection": { scope: "editor", titleKey: "editorExpandSelection", defaultKey: editorKey("expandSelection") },
  "editor.cursorAbove": { scope: "editor", titleKey: "editorCursorAbove", defaultKey: editorKey("cursorAbove") },
  "editor.cursorBelow": { scope: "editor", titleKey: "editorCursorBelow", defaultKey: editorKey("cursorBelow") },
  "editor.columnSelectUp": { scope: "editor", titleKey: "editorColumnSelectUp", defaultKey: editorKey("columnSelectUp") },
  "editor.columnSelectDown": { scope: "editor", titleKey: "editorColumnSelectDown", defaultKey: editorKey("columnSelectDown") },
  "editor.cursorsAtLineEnds": { scope: "editor", titleKey: "editorCursorsAtLineEnds", defaultKey: editorKey("cursorsAtLineEnds") },
  "editor.undoSelection": { scope: "editor", titleKey: "editorUndoSelection", defaultKey: editorKey("undoSelection") },
  "editor.selectNextOccurrence": { scope: "editor", titleKey: "editorSelectNextOccurrence", defaultKey: editorKey("selectNextOccurrence") },
  "editor.selectAllOccurrences": { scope: "editor", titleKey: "editorSelectAllOccurrences", defaultKey: editorKey("selectAllOccurrences") },
  "editor.find": { scope: "editor", titleKey: "editorFind", configurable: true, defaultKey: "Ctrl+F" },
  "editor.replace": { scope: "editor", titleKey: "editorReplace", configurable: true, defaultKey: "Ctrl+H" },
  "editor.rename": { scope: "editor", titleKey: "editorRename", configurable: true, defaultKey: "F2" },
  "editor.formatDocument": { scope: "editor", titleKey: "editorFormatDocument", configurable: true, defaultKey: "Alt+Shift+F" },
  "editor.toggleComment": { scope: "editor", titleKey: "editorToggleComment", configurable: true, defaultKey: "Mod+Slash" },
  "editor.fold": { scope: "editor", titleKey: "editorFold", configurable: true, defaultKey: "Ctrl+Shift+BracketLeft" },
  "editor.unfold": { scope: "editor", titleKey: "editorUnfold", configurable: true, defaultKey: "Ctrl+Shift+BracketRight" },
  "editor.foldAll": { scope: "editor", titleKey: "editorFoldAll", configurable: true, defaultKey: "Ctrl+Alt+BracketLeft" },
  "editor.unfoldAll": { scope: "editor", titleKey: "editorUnfoldAll", configurable: true, defaultKey: "Ctrl+Alt+BracketRight" },
  "editor.toggleBreakpoint": { scope: "editor", titleKey: "problemDebugToggleBreakpoint", configurable: true, defaultKey: "F9" },
  "editor.runToCursor": { scope: "editor", titleKey: "problemDebugRunToCursor", configurable: true, defaultKey: "Ctrl+F10" },
  "workbench.toggleSidebar": { scope: "workspace", titleKey: "sidebarToggle", configurable: true, defaultKey: "Mod+B" },
  "workbench.closeActiveTab": { scope: "workspace", titleKey: "closeTab", configurable: true, defaultKey: "Ctrl+F4" },
  "workbench.closeTabsToRight": { scope: "workspace", titleKey: "closeTabsToRight", configurable: true },
  "workbench.closeTabsToLeft": { scope: "workspace", titleKey: "closeTabsToLeft", configurable: true },
  "workbench.closeOtherTabs": { scope: "workspace", titleKey: "closeOtherTabs", configurable: true },
  "workbench.closePaneTabs": { scope: "workspace", titleKey: "closeAllTabs", configurable: true, defaultKey: "Ctrl+K" },
  "window.openTerminal": { scope: "window", titleKey: "executionOpenTerminal", configurable: true, defaultKey: "Ctrl+Backquote" },
  "window.toggleFullscreen": { scope: "window", titleKey: "windowToggleFullscreen", configurable: true, defaultKey: "F11" },
  "tabs.previous": { scope: "navigation", defaultKey: "ArrowLeft", repeat: true },
  "tabs.next": { scope: "navigation", defaultKey: "ArrowRight", repeat: true },
  "tabs.first": { scope: "navigation", defaultKey: "Home" },
  "tabs.last": { scope: "navigation", defaultKey: "End" },
  "navigation.openContextMenu": { scope: "navigation", defaultKey: "Shift+F10", alternateKey: "ContextMenu" },
} as const satisfies Record<string, CommandDefinition>;

type Catalog = typeof commands;
export type CommandId = keyof Catalog;
type CommandsMatching<Definition> = {
  [Id in CommandId]: Catalog[Id] extends Definition ? Id : never
}[CommandId];
export type TitledCommandId = CommandsMatching<{ titleKey: MessageKey }>;
export type ConfigurableCommandId = CommandsMatching<{ configurable: true }>;
export type ShortcutOverrides = Partial<Record<ConfigurableCommandId, string | null>>;
export type CommandHandlers<Scope extends CommandScope = CommandScope> =
  Partial<Record<CommandId, () => void>> &
  Partial<Record<Exclude<CommandId, CommandsMatching<{ scope: Scope }>>, never>>;

export const commandIds = Object.keys(commands) as CommandId[];
export function isConfigurable(id: CommandId): id is ConfigurableCommandId {
  const definition: CommandDefinition = commands[id];
  return definition.configurable === true;
}
export const configurableCommandIds = commandIds.filter(isConfigurable);
export const titledCommandIds = commandIds.filter((id): id is TitledCommandId => "titleKey" in commands[id]);

function platformKey(key: string) {
  if (!key.startsWith("Mod+")) return key;
  return (mac ? "Meta+" : "Ctrl+") + key.slice(4);
}

export function shortcutFor(id: CommandId, overrides?: ShortcutOverrides): string | null {
  const override = isConfigurable(id) ? overrides?.[id] : undefined;
  if (override !== undefined) return override;
  const definition = commands[id];
  return "defaultKey" in definition && definition.defaultKey ? platformKey(definition.defaultKey) : null;
}

export function matchesShortcut(id: CommandId, shortcut: string, overrides?: ShortcutOverrides) {
  const definition = commands[id];
  return shortcutFor(id, overrides) === shortcut ||
    ("alternateKey" in definition && platformKey(definition.alternateKey) === shortcut);
}

export function planShortcutChange(id: ConfigurableCommandId, binding: string | null | undefined, overrides: ShortcutOverrides) {
  const defaultKey = shortcutFor(id);
  const effective = binding === undefined ? defaultKey : binding;
  const keybindings = { ...overrides };
  if (binding === undefined || (binding !== null && binding === defaultKey)) delete keybindings[id];
  else keybindings[id] = effective;

  const conflicts: ConfigurableCommandId[] = [];
  if (effective !== null) {
    for (const other of commandIds) {
      if (other === id || commands[other].scope !== commands[id].scope || !matchesShortcut(other, effective, overrides)) continue;
      if (!isConfigurable(other)) return { reserved: true } as const;
      conflicts.push(other);
      keybindings[other] = null;
    }
  }
  return { reserved: false, conflicts, keybindings } as const;
}
