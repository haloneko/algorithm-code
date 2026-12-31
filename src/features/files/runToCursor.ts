import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { canLoadDebugVariables, isExceptionStop, type LocalDebug } from "../problem/localDebug";

export function cursorTarget(state: EditorState, debug: LocalDebug, breakpoints: readonly number[],
  pos = state.selection.main.head) {
  if (!canLoadDebugVariables(debug) || debug.readingVariables || isExceptionStop(debug)) return;
  const line = state.doc.lineAt(pos);
  // Keep the backend's 256-breakpoint limit, including the one-shot target.
  if (breakpoints.length >= 256 && !breakpoints.includes(line.number)) return;
  const code = line.text.trim();
  if (!code || code.startsWith(debug.language === "python" ? "#" : "//")) return;
  const first = line.from + line.text.search(/\S/);
  const token = syntaxTree(state).resolveInner(first, 1);
  if (token.name === "BlockComment" && token.to >= first + code.length) return;
  return line.number;
}
