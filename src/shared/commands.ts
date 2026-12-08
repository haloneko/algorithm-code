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

// Configurable command IDs are persisted in user profiles.
export const commands = {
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
function isConfigurable(id: CommandId): id is ConfigurableCommandId {
  const definition: CommandDefinition = commands[id];
  return definition.configurable === true;
}
export const configurableCommandIds = commandIds.filter(isConfigurable);

function platformKey(key: string) {
  if (!key.startsWith("Mod+")) return key;
  const mac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
  return (mac ? "Meta+" : "Ctrl+") + key.slice(4);
}

export function shortcutFor(id: CommandId, overrides?: ShortcutOverrides): string | null {
  const override = isConfigurable(id) ? overrides?.[id] : undefined;
  if (override !== undefined) return override;
  const definition = commands[id];
  return "defaultKey" in definition ? platformKey(definition.defaultKey) : null;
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
