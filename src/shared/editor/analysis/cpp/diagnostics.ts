import type { Diagnostic } from "@codemirror/lint";
import type { Text } from "@codemirror/state";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { t } from "../../../../i18n";
import { visibleRange, type LspDiagnostic } from "../../lsp";

function messageFor(message: string) {
  const unknown = /(?:use of undeclared identifier ['‘](.+?)['’]|['‘](.+?)['’] was not declared in this scope)/i.exec(message);
  if (unknown) {
    const suggestion = /did you mean ['‘](.+?)['’]/i.exec(message);
    const name = unknown[1] ?? unknown[2];
    return suggestion ? t("cppSuggestedName", { name, suggestion: suggestion[1] }) : t("cppUndefinedName", { name });
  }
  if (/^expected ['‘];['’]/i.test(message)) return t("cppMissingSemicolon");
  return message;
}

export async function checkCpp(doc: Text, prefix: string): Promise<Diagnostic[] | null> {
  if (!isTauri() || doc.length > 256 * 1024) return null;
  const text = doc.toString();
  if (!text.trim()) return [];
  const items = await invoke<LspDiagnostic[] | null>("cpp_diagnostics", { source: prefix + text }).catch(() => null);
  if (!items) return null;

  const skip = prefix.split("\n").length - 1;
  const diagnostics: Diagnostic[] = [];
  for (const item of items) {
    const { start, end } = item.range;
    if (start.line < skip || start.line >= skip + doc.lines) continue;
    const range = visibleRange(doc, {
      start: { ...start, line: start.line - skip },
      end: { ...end, line: end.line - skip },
    });
    diagnostics.push({
      ...range, severity: item.severity === 1 ? "error" : "warning",
      message: messageFor(item.message), source: item.source || "clangd",
    });
  }
  return diagnostics;
}
