import { linter, type Diagnostic } from "@codemirror/lint";
import { EditorState, StateEffect, StateField, type Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { t } from "../../i18n";
import type { CodeLanguage } from "../codeLanguages";
import { checkPython, pythonDiagnostics } from "./analysis/python/diagnostics";
import { syntaxDiagnostics } from "./languageSupport";

type Builtins = ReadonlySet<string> | undefined;
export const setPythonBuiltins = StateEffect.define<Builtins>();
const pythonBuiltins = StateField.define<Builtins>({
  create: () => undefined,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setPythonBuiltins)) return effect.value;
    return value;
  },
});

function localSyntax(view: EditorView) {
  return syntaxDiagnostics(view.state, t("problemEditorSyntaxError"));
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
    if (items === null) return localSyntax(view).map((item) => ({ ...item, severity: "error" }));
    return pythonDiagnostics(doc, items, view.state.field(pythonBuiltins));
  };
}

export function codeDiagnostics(language?: CodeLanguage) {
  const phrases = EditorState.phrases.of({
    "Diagnostics": t("editorDiagnostics"), "No diagnostics": t("editorNoDiagnostics"), "close": t("close"),
  });
  if (language === "python") return [
    phrases, pythonBuiltins, linter(pythonLintSource(), {
      delay: 350,
      needsRefresh: ({ startState, state }) => startState.field(pythonBuiltins) !== state.field(pythonBuiltins),
    }),
  ];
  return language === "cpp" ? [phrases, linter(localSyntax, { delay: 350 })] : [];
}
