import { commandIds, commands, matchesShortcut, type CommandHandlers, type CommandScope } from "./commands";
import { getSettingsSnapshot } from "./settings";

const functionKey = /^F(?:[1-9]|1\d|2[0-4])$/;
const namedKeys = /^(?:Backspace|Delete|Insert|Enter|Escape|Home|End|PageUp|PageDown|Arrow(?:Left|Right|Up|Down)|Tab|ContextMenu)$/;
const punctuation = new Map([
  ["Backquote", "\x60"], ["Minus", "-"], ["Equal", "="], ["BracketLeft", "["], ["BracketRight", "]"],
  ["Backslash", "\\"], ["Semicolon", ";"], ["Quote", "'"], ["Comma", ","], ["Period", "."], ["Slash", "/"],
]);
const localKeyboard = "input, textarea, select, [role=menu], [role=dialog], dialog[open]";
type ScopeHandlers<S extends CommandScope = CommandScope> =
  CommandHandlers<S> | ((origin: EventTarget | null) => CommandHandlers<S> | undefined);
const scopes = new WeakMap<EventTarget, { scope: CommandScope; handlers: ScopeHandlers }>();
const windowShortcuts = new Set<CommandHandlers<"window">>();
type Recorder = { button: HTMLButtonElement; finish: (shortcut?: string) => void };
let recorder: Recorder | undefined;
const browserChords = new Set([
  "D", "F", "G", "H", "J", "L", "N", "O", "P", "R", "S", "T", "U", "W", "0", "+", "=", "-", "TAB",
]);
const shiftedBrowserChords = new Set(["B", "C", "D", "F", "G", "I", "J", "N", "P", "R", "T", "W", "DELETE"]);

function chordFromEvent(event: KeyboardEvent) {
  if (event.isComposing || event.getModifierState("AltGraph")) return undefined;
  const { key, code, ctrlKey, altKey, shiftKey, metaKey } = event;
  const base = /^[a-z0-9]$/i.test(key) ? key.toUpperCase()
    : key === " " ? "Space"
    : functionKey.test(key) || namedKeys.test(key) ? key
    : /^Digit[0-9]$/.test(code) ? code.slice(-1)
    : key.length === 1 && punctuation.has(code) ? code
    : undefined;
  if (!base || (!ctrlKey && !altKey && !metaKey && !functionKey.test(base) && !namedKeys.test(base))) return;

  return [ctrlKey && "Ctrl", altKey && "Alt", shiftKey && "Shift", metaKey && "Meta", base].filter(Boolean).join("+");
}

function recordableShortcut(event: KeyboardEvent) {
  if (event.key === "ContextMenu" || (!event.ctrlKey && !event.altKey && !event.metaKey && !functionKey.test(event.key))) return;
  return chordFromEvent(event);
}

export function formatShortcut(shortcut: string) {
  const parts = shortcut.split("+");
  return parts.map((part) => punctuation.get(part) ?? part).join("+");
}

export function registerShortcutScope<S extends Exclude<CommandScope, "window">>(target: EventTarget, scope: S, handlers: ScopeHandlers<NoInfer<S>>) {
  const registration = { scope, handlers };
  scopes.set(target, registration);
  return () => { if (scopes.get(target) === registration) scopes.delete(target); };
}

export function registerWindowShortcuts(handlers: CommandHandlers<"window">) {
  windowShortcuts.add(handlers);
  return () => { windowShortcuts.delete(handlers); };
}

export function registerShortcutRecorder(button: HTMLButtonElement, finish: Recorder["finish"]) {
  const registration = { button, finish };
  recorder = registration;
  return () => { if (recorder === registration) recorder = undefined; };
}

function captureShortcut(event: KeyboardEvent, { finish }: Recorder) {
  const modified = event.ctrlKey || event.altKey || event.metaKey;
  event.stopPropagation();
  if (!modified && ["Tab", "Enter", " "].includes(event.key)) {
    if (event.repeat) event.preventDefault();
    return;
  }
  event.preventDefault();
  if (event.key === "Escape" && !modified && !event.shiftKey) {
    finish();
    return;
  }
  if (event.repeat) return;
  const shortcut = recordableShortcut(event);
  if (shortcut) finish(shortcut);
}

function dispatchShortcut(event: KeyboardEvent, phase: "focused" | "outer") {
  if (event.defaultPrevented) return;
  const shortcut = chordFromEvent(event);
  if (!shortcut) return;
  const overrides = getSettingsSnapshot().settings?.keybindings;

  const dispatch = (scope: CommandScope, handlers: CommandHandlers) => {
    const command = commandIds.find((id) =>
      commands[id].scope === scope && handlers[id] && matchesShortcut(id, shortcut, overrides));
    if (!command) return false;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat || "repeat" in commands[command]) handlers[command]?.();
    return true;
  };

  for (const target of event.composedPath()) {
    const scopePhase = target instanceof Element ? "focused" : "outer";
    const registration = scopes.get(target);
    if (registration && scopePhase === phase) {
      const { scope, handlers: registered } = registration;
      const handlers = typeof registered === "function" ? registered(event.target) : registered;
      if (handlers && dispatch(scope, handlers)) return;
    }
    if (target instanceof Element && target.matches(localKeyboard)) break;
  }
  // Try window commands after local and workspace commands, even inside inputs and dialogs.
  if (phase === "outer") {
    for (const handlers of windowShortcuts) {
      if (dispatch("window", handlers)) return;
    }
  }
}

function suppressPageShortcuts(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.getModifierState("AltGraph")) return;
  const key = event.key.toUpperCase();
  const modified = event.ctrlKey || event.metaKey;
  const pageShortcut = modified && !event.altKey && (
    browserChords.has(key) || (event.shiftKey && shiftedBrowserChords.has(key))
  );
  const historyShortcut = event.altKey && !modified && ["ARROWLEFT", "ARROWRIGHT", "HOME"].includes(key);
  const focusTraversal = key === "TAB" && !modified && !event.altKey;
  if (pageShortcut || historyShortcut || focusTraversal || functionKey.test(key) || key.startsWith("BROWSER")) {
    event.preventDefault();
  }
}

export function installKeybindings(document: Document) {
  const focused = (event: KeyboardEvent) => {
    if (recorder && event.target instanceof Node && recorder.button.contains(event.target)) {
      captureShortcut(event, recorder);
      return;
    }
    dispatchShortcut(event, "focused");
  };
  const outer = (event: KeyboardEvent) => {
    // Let the focused control handle its built-in keys before trying the outer scopes.
    dispatchShortcut(event, "outer");
    suppressPageShortcuts(event);
  };
  document.addEventListener("keydown", focused, true);
  document.addEventListener("keydown", outer);
  return () => {
    document.removeEventListener("keydown", focused, true);
    document.removeEventListener("keydown", outer);
  };
}
