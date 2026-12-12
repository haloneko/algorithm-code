import assert from "node:assert/strict";
import { test } from "node:test";
import { history, simplifySelection, undo, undoSelection } from "@codemirror/commands";
import { selectNextOccurrence } from "@codemirror/search";
import { EditorSelection, EditorState } from "@codemirror/state";
import {
  columnSelectDown, columnSelectUp, cursorsAtLineEnds, multiCursor, selectAllOccurrences, selectionOnly,
} from "../src/shared/editor/multiCursor.ts";

function editor(doc, selection) {
  const target = {
    state: EditorState.create({ doc, selection, extensions: [multiCursor, history()] }),
    dispatch(transaction) { target.state = transaction.state; },
  };
  return target;
}

test("Keyboard column selection grows, shrinks and crosses the starting line without wrapping", () => {
  const view = editor("aaa\nbbb\nccc\nddd", { anchor: 5 });
  const heads = () => view.state.selection.ranges.map((r) => r.head);
  columnSelectDown(view);
  columnSelectDown(view);
  assert.deepEqual(heads(), [5, 9, 13]);
  assert.equal(view.state.selection.main.head, 13);
  assert.equal(columnSelectDown(view), false);
  columnSelectUp(view);
  assert.deepEqual(heads(), [5, 9]);
  columnSelectUp(view);
  assert.deepEqual(heads(), [5]);
  columnSelectUp(view);
  assert.deepEqual(heads(), [1, 5]);
  assert.equal(view.state.selection.main.head, 1);
  assert.equal(columnSelectUp(view), false);
  selectionOnly(undoSelection)(view);
  assert.deepEqual(heads(), [5]);
});

test("Keyboard columns survive short lines, tabs and cursor undo, and reset on ordinary movement", () => {
  const view = editor("abcd\nx\n\n\tend\n123456", { anchor: 4 });
  columnSelectDown(view);
  columnSelectDown(view);
  columnSelectDown(view);
  selectionOnly(undoSelection)(view);
  columnSelectDown(view);
  columnSelectDown(view);
  view.dispatch(view.state.update(view.state.replaceSelection("!")));
  assert.equal(view.state.doc.toString(), "abcd!\nx!\n!\n\t!end\n1234!56");
  columnSelectUp(view);
  assert.equal(view.state.selection.ranges.length, 2);
  view.dispatch(view.state.update({ selection: { anchor: 0 } }));
  columnSelectDown(view);
  assert.deepEqual(view.state.selection.ranges.map((r) => r.head), [0, 6]);
});

test("Keyboard column selection preserves backwards ranges and skips rows outside the rectangle", () => {
  const view = editor("hello\nx\nworld", { anchor: 5, head: 2 });
  columnSelectDown(view);
  columnSelectDown(view);
  assert.deepEqual(view.state.selection.ranges.map((r) => [r.anchor, r.head]), [[5, 2], [13, 10]]);
  view.dispatch(view.state.update(view.state.replaceSelection("!")));
  assert.equal(view.state.doc.toString(), "he!\nx\nwo!");
});

test("Select all matches continues Ctrl+D and edits only complete, case-sensitive words", () => {
  const doc = "score = Score\nscores = [score]\nprint(score)";
  const view = editor(doc, { anchor: doc.indexOf("[") + 2 });
  selectNextOccurrence(view);
  selectNextOccurrence(view);
  assert.equal(view.state.selection.ranges.length, 2);
  selectAllOccurrences(view);
  assert.equal(view.state.selection.ranges.length, 3);
  assert.equal(view.state.selection.mainIndex, 1);
  view.dispatch(view.state.update(view.state.replaceSelection("total")));
  assert.equal(view.state.doc.toString(), "total = Score\nscores = [total]\nprint(total)");
  undo(view);
  assert.equal(view.state.doc.toString(), doc);
  simplifySelection(view);
  assert.equal(view.state.selection.ranges.length, 1);
});

test("Select all matches accepts a caret or a partial selection and ignores whitespace at the caret", () => {
  const view = editor("item items  item", { anchor: 1 });
  selectAllOccurrences(view);
  assert.deepEqual(view.state.selection.ranges.map((r) => r.from), [0, 12]);
  view.dispatch(view.state.update({ selection: { anchor: 1, head: 3 } }));
  selectAllOccurrences(view);
  assert.deepEqual(view.state.selection.ranges.map((r) => r.from), [1, 6, 13]);
  view.dispatch(view.state.update({ selection: { anchor: 11 } }));
  assert.equal(selectAllOccurrences(view), false);
});

test("Line-end cursors respect partial lines, empty lines, backwards selections and a trailing newline", () => {
  const view = editor("abc\n\ndef\nghi\njkl", EditorSelection.create([
    EditorSelection.range(7, 1), EditorSelection.range(9, 13),
  ]));
  cursorsAtLineEnds(view);
  assert.deepEqual(view.state.selection.ranges.map((r) => r.head), [3, 4, 7, 12]);
  assert.equal(view.state.selection.main.head, 3);
  view.dispatch(view.state.update(view.state.replaceSelection("!")));
  assert.equal(view.state.doc.toString(), "abc!\n!\nde!f\nghi!\njkl");
});

test("Undo cursor never falls through to a document edit", () => {
  const view = editor("x x", { anchor: 0 });
  const undoCursor = selectionOnly(undoSelection);
  selectAllOccurrences(view);
  undoCursor(view);
  assert.equal(view.state.selection.ranges.length, 1);
  selectAllOccurrences(view);
  view.dispatch(view.state.update(view.state.replaceSelection("abc")));
  undoCursor(view);
  assert.equal(view.state.doc.toString(), "abc abc");
  undo(view);
  assert.equal(view.state.doc.toString(), "x x");
});
