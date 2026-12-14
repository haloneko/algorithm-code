import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { loadModules } from "./loadModules.mjs";

const [{ editorActions, editorKeymap, matchesShortcut, shortcutFor }, { codeLanguageExtensions }] =
  await loadModules("/src/shared/commands.ts", "/src/shared/editor/languageSupport.ts");

function toggle(state) {
  editorActions.toggleComment({ state, dispatch: tr => { state = tr.state; } });
  return state;
}

for (const [language, prefix] of [["python", "#"], ["cpp", "//"]]) {
  test(language + " toggles line comments for a cursor, a selection and multiple cursors", () => {
    const doc = "    a = 1\n    b = 2\n    c = 3";
    const extensions = [codeLanguageExtensions(language), EditorState.allowMultipleSelections.of(true)];
    for (const [selection, lines] of [
      [{ anchor: 12 }, [1]],
      [{ anchor: 0, head: 20 }, [0, 1]],
      [EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(21)]), [0, 2]],
    ]) {
      const state = EditorState.create({ doc, selection, extensions });
      const commented = toggle(state);
      assert.equal(commented.doc.toString(), doc.split("\n").map((line, i) =>
        lines.includes(i) ? "    " + prefix + " " + line.trim() : line).join("\n"));
      assert.equal(toggle(commented).doc.toString(), doc);
    }
    const locked = EditorState.create({ doc, extensions: [...extensions, EditorState.readOnly.of(true)] });
    assert.equal(toggle(locked), locked);
  });
}

test("Changing or clearing the comment shortcut leaves no CodeMirror fallback", () => {
  const id = "editor.toggleComment";
  const key = shortcutFor(id);
  assert.match(key, /^(Ctrl|Meta)\+Slash$/);
  assert.equal(matchesShortcut(id, key, { [id]: null }), false);
  assert.equal(matchesShortcut(id, "Ctrl+J", { [id]: "Ctrl+J" }), true);
  assert.ok(!editorKeymap.some(binding => binding.run === editorActions.toggleComment));
});
