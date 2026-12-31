import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { foldable, foldedRanges, foldEffect } from "@codemirror/language";
import { loadModules } from "./loadModules.mjs";

const [{ codeLanguageExtensions }, { codeEditorFolding }, debug] = await loadModules(
  "/src/shared/editor/languageSupport.ts", "/src/shared/ui/codeEditorFolding.ts", "/src/shared/ui/codeEditorDebug.ts",
);

for (const [language, doc, sibling] of [
  ["python", "def f(x):\n    if x:\n        print(x)\n\ndef g():\n    pass", 5],
  ["cpp", "void f(int x) {\n    if (x) {\n        x++;\n    }\n}\nvoid g(){\n    return;\n}", 6],
]) {
  test(language + " reveals nested execution lines without clearing unrelated folds or breakpoints", () => {
    const view = {
      state: EditorState.create({ doc, extensions: [codeLanguageExtensions(language), codeEditorFolding(),
        debug.debugLine, debug.exceptionLine, debug.breakpointLines, EditorState.readOnly.of(true)] }),
      dispatch(spec) { view.state = view.state.update(spec).state; },
      lineBlockAt: () => ({top: 0, bottom: 20}),
      scrollDOM: {scrollTop: 0, clientHeight: 200},
      scaleY: 1, documentPadding: {top: 0},
    };
    view.dispatch({effects: debug.setBreakpointLines.of([3])});
    for (const number of [2, 1, sibling]) {
      const line = view.state.doc.line(number);
      const range = foldable(view.state, line.from, line.to);
      assert.ok(range);
      view.dispatch({effects: foldEffect.of(range)});
    }
    assert.equal(foldedRanges(view.state).size, 3);
    debug.showDebugLine(view, 3, true);
    const folds = foldedRanges(view.state);
    assert.equal(folds.size, 1);
    assert.equal(view.state.doc.lineAt(folds.iter().from).number, sibling);
    assert.equal(view.state.field(debug.debugLine), 3);
    debug.showDebugLine(view, 3, true, 3);
    debug.showDebugLine(view, sibling, true, 3);
    assert.equal(view.state.field(debug.debugLine), sibling);
    assert.equal(view.state.field(debug.exceptionLine), 3);
    debug.showDebugLine(view, undefined, false);
    assert.equal(view.state.field(debug.exceptionLine), undefined);
    assert.deepEqual(view.state.field(debug.breakpointLines), [3]);
    assert.equal(view.state.doc.toString(), doc);
  });
}
