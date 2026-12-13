import type { Diagnostic } from "@codemirror/lint";
import type { Text } from "@codemirror/state";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Locale } from "../../../../i18n";
import { replaceDiagnosticMessage } from "../../diagnosticReplacements";
import { visibleRange, type LspDiagnostic } from "../../lsp";

export async function checkPython(doc: Text): Promise<LspDiagnostic[] | null> {
  if (!isTauri() || doc.length > 256 * 1024) return null;
  const source = doc.toString();
  if (!source.trim()) return [];
  return invoke<LspDiagnostic[] | null>("python_diagnostics", { source }).catch(() => null);
}

export function pythonDiagnostics(doc: Text, items: LspDiagnostic[], builtins?: ReadonlySet<string>, locale?: Locale): Diagnostic[] {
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
      message: locale ? replaceDiagnosticMessage("python", item, locale, name) : item.message,
      source: item.code === "invalid-syntax" ? item.source : `${item.source} · ${item.code}`,
    });
    if (diagnostics.length >= 64) break;
  }
  return diagnostics;
}
