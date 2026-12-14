import assert from "node:assert/strict";
import { test } from "node:test";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { loadModules } from "./loadModules.mjs";

const [{ codeLanguageExtensions }, { clangdSignature }, { codeDiagnostics, setDiagnosticOptions }] = await loadModules(
  "/src/shared/editor/languageSupport.ts", "/src/shared/editor/analysis/cpp/clangd.ts", "/src/shared/editor/diagnostics.ts",
);

function desktop(t, handle) {
  const requests = [];
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (command, args) => {
    requests.push({ command, ...args });
    return handle(args);
  } } };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.isTauri;
  });
  return requests;
}

function draft(text, cppPrefix = "") {
  const pos = text.indexOf("|");
  const initial = EditorState.create({ doc: text.replace("|", ""),
    extensions: [codeLanguageExtensions("cpp"), codeDiagnostics("cpp")] });
  const state = initial.update({ selection: { anchor: pos }, effects: setDiagnosticOptions.of({
    environment: { cppPrefix, pythonBuiltins: new Set() },
  }) }).state;
  return { state, pos };
}

async function complete({ state, pos }) {
  const results = await Promise.all(state.languageDataAt("autocomplete", pos)
    .map(source => source(new CompletionContext(state, pos, false))));
  return results.flatMap(r => r?.options ?? []);
}

test("clangd alone supplies C++ members, including UTF-16 offsets and core prefix", async t => {
  const prefix = "#include <vector>\nusing namespace std;\n";
  const requests = desktop(t, ({ position }) => ({ result: { items: [
    { label: " nativeOnly(int i)", filterText: "nativeOnly", kind: 2, detail: "int",
      textEdit: { newText: "nativeOnly", range: { start: position, end: position } } },
  ] } }));
  const doc = draft("void f(){ vector<int> v; /*😀*/ v.| }", prefix);
  const items = await complete(doc);
  assert.deepEqual(items.map(i => i.label), ["nativeOnly"]);
  assert.equal(items[0].apply, "nativeOnly");
  assert.equal(items[0].type, "method");
  assert.deepEqual(requests, [{ command: "cpp_assist", source: prefix + doc.state.doc.toString(),
    position: { line: 2, character: doc.pos }, kind: "completion" }]);
});

test("Empty native results suppress local suggestions, failed requests use the builtin fallback", async t => {
  let response = { result: null };
  desktop(t, () => response);
  const doc = draft("void f(){ std::vector<int> v; v.| }");
  assert.deepEqual(await complete(doc), []);
  response = { result: { items: [] } };
  assert.deepEqual(await complete(doc), []);
  response = null;
  assert.ok((await complete(doc)).some(i => i.label === "push_back"));
});

test("Native signature selects the active overload and preserves template commas", async t => {
  const label = "add(pair<int, int> edge, int weight) -> bool";
  const start = label.indexOf("int weight");
  let response = { result: { activeSignature: 1, activeParameter: 1, signatures: [
    { label: "add()" },
    { label, parameters: [{ label: [4, start - 2] }, { label: "int weight" }] },
  ] } };
  const requests = desktop(t, () => response);
  const { state, pos } = draft("void f(){ g.add({1,2}, |); }");
  const signature = await clangdSignature(state, pos);
  assert.equal(signature.name, "add");
  assert.equal(signature.params[0].text, "pair<int, int> edge");
  assert.equal(signature.active, signature.params[1]);
  assert.equal(signature.result, "bool");
  assert.equal(requests[0].kind, "signatureHelp");
  response = { result: null };
  assert.equal(await clangdSignature(state, pos), null);
  response = null;
  assert.equal(await clangdSignature(state, pos), undefined);
});
