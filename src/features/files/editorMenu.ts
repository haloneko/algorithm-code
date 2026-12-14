import { editorActions } from "../../shared/commands";
import { formatDocument } from "../../shared/editor/formatDocument";
import { renameVariable } from "../../shared/editor/variableTools";
import { registerShortcutScope } from "../../shared/keybindings";
import type { EditorView } from "@codemirror/view";
import type { ClipboardTarget } from "../../shared/ClipboardMenu";
import { showEditorSearch } from "../../shared/ui/codeEditorSearch";

export type EditorMenuCommand = keyof typeof editorActions | "find" | "replace" | "rename" | "formatDocument";

const editors = new Map<string, EditorView>();

export function registerMenuEditor(documentId: string, view: EditorView, runToCursor: () => void) {
  editors.set(documentId, view);
  const unregister = registerShortcutScope(view.scrollDOM, "editor", {
    "editor.rename": () => renameVariable(view),
    "editor.formatDocument": () => void formatDocument(view),
    "editor.toggleComment": () => editorActions.toggleComment(view),
    "editor.fold": () => editorActions.fold(view),
    "editor.unfold": () => editorActions.unfold(view),
    "editor.foldAll": () => editorActions.foldAll(view),
    "editor.unfoldAll": () => editorActions.unfoldAll(view),
    "editor.runToCursor": runToCursor,
  });
  return () => {
    unregister();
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

export function editorClipboardTarget(documentId: string): ClipboardTarget | undefined {
  const view = menuEditor(documentId);
  if (!view) return;
  const { doc, selection, readOnly } = view.state;
  const canEdit = () => menuEditor(documentId) === view && !view.state.readOnly &&
    view.state.doc === doc && view.state.selection.eq(selection);
  return {
    focus: () => view.focus(),
    copy: () => editorClipboard(view, "copy"),
    removeSelection: readOnly || selection.ranges.every((range) => range.empty) ? undefined : () => {
      if (canEdit()) editorClipboard(view, "cut");
    },
    paste: readOnly ? undefined : (text) => {
      if (canEdit()) editorClipboard(view, "paste", text);
    },
  };
}

export function runEditorMenuCommand(documentId: string, command: EditorMenuCommand) {
  const view = menuEditor(documentId);
  if (!view) return;
  const readOnly = view.state.readOnly;
  if (command === "formatDocument") {
    void formatDocument(view);
    return;
  }
  if (command === "rename") {
    renameVariable(view);
    return;
  }
  if (command === "find" || command === "replace") {
    showEditorSearch(view, command === "replace");
    return;
  }
  if ((command === "undo" || command === "redo") && readOnly) return;
  editorActions[command](view);
  view.focus();
}
