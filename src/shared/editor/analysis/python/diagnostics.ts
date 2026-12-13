import type { Diagnostic } from "@codemirror/lint";
import type { Text } from "@codemirror/state";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { t } from "../../../../i18n";
import { visibleRange, type LspDiagnostic } from "../../lsp";

export async function checkPython(doc: Text): Promise<LspDiagnostic[] | null> {
  if (!isTauri() || doc.length > 256 * 1024) return null;
  const source = doc.toString();
  if (!source.trim()) return [];
  return invoke<LspDiagnostic[] | null>("python_diagnostics", { source }).catch(() => null);
}

function messageFor({ code, message }: LspDiagnostic, name: string) {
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

export function pythonDiagnostics(doc: Text, items: LspDiagnostic[], builtins?: ReadonlySet<string>, localized = false): Diagnostic[] {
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
      message: localized ? messageFor(item, name) : item.message,
      source: item.code === "invalid-syntax" ? item.source : `${item.source} · ${item.code}`,
    });
    if (diagnostics.length >= 64) break;
  }
  return diagnostics;
}
