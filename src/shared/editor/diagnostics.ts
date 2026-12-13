import { linter, type Diagnostic } from "@codemirror/lint";
import { EditorState, StateEffect, StateField, type Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { fallbackLocale, t, type Locale } from "../../i18n";
import type { CodeLanguage } from "../codeLanguages";
import { checkCpp, cppDiagnostics } from "./analysis/cpp/diagnostics";
import { checkPython, pythonDiagnostics } from "./analysis/python/diagnostics";
import { syntaxDiagnostics } from "./languageSupport";

interface DiagnosticOptions {
  environment?: { pythonBuiltins: ReadonlySet<string>; cppPrefix: string };
  locale?: Locale;
}

export const setDiagnosticOptions = StateEffect.define<DiagnosticOptions>();
const diagnosticOptions = StateField.define<DiagnosticOptions>({
  create: () => ({}),
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setDiagnosticOptions)) return effect.value;
    return value;
  },
});

function localSyntax(view: EditorView): Diagnostic[] {
  const language = view.state.field(diagnosticOptions).locale ?? fallbackLocale;
  return syntaxDiagnostics(view.state, t("problemEditorSyntaxError", undefined, language))
    .map((item) => ({ ...item, severity: "error" }));
}

export function pythonLintSource() {
  // Keep one request per editor in flight. A mode change can reuse the same
  // immutable document, even if the original check is still running.
  let last: { doc: Text; result: ReturnType<typeof checkPython> } | undefined;
  return async (view: EditorView): Promise<Diagnostic[]> => {
    const { doc } = view.state;
    if (last && last.doc !== doc) await last.result;
    if (view.state.doc !== doc) return [];
    if (last?.doc !== doc) last = { doc, result: checkPython(doc) };
    const items = await last.result;
    if (view.state.doc !== doc) return [];
    if (items === null) return localSyntax(view);
    const { environment, locale } = view.state.field(diagnosticOptions);
    return pythonDiagnostics(doc, items, environment?.pythonBuiltins, !!locale);
  };
}

export function cppLintSource() {
  let last: { doc: Text; prefix: string; result: ReturnType<typeof checkCpp> } | undefined;
  return async (view: EditorView): Promise<Diagnostic[]> => {
    const { doc } = view.state;
    if (last) await last.result;
    while (view.state.doc === doc) {
      const prefix = view.state.field(diagnosticOptions).environment?.cppPrefix ?? "";
      if (last?.doc !== doc || last.prefix !== prefix) last = { doc, prefix, result: checkCpp(doc, prefix) };
      const items = await last.result;
      if (view.state.doc !== doc) return [];
      const { environment, locale } = view.state.field(diagnosticOptions);
      if ((environment?.cppPrefix ?? "") !== prefix) continue;
      return items === null ? localSyntax(view) : cppDiagnostics(doc, items, prefix, !!locale);
    }
    return [];
  };
}

export function codeDiagnostics(language?: CodeLanguage) {
  const phrases = EditorState.phrases.of({
    "Diagnostics": t("editorDiagnostics"), "No diagnostics": t("editorNoDiagnostics"), "close": t("close"),
  });
  if (!language) return [];
  return [phrases, diagnosticOptions, linter(language === "python" ? pythonLintSource() : cppLintSource(), {
    delay: language === "python" ? 350 : 550,
    needsRefresh: ({ startState, state }) => startState.field(diagnosticOptions) !== state.field(diagnosticOptions),
  })];
}
