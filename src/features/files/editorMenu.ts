import { addCursorAbove, addCursorBelow, redo, selectAll, selectLine, selectParentSyntax, undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { t } from "../../i18n";
import { showEditorSearch } from "../../shared/ui/codeEditorSearch";

export type EditorMenuCommand = "undo" | "redo" | "cut" | "copy" | "paste" | "find" | "replace"
  | "selectAll" | "selectLine" | "expandSelection" | "cursorAbove" | "cursorBelow";

const editors = new Map<string, EditorView>();

export function registerMenuEditor(documentId: string, view: EditorView) {
  editors.set(documentId, view);
  return () => {
    if (editors.get(documentId) === view) editors.delete(documentId);
  };
}

export function menuEditor(documentId: string) {
  return editors.get(documentId);
}

export async function runEditorMenuCommand(documentId: string, command: EditorMenuCommand) {
  const view = menuEditor(documentId);
  if (!view) return;
  const readOnly = view.state.readOnly;
  if (command === "find" || command === "replace") {
    showEditorSearch(view, command === "replace");
    return;
  }
  if (command === "copy" || command === "cut") {
    const { from, to, empty, head } = view.state.selection.main;
    if (command === "cut" && (readOnly || empty)) return;
    const text = empty ? view.state.doc.lineAt(head).text : view.state.sliceDoc(from, to);
    try {
      await navigator.clipboard.writeText(text);
      if (command === "cut") view.dispatch({ changes: { from, to, insert: "" },
        selection: { anchor: from }, userEvent: "delete.cut" });
    } catch {
      window.alert(t("editorClipboardUnavailable"));
    }
    view.focus();
    return;
  }
  if (command === "paste") {
    if (readOnly) return;
    try {
      const text = await navigator.clipboard.readText();
      view.dispatch({ ...view.state.replaceSelection(text), userEvent: "input.paste" });
    } catch {
      window.alert(t("editorClipboardUnavailable"));
    }
    view.focus();
    return;
  }
  const actions = { undo, redo, selectAll, selectLine, expandSelection: selectParentSyntax,
    cursorAbove: addCursorAbove, cursorBelow: addCursorBelow };
  if ((command === "undo" || command === "redo") && readOnly) return;
  actions[command](view);
  view.focus();
}
