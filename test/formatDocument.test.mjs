import assert from "node:assert/strict";
import { test } from "node:test";
import { history, undo, undoDepth } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { loadModules } from "./loadModules.mjs";

const [{ formatDocument, canFormat }, { codeLanguageExtensions }, { breakpointLines, setBreakpointLines }] =
  await loadModules("/src/shared/editor/formatDocument.ts", "/src/shared/editor/languageSupport.ts",
    "/src/shared/ui/codeEditorDebug.ts");

function editor(doc, language, readOnly = false) {
  const view = {
    dom: { isConnected: true },
    state: EditorState.create({
      doc, extensions: [history(), breakpointLines, EditorState.readOnly.of(readOnly),
        language ? codeLanguageExtensions(language) : []],
    }),
    focus() {},
    dispatch(spec) {
      view.state = spec.startState ? spec.state : view.state.update(spec).state;
    },
  };
  return view;
}

test("Formatting preserves selection, maps breakpoints and undoes in one edit", async () => {
  const source = "int main(){int x=1;\nreturn x;}";
  const formatted = "int main() {\n    int x = 1;\n    return x;\n}\n";
  const view = editor(source, "cpp");
  const anchor = source.indexOf("return");
  view.dispatch({ selection: { anchor, head: anchor + 6 }, effects: setBreakpointLines.of([2]) });
  await formatDocument(view, async (language, draft) => {
    assert.equal(language, "cpp");
    assert.equal(draft, source);
    return formatted;
  });
  assert.equal(view.state.doc.toString(), formatted);
  assert.deepEqual(view.state.field(breakpointLines), [3]);
  const {from, to} = view.state.selection.main;
  assert.equal(view.state.sliceDoc(from, to), "return");
  assert.equal(undoDepth(view.state), 1);
  assert.ok(undo(view));
  assert.equal(view.state.doc.toString(), source);
  assert.deepEqual(view.state.field(breakpointLines), [2]);
});

test("A stale formatter cannot overwrite typing or a closed document", async () => {
  for (const close of [false, true]) {
    const view = editor("a=1", "python");
    let resolve;
    const pending = formatDocument(view, () => new Promise(done => { resolve = done; }));
    assert.equal(canFormat(view), false);
    if (close) view.dom.isConnected = false;
    else view.dispatch({ changes: { from: 3, insert: "2" } });
    resolve("a = 1\n");
    await pending;
    assert.equal(view.state.doc.toString(), close ? "a=1" : "a=12");
  }
});

test("Read-only and plain text skip formatting, unchanged Python adds no undo history", async () => {
  for (const view of [editor("x", "cpp", true), editor("x"), editor("", "python")]) {
    assert.equal(canFormat(view), false);
  }
  const view = editor("x = '😀'\n", "python");
  await formatDocument(view, async (_, source) => source);
  assert.equal(undoDepth(view.state), 0);
});
