import assert from "node:assert/strict";
import { test } from "node:test";
import { terminalClipboardTarget } from "../src/workspace/terminalClipboard.ts";

function terminal() {
  const field = {
    value: "abcde", selectionStart: 1, selectionEnd: 4, isConnected: true,
    setRangeText(text, from, to) {
      this.value = this.value.slice(0, from) + text + this.value.slice(to);
    },
  };
  const output = {};
  const viewport = {
    ownerDocument: {
      activeElement: field,
      getSelection: () => ({ anchorNode: output, focusNode: output, toString: () => "history" }),
    },
    contains: node => node === output,
  };
  return { field, viewport, output };
}

test("The input selection takes priority and cut only removes the selected text", () => {
  const { field, viewport } = terminal();
  const target = terminalClipboardTarget(field, viewport, field, assert.fail);
  assert.equal(target.copy(), "bcd");
  target.removeSelection();
  assert.equal(field.value, "ae");
});

test("Terminal output can be copied but never cut, even with an old input selection", () => {
  const { output, field, viewport } = terminal();
  const pasted = [];
  const target = terminalClipboardTarget(output, viewport, field, text => pasted.push(text));
  assert.equal(target.copy(), "history");
  assert.equal(target.removeSelection, undefined);
  target.paste("one\ntwo");
  assert.deepEqual(pasted, ["one\ntwo"]);
  const busy = terminalClipboardTarget(output, viewport, null, assert.fail);
  assert.equal(busy.copy(), "history");
  assert.equal(busy.paste, undefined);
});

test("A delayed clipboard response cannot change a stale terminal input", () => {
  for (const change of [{ value: "new" }, { selectionStart: 0 }, { isConnected: false }]) {
    const { field, viewport } = terminal();
    const target = terminalClipboardTarget(field, viewport, field, assert.fail);
    Object.assign(field, change);
    target.removeSelection();
    target.paste("late");
    assert.equal(field.value, change.value ?? "abcde");
  }
});
