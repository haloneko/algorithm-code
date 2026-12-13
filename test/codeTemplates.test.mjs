import assert from "node:assert/strict";
import { test } from "node:test";
import { CompletionContext } from "@codemirror/autocomplete";
import { history, undo } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { loadModules } from "./loadModules.mjs";

const [{ codeLanguageExtensions }] = await loadModules("/src/shared/editor/languageSupport.ts");

function editor(doc, language = "python") {
  return EditorState.create({ doc, selection: { anchor: doc.length },
    extensions: [codeLanguageExtensions(language), indentUnit.of("    "), history()] });
}

async function options(state) {
  const pos = state.selection.main.head;
  const results = await Promise.all(state.languageDataAt("autocomplete", pos)
    .map(source => source(new CompletionContext(state, pos, true))));
  return results.find(result => result?.options.some(option => option.label.startsWith("!")));
}

function apply(state, result, label) {
  const option = result.options.find(option => option.label === label);
  const view = { state, dispatch(tr) { this.state = tr.state ?? this.state.update(tr).state; } };
  option.apply(view, option, result.from, result.to);
  return view;
}

function desktop(t, invoke) {
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => {
    delete globalThis.isTauri;
    delete globalThis.window;
  });
}

test("The bundled templates retain the cursor and the single-case defaults", async () => {
  for (const [language, label] of [["python", "!py"], ["cpp", "!cpp"]]) {
    const state = editor(label, language);
    const view = apply(state, await options(state), label);
    const { doc, selection: { main } } = view.state;
    assert.equal(doc.lineAt(main.from).number, 5);
    assert.equal(doc.sliceString(main.from, main.to), language === "cpp" ? "" : "pass");
    assert.match(doc.toString(), language === "cpp" ? /\/\/cin>>t;/ : /#t=int\(input\(\)\)/);
  }
});

test("A fresh request reads the edited template, with one IPC per request and no parsing of plain source", async t => {
  const template = { trigger: "!二分", file: "bisect.py", description: "二分", language: "python",
    content: 'def search():\r\n    return "${x}"\r\n', snippet: false };
  let calls = 0;
  desktop(t, async (command, payload) => {
    assert.equal(command, "load_code_templates");
    assert.deepEqual(payload, { language: "python" });
    calls++;
    return { templates: [template], errors: [] };
  });
  const state = editor("    !二分");
  const first = await options(state);
  assert.equal(first.options[0].detail, "二分");
  const view = apply(state, first, "!二分");
  assert.equal(view.state.doc.toString(), '    def search():\n        return "${x}"');
  assert.equal(undo({ state: view.state, dispatch: tr => { view.state = tr.state; } }), true);
  assert.equal(view.state.doc.toString(), state.doc.toString());
  template.content = "new_value = 1";
  assert.equal(apply(state, await options(state), "!二分").state.doc.toString(), "    new_value = 1");
  assert.equal(calls, 2);
});

test("Snippet fields are opt-in and invalid manifests fall back to builtins", async t => {
  let fail = false;
  desktop(t, async () => {
    if (fail) throw new Error("invalid JSON");
    return { templates: [{ trigger: "!loop", language: "cpp", file: "loop.cpp",
      content: "for (int ${i}=0; ${i}<n; ++${i}) {}", snippet: true }], errors: [] };
  });
  const state = editor("!loop", "cpp");
  const view = apply(state, await options(state), "!loop");
  assert.equal(view.state.doc.toString(), "for (int i=0; i<n; ++i) {}");
  fail = true;
  assert.equal((await options(editor("!", "cpp"))).options[0].label, "!cpp");
});

test("An unfinished template does not reactivate disabled defaults", async t => {
  desktop(t, async () => ({ templates: [], errors: ["bfs.py: empty template"] }));
  assert.equal(await options(editor("!")), undefined);
});

test("Ordinary typing and multiline strings never read the template directory", async t => {
  let calls = 0;
  desktop(t, async () => { calls++; return { templates: [], errors: [] }; });
  await options(editor("value"));
  await options(editor("x = !abc"));
  await options(editor('"""\n!py'));
  await options(editor("/*\n!cpp", "cpp"));
  assert.equal(calls, 0);
});
