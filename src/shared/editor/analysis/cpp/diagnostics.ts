import type { Diagnostic } from "@codemirror/lint";
import type { Text } from "@codemirror/state";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Locale } from "../../../../i18n";
import { replaceDiagnosticMessage } from "../../diagnosticReplacements";
import { visibleRange, type LspDiagnostic } from "../../lsp";

export async function checkCpp(doc: Text, prefix: string): Promise<LspDiagnostic[] | null> {
  if (!isTauri() || doc.length > 256 * 1024) return null;
  const text = doc.toString();
  if (!text.trim()) return [];
  return invoke<LspDiagnostic[] | null>("cpp_diagnostics", { source: prefix + text }).catch(() => null);
}

export function cppDiagnostics(doc: Text, items: LspDiagnostic[], prefix: string, locale?: Locale): Diagnostic[] {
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
      message: locale ? replaceDiagnosticMessage("cpp", item, locale, doc.sliceString(range.from, range.to)) : item.message,
      source: item.source || "clangd",
    });
  }
  return diagnostics;
}
