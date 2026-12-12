import {
  addCursorAbove, addCursorBelow, defaultKeymap, historyKeymap, redo, selectAll, selectLine, selectParentSyntax, undo,
} from "@codemirror/commands";
import type { MessageKey } from "../i18n";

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
const editorKeymap = [...historyKeymap, ...defaultKeymap];

// Look up the shortcut by the same command the menu executes.
export const editorActions = {
  undo, redo, selectAll, selectLine, expandSelection: selectParentSyntax,
  cursorAbove: addCursorAbove, cursorBelow: addCursorBelow,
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
  "editor.find": { scope: "editor", titleKey: "editorFind", configurable: true, defaultKey: "Ctrl+F" },
  "editor.replace": { scope: "editor", titleKey: "editorReplace", configurable: true, defaultKey: "Ctrl+H" },
  "editor.toggleBreakpoint": { scope: "editor", titleKey: "problemDebugToggleBreakpoint", configurable: true, defaultKey: "F9" },
  "workbench.toggleSidebar": { scope: "workspace", titleKey: "sidebarToggle", configurable: true, defaultKey: "Mod+B" },
  "workbench.closeActiveTab": { scope: "workspace", titleKey: "closeTab", configurable: true, defaultKey: "Ctrl+F4" },
  "workbench.closeTabsToRight": { scope: "workspace", titleKey: "closeTabsToRight", configurable: true },
  "workbench.closeTabsToLeft": { scope: "workspace", titleKey: "closeTabsToLeft", configurable: true },
  "workbench.closeOtherTabs": { scope: "workspace", titleKey: "closeOtherTabs", configurable: true },
  "workbench.closePaneTabs": { scope: "workspace", titleKey: "closeAllTabs", configurable: true, defaultKey: "Ctrl+K" },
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
