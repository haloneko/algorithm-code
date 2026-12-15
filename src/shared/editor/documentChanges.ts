import { diff } from "@codemirror/merge";
import { Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

// Let CodeMirror map cursors, selections and breakpoints through the changed ranges.
export function documentChanges(source: string, target: string) {
  return diff(source, target, { scanLimit: 2048, timeout: 80 }).map(change => ({
    from: change.fromA, to: change.toA, insert: target.slice(change.fromB, change.toB),
  }));
}

export function refreshEditor(view: EditorView, content: string) {
  const source = view.state.doc.toString();
  const target = view.state.toText(content).toString();
  if (source === target) return;
  view.dispatch({
    changes: documentChanges(source, target),
    annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
  });
}
