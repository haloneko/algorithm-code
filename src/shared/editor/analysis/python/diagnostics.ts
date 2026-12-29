import type { Diagnostic } from "@codemirror/lint";
import type { Text } from "@codemirror/state";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Locale } from "../../../../i18n";
import { replaceDiagnosticMessage } from "../../diagnosticReplacements";
import { visibleRange, type LspDiagnostic } from "../../lsp";

export async function checkPython(doc: Text, locale?: Locale): Promise<LspDiagnostic[] | null> {
  if (!isTauri() || doc.length > 256 * 1024) return null;
  const source = doc.toString();
  if (!source.trim()) return [];
  return invoke<LspDiagnostic[] | null>("python_diagnostics", { source, locale: locale ?? "en" }).catch(() => null);
}

export function pythonDiagnostics(doc: Text, items: LspDiagnostic[], builtins?: ReadonlySet<string>, locale?: Locale,
  listValues?: ReadonlyMap<number, number>, listWrites?: ReadonlyMap<number, number>): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  // Pyright puts both diagnostics on the subscript. Drop the overload error
  // only when the same target also has a None placeholder value mismatch.
  const placeholderErrors = new Set<number>();
  const valueErrors = new Set<LspDiagnostic>();
  if (listWrites?.size) {
    for (const item of items) {
      if (item.code !== "reportArgumentType" || !item.message.includes("__setitem__") ||
          !/["“「]value["”」]/.test(item.message) || !/["“「]None["”」]/.test(item.message)) continue;
      const { from, to } = visibleRange(doc, item.range);
      if (listWrites.get(from) === to) {
        placeholderErrors.add(from);
        valueErrors.add(item);
      }
    }
  }
  for (const item of items) {
    const { from, to } = visibleRange(doc, item.range);
    if (valueErrors.has(item)) continue;
    if (item.code === "reportCallIssue" && placeholderErrors.has(from) && listWrites?.get(from) === to &&
        item.message.includes("__setitem__")) continue;
    if (item.code === "reportArgumentType" && listValues?.get(from) === to) continue;
    const name = doc.sliceString(from, to);
    if ((item.code === "F821" || item.code === "reportUndefinedVariable") && builtins?.has(name)) continue;
    diagnostics.push({
      from, to, severity: item.severity === 2 ? "warning" : "error",
      message: locale ? replaceDiagnosticMessage("python", item, locale, name) : item.message,
      source: !item.code || item.code === "invalid-syntax" ? item.source : `${item.source} · ${item.code}`,
    });
    if (diagnostics.length >= 64) break;
  }
  return diagnostics;
}
