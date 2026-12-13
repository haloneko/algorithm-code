import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { loadModules } from "./loadModules.mjs";

const [{ codeDiagnostics, pythonLintSource, setPythonBuiltins }, { pythonDiagnostics },
  { codeLanguageExtensions }, { pythonBuiltins }, { changeLocale }] = await loadModules(
  "/src/shared/editor/diagnostics.ts",
  "/src/shared/editor/analysis/python/diagnostics.ts",
  "/src/shared/editor/languageSupport.ts",
  "/src/features/samples/core/python.ts",
  "/src/i18n/index.ts",
);

function editor(doc) {
  const extensions = [codeLanguageExtensions("python"), codeDiagnostics("python")];
  return { state: EditorState.create({ doc, extensions }) };
}

function item(line, start, end, code = "F821", message = "") {
  return {
    code, message, severity: 1, source: "Ruff",
    range: { start: { line, character: start }, end: { line, character: end } },
  };
}

function bridge(t, check) {
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke: (command, { source }) => {
    assert.equal(command, "python_diagnostics");
    return check(source);
  } } };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.isTauri;
  });
}

test("Python diagnostics use UTF-16 offsets and the current editor language", (t) => {
  changeLocale("zh-CN");
  t.after(() => changeLocale("en"));
  const line = 'print("😀", 错误名)';
  const { doc } = editor("# 中文\n" + line).state;
  const start = line.indexOf("错误名");
  const [error] = pythonDiagnostics(doc, [item(1, start, start + 3)]);
  assert.equal(doc.sliceString(error.from, error.to), "错误名");
  assert.equal(error.severity, "error");
  assert.match(error.message, /未定义.*错误名/);
  assert.match(error.source, /F821/);
});

test("Missing tokens mark visible characters at newlines and EOF", () => {
  const { doc } = editor("if True\n    pass").state;
  const colon = item(0, 7, 7, "invalid-syntax", "Expected `:`, found newline");
  colon.range.end = { line: 1, character: 0 };
  const [error] = pythonDiagnostics(doc, [colon]);
  assert.match(error.message, /colon/);
  assert.equal(doc.sliceString(error.from, error.to), "e");
  const eof = editor("x = (\n\n").state.doc;
  const [missing] = pythonDiagnostics(eof, [item(2, 0, 0, "invalid-syntax", "unexpected EOF while parsing")]);
  assert.equal(eof.sliceString(missing.from, missing.to), "(");
});

test("Core, ACM and ordinary drafts share a check but filter only implicit names in Core", async (t) => {
  const view = editor("deque(List, typo)");
  const lint = pythonLintSource();
  const calls = [];
  bridge(t, (source) => {
    calls.push(source);
    return [item(0, 0, 5), item(0, 6, 10), item(0, 12, 16)];
  });
  assert.equal((await lint(view)).length, 3);
  view.state = view.state.update({ effects: setPythonBuiltins.of(pythonBuiltins) }).state;
  const diagnostics = await lint(view);
  assert.equal(diagnostics.length, 1);
  assert.match(diagnostics[0].message, /typo/);
  view.state = view.state.update({ effects: setPythonBuiltins.of(undefined) }).state;
  assert.equal((await lint(view)).length, 3);
  assert.deepEqual(calls, ["deque(List, typo)"]);
});

test("Slow replies cannot overwrite edits or queue obsolete intermediate drafts", async (t) => {
  const calls = [];
  let finish;
  bridge(t, (source) => {
    calls.push(source);
    if (source === "typo") return new Promise((resolve) => { finish = resolve; });
    return [];
  });
  const view = editor("typo");
  const lint = pythonLintSource();
  const first = lint(view);
  view.state = editor("pri").state;
  const obsolete = lint(view);
  view.state = editor("print(42)").state;
  const latest = lint(view);
  finish([item(0, 0, 4)]);
  assert.deepEqual(await Promise.all([first, obsolete, latest]), [[], [], []]);
  assert.deepEqual(calls, ["typo", "print(42)"]);
});

test("Implicit core names do not use up the visible diagnostics budget", () => {
  const { doc } = editor("deque()\n".repeat(64) + "typo()").state;
  const items = Array.from({ length: 64 }, (_, line) => item(line, 0, 5));
  items.push(item(64, 0, 4));
  assert.equal(pythonDiagnostics(doc, items).length, 64);
  const visible = pythonDiagnostics(doc, items, pythonBuiltins);
  assert.equal(visible.length, 1);
  assert.match(visible[0].message, /typo/);
});

test("Unavailable services fall back to syntax checks while a clean server result stays clean", async (t) => {
  const view = editor("def invalid(\n");
  const fallback = await pythonLintSource()(view);
  assert.ok(fallback.length > 0);
  assert.equal(fallback[0].severity, "error");
  bridge(t, () => []);
  assert.deepEqual(await pythonLintSource()(view), []);
});
