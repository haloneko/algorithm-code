import { editorActions } from "../../shared/commands";
import type { EditorView } from "@codemirror/view";
import { t } from "../../i18n";
import { showEditorSearch } from "../../shared/ui/codeEditorSearch";

export type EditorMenuCommand = keyof typeof editorActions | "cut" | "copy" | "paste" | "find" | "replace";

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

// Reuse CodeMirror's selection ordering, line-wise copy and per-cursor paste.
function editorClipboard(view: EditorView, action: "copy" | "cut" | "paste", text?: string) {
  const clipboardData = new DataTransfer();
  if (text !== undefined) clipboardData.setData("text/plain", text);
  const event = new ClipboardEvent(action, { clipboardData, bubbles: true, cancelable: true });
  view.contentDOM.dispatchEvent(event);
  if (!event.defaultPrevented) throw new Error("Unhandled clipboard event");
  return clipboardData.getData("text/plain");
}

export async function runEditorMenuCommand(documentId: string, command: EditorMenuCommand) {
  const view = menuEditor(documentId);
  if (!view) return;
  const readOnly = view.state.readOnly;
  if (command === "find" || command === "replace") {
    showEditorSearch(view, command === "replace");
    return;
  }
  if (command === "copy" || command === "cut" || command === "paste") {
    if (command !== "copy" && readOnly) return;
    view.focus();
    const { doc, selection } = view.state;
    if (command === "cut" && selection.ranges.every((range) => range.empty)) return;
    const canEdit = () => menuEditor(documentId) === view && !view.state.readOnly &&
      view.state.doc === doc && view.state.selection.eq(selection);
    try {
      if (command === "paste") {
        const text = await navigator.clipboard.readText();
        if (canEdit()) editorClipboard(view, "paste", text);
      } else {
        await navigator.clipboard.writeText(editorClipboard(view, "copy"));
        if (command === "cut" && canEdit()) editorClipboard(view, "cut");
      }
    } catch {
      window.alert(t("editorClipboardUnavailable"));
    }
    return;
  }
  if ((command === "undo" || command === "redo") && readOnly) return;
  editorActions[command](view);
  view.focus();
}
