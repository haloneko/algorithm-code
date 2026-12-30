import assert from "node:assert/strict";
import { test } from "node:test";
import { history, undoDepth } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { loadModules } from "./loadModules.mjs";

const [{ cleanFiles, applyFileChanges, updateDocumentText }, { refreshEditor }, { breakpointLines, setBreakpointLines }] =
  await loadModules("/src/shared/fileRefresh.ts", "/src/shared/editor/documentChanges.ts",
    "/src/shared/ui/codeEditorDebug.ts");

function doc(id) {
  const file = { name: id, path: "/work/" + id, content: "old", version: "1" };
  return { id, file, text: file.content, saved: file.content, draftLanguage: "python" };
}
const changed = doc => ({ ...doc.file, content: "new", version: "2" });

test("Only clean, file-backed tabs refresh, including background tabs", () => {
  const a = doc("a"), b = doc("b"), dirty = { ...doc("dirty"), text: "typing" };
  const documents = { a, b, dirty, draft: { id: "draft", text: "", saved: "" } };
  assert.deepEqual(cleanFiles(documents), [a.file, b.file]);
  const next = applyFileChanges(documents, documents, [changed(b), changed(dirty)]);
  assert.equal(next.a, a);
  assert.equal(next.dirty, dirty);
  assert.equal(next.draft, documents.draft);
  assert.deepEqual(next.b, { ...b, file: changed(b), text: "new", textVersion: 1, saved: "new" });
  assert.equal(applyFileChanges(next, next, [changed(b)]), next);
});

test("Typing and undo invalidate the original sample location even when the text matches again", () => {
  const original = doc("a");
  const edited = updateDocumentText(original, original.text + "\n");
  const undone = updateDocumentText(edited, original.text);
  assert.equal(edited.textVersion, 1);
  assert.equal(undone.textVersion, 2);
  assert.equal(undone.text, original.text);
  assert.equal(updateDocumentText(undone, undone.text), undone);
});

test("Pending disk reads cannot overwrite typing, saves, moves, or reopened documents", () => {
  const a = doc("a");
  for (const current of [
    { a: { ...a, text: "typing" } },
    { a: { ...a, file: changed(a), text: "saved", saved: "saved" } },
    { a: { ...a, file: { ...a.file, path: "/moved" } } },
    { b: { ...a, id: "b" } },
    {},
  ]) {
    assert.equal(applyFileChanges({ a }, current, [changed(a)]), current);
  }
});

test("External edits map selections and breakpoints without adding to undo history", () => {
  const view = {
    state: EditorState.create({ doc: "a\r\nprint(1)", extensions: [history(), breakpointLines] }),
    dispatch(spec) {
      const tr = this.state.update(spec);
      assert.equal(tr.annotation(Transaction.remote), true);
      this.state = tr.state;
    },
  };
  view.state = view.state.update({ selection: { anchor: 2, head: 7 }, effects: setBreakpointLines.of([2]) }).state;
  refreshEditor(view, "# header\r\na\r\nprint(1)");
  const { from, to } = view.state.selection.main;
  assert.equal(view.state.sliceDoc(from, to), "print");
  assert.deepEqual(view.state.field(breakpointLines), [3]);
  assert.equal(undoDepth(view.state), 0);
  const before = view.state;
  refreshEditor(view, "# header\na\nprint(1)");
  assert.equal(view.state, before);
  refreshEditor(view, "");
  assert.equal(view.state.doc.length, 0);
});
