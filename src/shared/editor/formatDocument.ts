import { isolateHistory } from "@codemirror/commands";
import { diff } from "@codemirror/merge";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import type { CodeLanguage } from "../codeLanguages";
import { cppLanguage, pythonLanguage } from "./syntaxHighlighting";

const pending = new WeakSet<EditorView>();

function languageOf(state: EditorState): CodeLanguage | undefined {
  if (pythonLanguage.isActiveAt(state, 0)) return "python";
  if (cppLanguage.isActiveAt(state, 0)) return "cpp";
}

export function canFormat(view: EditorView) {
  return !view.state.readOnly && !pending.has(view) && !!view.state.doc.length && !!languageOf(view.state);
}

type Formatter = (language: CodeLanguage, source: string) => Promise<string>;
const nativeFormat: Formatter = (language, source) => invoke<string>("format_document", { language, source });

export async function formatDocument(view: EditorView, format: Formatter = nativeFormat) {
  const { doc } = view.state;
  const language = languageOf(view.state);
  if (!language || !canFormat(view)) return;
  const source = doc.toString();
  if (!source.trim()) return;
  const current = () => view.dom.isConnected && view.state.doc === doc && !view.state.readOnly &&
    languageOf(view.state) === language;
  pending.add(view);
  view.focus();
  try {
    const formatted = await format(language, source);
    if (!current() || formatted === source) return;
    // Let CodeMirror map cursors, selections and breakpoints through a single undoable edit.
    const changes = diff(source, formatted, { scanLimit: 2048, timeout: 80 }).map(change => ({
      from: change.fromA, to: change.toA, insert: formatted.slice(change.fromB, change.toB),
    }));
    view.dispatch({ changes, annotations: isolateHistory.of("full"), userEvent: "input.format" });
  } catch (error) {
    if (!current()) return;
    const message = error === "missing"
      ? t(language === "python" ? "editorFormatPythonMissing" : "editorFormatCppMissing")
      : error === "too_large" ? t("editorFormatTooLarge") : t("editorFormatFailed") + "\n" + String(error).slice(0, 500);
    window.alert(message);
  } finally {
    pending.delete(view);
  }
}
