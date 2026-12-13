import type { Diagnostic } from "@codemirror/lint";
import { findClusterBreak, type Text } from "@codemirror/state";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { t } from "../../../../i18n";

interface Position {
  line: number;
  character: number;
}

export interface PythonDiagnostic {
  range: { start: Position; end: Position };
  code: string;
  severity: number;
  message: string;
  source: string;
}

export async function checkPython(doc: Text): Promise<PythonDiagnostic[] | null> {
  if (!isTauri() || doc.length > 256 * 1024) return null;
  const source = doc.toString();
  if (!source.trim()) return [];
  return invoke<PythonDiagnostic[] | null>("python_diagnostics", { source }).catch(() => null);
}

function messageFor({ code, message }: PythonDiagnostic, name: string) {
  if (code === "F821") return t("pythonUndefinedName", { name });
  if (code === "F823") return t("pythonUnboundLocal", { name });
  if (code === "F701" || code === "F702" || /'(break|continue)' (outside|not properly)/.test(message)) {
    return t("pythonOutsideLoop", { keyword: code === "F701" || message.includes("break") ? "break" : "continue" });
  }
  if (code === "F706" || message.includes("'return' outside function")) return t("pythonOutsideFunction");
  if (code !== "invalid-syntax") return message;

  if (/^expected [`']:[`'](, found newline|$)/i.test(message)) return t("pythonMissingColon");
  if (/^expected an indented block/i.test(message)) return t("pythonMissingIndent");
  if (/^unexpected indent/i.test(message)) return t("pythonUnexpectedIndent");
  if (message === "Expected an expression") return t("pythonMissingExpression");
  if (message === "unexpected EOF while parsing" || message.endsWith("was never closed")) return t("pythonUnexpectedEnd");
  if (message === "invalid syntax") return t("problemEditorSyntaxError");
  return message;
}

function offset(doc: Text, { line, character }: Position) {
  if (line >= doc.lines) return doc.length;
  const row = doc.line(Math.max(0, line) + 1);
  return row.from + Math.min(row.length, Math.max(0, character));
}

function visibleRange(doc: Text, { start, end }: PythonDiagnostic["range"]) {
  const from = offset(doc, start);
  const to = offset(doc, end);
  if (to > from && doc.sliceString(from, to).trim()) return { from, to };

  // A missing token often points at a newline or EOF. Underline the nearest
  // visible character instead of rendering an empty marker on the next line.
  let row = doc.lineAt(from);
  if (from < row.to && row.text.slice(from - row.from).trim()) {
    const index = from - row.from + row.text.slice(from - row.from).search(/\S/);
    return { from: row.from + index, to: row.from + findClusterBreak(row.text, index) };
  }
  while (row.number > 1 && !row.text.trim()) row = doc.line(row.number - 1);
  const index = row.text.trimEnd().length;
  return { from: row.from + findClusterBreak(row.text, index, false), to: row.from + index };
}

export function pythonDiagnostics(doc: Text, items: PythonDiagnostic[], builtins?: ReadonlySet<string>): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const item of items) {
    const { from, to } = visibleRange(doc, item.range);
    const name = doc.sliceString(from, to);
    if (item.code === "F821" && builtins?.has(name)) continue;
    // Ruff also reports invalid control flow as warnings. Reserve amber for
    // expressions that can actually run, such as an always-true tuple condition.
    const warning = item.severity === 2 && ["F631", "F632", "F634"].includes(item.code);
    diagnostics.push({
      from, to, severity: warning ? "warning" : "error",
      message: messageFor(item, name),
      source: item.code === "invalid-syntax" ? item.source : `${item.source} · ${item.code}`,
    });
    if (diagnostics.length >= 64) break;
  }
  return diagnostics;
}
