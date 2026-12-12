import assert from "node:assert/strict";
import { test } from "node:test";
import { multilineText, terminalPaste } from "../src/workspace/terminalPaste.ts";

const empty = { value: "", selectionStart: 0, selectionEnd: 0 };

test("Single-line pastes use native editing and multiline pastes normalize line endings", () => {
  assert.equal(multilineText("  hello\tworld "), undefined);
  assert.equal(multilineText("1\r\n2\r3\n\n"), "1\n2\n3\n\n");
});

test("Pasting multiple lines submits only complete lines and preserves blank lines", () => {
  assert.deepEqual(terminalPaste("  甲\n\nhelp\n 乙 ", true, empty),
    { lines: "  甲\n\nhelp\n", draft: " 乙 ", caret: 3 });
  assert.deepEqual(terminalPaste("a\nb\n", true, empty), { lines: "a\nb\n", draft: "", caret: 0 });
});

test("Both options replace the selection and leave the caret before the original suffix", () => {
  const field = { value: "leftXright", selectionStart: 4, selectionEnd: 5 };
  assert.deepEqual(terminalPaste("a\nb", true, field), { lines: "lefta\n", draft: "bright", caret: 1 });
  assert.deepEqual(terminalPaste("a\nb\n", false, field), { lines: "", draft: "lefta bright", caret: 7 });
  assert.deepEqual(terminalPaste("run\n\nhelp", false, empty), { lines: "", draft: "run  help", caret: 9 });
});
