import assert from "node:assert/strict";
import { test } from "node:test";
import { history, undo } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import { overwriteText } from "../src/shared/editor/overtype.ts";

function type(doc, ranges, text) {
  const state = EditorState.create({
    doc, selection: EditorSelection.create(ranges),
    extensions: [EditorState.allowMultipleSelections.of(true), history()],
  });
  return state.update({ ...overwriteText(state, text), userEvent: "input.type" }).state;
}

test("Overtype respects graphemes and never consumes a newline", () => {
  const { cursor } = EditorSelection;
  assert.equal(type("a😀e\u0301b", [cursor(1)], "中x").doc.toString(), "a中xb");
  assert.equal(type("ab\ncd", [cursor(1)], "xyz").doc.toString(), "axyz\ncd");
  assert.equal(type("ab\ncd", [cursor(2)], "x").doc.toString(), "abx\ncd");
  assert.equal(type("ab", [cursor(2)], "😀").selection.main.head, 4);
});

test("Overtype replaces selections and independent cursors in a single undo step", () => {
  const { cursor, range } = EditorSelection;
  const doc = "abc\n1234\nxyz";
  const state = type(doc, [cursor(1), range(4, 7), cursor(10)], "Q");
  assert.equal(state.doc.toString(), "aQc\nQ4\nxQz");
  assert.deepEqual(state.selection.ranges.map(r => r.head), [2, 5, 9]);
  let restored;
  assert.ok(undo({ state, dispatch: tr => { restored = tr.state; } }));
  assert.equal(restored.doc.toString(), doc);
});
