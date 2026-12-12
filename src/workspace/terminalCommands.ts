import type { MessageKey } from "../i18n";
import type { DebugAction } from "../features/problem/localDebug";

// Only these exact names can dispatch editor actions. Input for a running
// program bypasses this table entirely, including whitespace and empty lines.
export const commands = {
  run: { label: "terminalRun" },
  debug: { label: "terminalDebug" },
  continue: { action: "continue" },
  next: { action: "stepOver" },
  step: { action: "stepInto" },
  out: { action: "stepOut" },
  stop: { label: "problemDebugStop" },
  clear: { label: "terminalClear" },
  help: { label: "terminalHelp" },
} as const satisfies Record<string, { label: MessageKey } | { action: DebugAction }>;

export function terminalCommand(line: string) {
  const name = line.trim().toLowerCase();
  return Object.hasOwn(commands, name) ? name as keyof typeof commands : undefined;
}
