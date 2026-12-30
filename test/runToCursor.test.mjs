import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { loadModules } from "./loadModules.mjs";

const [{ cursorTarget }, { resumeRequest }, { codeLanguageExtensions }] = await loadModules(
  "/src/features/files/runToCursor.ts", "/src/features/problem/localDebug.ts", "/src/shared/editor/languageSupport.ts",
);

test("Run to cursor adds a target to just one resume, without modifying user breakpoints", () => {
  const points = Object.freeze([2, 8]);
  assert.deepEqual(resumeRequest(1, { runToLine: 5 }, points), {
    sessionId: 1, action: "continue", breakpoints: [2, 5, 8],
  });
  assert.deepEqual(resumeRequest(1, { runToLine: 8 }, points).breakpoints, [2, 8]);
  assert.deepEqual(resumeRequest(1, "continue", points).breakpoints, [2, 8]);
  assert.deepEqual(resumeRequest(1, "stepOver", points), { sessionId: 1, action: "stepOver", breakpoints: points });
});

for (const language of ["python", "cpp"]) {
  test(language + " uses the cursor or clicked line and rejects unavailable targets", () => {
    const doc = language === "python" ? "a=1\n\n # note\nprint(a)" : "int a=1;\n/* note */\n // note\na++;";
    const state = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: codeLanguageExtensions(language) });
    const debug = { language, status: "paused" };
    assert.equal(cursorTarget(state, { ...debug, reason: "exception" }, []), undefined);
    assert.equal(cursorTarget(state, { ...debug, reason: "signal" }, []), undefined);
    assert.equal(cursorTarget(state, debug, []), 4);
    assert.equal(cursorTarget(state, debug, [], 0), 1);
    for (const line of [2, 3]) assert.equal(cursorTarget(state, debug, [], state.doc.line(line).from), undefined);
    for (const busy of [{status: "running"}, {inspecting: true}, {readingVariables: true}, {stopping: true}]) {
      assert.equal(cursorTarget(state, {...debug, ...busy}, []), undefined);
    }
    const full = Array.from({length: 256}, (_, i) => i + 4);
    assert.equal(cursorTarget(state, debug, full, 0), undefined);
    assert.equal(cursorTarget(state, debug, full), 4);
  });
}
