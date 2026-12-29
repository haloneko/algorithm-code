import { linter, type Diagnostic } from "@codemirror/lint";
import { EditorState, type Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { fallbackLocale, t, type Locale } from "../../i18n";
import type { CodeLanguage } from "../codeLanguages";
import { checkCpp, cppDiagnostics } from "./analysis/cpp/diagnostics";
import { checkPython, pythonDiagnostics } from "./analysis/python/diagnostics";
import { analyzePythonMethods } from "./analysis/python/methodDiagnostics";
import { diagnosticOptions } from "./diagnosticOptions";
import { syntaxDiagnostics } from "./languageSupport";

export { setDiagnosticOptions } from "./diagnosticOptions";

function localSyntax(view: EditorView): Diagnostic[] {
  const language = view.state.field(diagnosticOptions).locale ?? fallbackLocale;
  return syntaxDiagnostics(view.state, t("problemEditorSyntaxError", undefined, language))
    .map((item) => ({ ...item, severity: "error" }));
}

export function pythonLintSource() {
  // Keep one request per editor in flight. A mode change can reuse the same
  // immutable document, even if the original check is still running.
  let last: { doc: Text; locale?: Locale; result: ReturnType<typeof checkPython> } | undefined;
  return async (view: EditorView): Promise<Diagnostic[]> => {
    const { doc } = view.state;
    const previous = last ? await last.result : null;
    if (view.state.doc !== doc) return [];
    const { locale } = view.state.field(diagnosticOptions);
    // Only Pyright translates on the server. Local checks can reuse their results.
    if (last?.doc !== doc || (last.locale !== locale && previous?.some(item => item.source === "Pyright"))) {
      last = { doc, locale, result: checkPython(doc, locale) };
    }
    const items = await last.result;
    if (view.state.doc !== doc || view.state.field(diagnosticOptions).locale !== locale) return [];
    const { environment } = view.state.field(diagnosticOptions);
    const analysis = analyzePythonMethods(view.state, locale);
    const diagnostics = items === null ? localSyntax(view)
      : pythonDiagnostics(doc, items, environment?.pythonBuiltins, locale, analysis.listValues, analysis.listWrites);
    if (diagnostics.length >= 64) return diagnostics;
    const methods = analysis.diagnostics
      .filter(method => !diagnostics.some(d => d.from < method.to && method.from < d.to));
    return diagnostics.concat(methods).sort((a, b) => a.from - b.from).slice(0, 64);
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
      return items === null ? localSyntax(view) : cppDiagnostics(doc, items, prefix, locale);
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
