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

type CommandName = keyof typeof commands;
export const commandNames = Object.keys(commands) as CommandName[];

export function terminalCommand(line: string) {
  const name = line.trim().toLowerCase();
  return Object.hasOwn(commands, name) ? name as CommandName : undefined;
}

export function terminalCompletion(line: string, context: { canRun: boolean; paused: boolean; canStep: boolean },
  previous?: string) {
  const prefix = line.trimStart().toLowerCase();
  const matches = commandNames.filter(name => {
    if (!name.startsWith(prefix)) return false;
    if (name === "run" || name === "debug") return context.canRun;
    if (name === "stop" || name === "continue") return context.paused;
    return !("action" in commands[name]) || context.canStep;
  });
  if (!matches.length) return { value: line, matches };

  // Only a second Tab on the same ambiguous prefix lists the candidates.
  let common: string = matches[0];
  for (const name of matches.slice(1)) {
    while (!name.startsWith(common)) common = common.slice(0, -1);
  }
  const value = line.slice(0, line.length - prefix.length) + common;
  return { value, matches: matches.length > 1 && previous === line ? matches : [] };
}
