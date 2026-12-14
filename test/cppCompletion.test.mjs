import assert from "node:assert/strict";
import { test } from "node:test";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { loadModules } from "./loadModules.mjs";

const [{ codeLanguageExtensions }, { cppImportCompletions }, { cppVariableCompletions }, { codeDiagnostics, setDiagnosticOptions }] = await loadModules(
  "/src/shared/editor/languageSupport.ts",
  "/src/shared/editor/completion/imports.ts",
  "/src/shared/editor/completion/variables.ts",
  "/src/shared/editor/diagnostics.ts",
);

function editor(source, cppPrefix) {
  const pos = source.indexOf("|");
  let state = EditorState.create({
    doc: source.replace("|", ""), selection: { anchor: pos },
    extensions: [codeLanguageExtensions("cpp"), codeDiagnostics("cpp")],
  });
  if (cppPrefix) {
    const environment = { cppPrefix, pythonBuiltins: new Set() };
    state = state.update({ effects: setDiagnosticOptions.of({ environment }) }).state;
  }
  return new CompletionContext(state, pos, true);
}

function complete(source, label = "vector", cppPrefix = "") {
  const context = editor(source, cppPrefix);
  const { state, pos } = context;
  const result = cppImportCompletions(context);
  const option = result?.options.find(item => item.label === label);
  if (!option) return null;
  const view = { state, dispatch(...specs) { this.state = this.state.update(...specs).state; } };
  option.apply(view, option, result.from, result.to ?? pos);
  return view.state.doc.toString();
}

test("Indexed C++ expressions use the inner type and preserve const references", () => {
  for (const [body, method, absent] of [
    ["vector<vector<int>> a; a[0].|", "push_back"],
    ["std::vector<std::vector<std::string>> a; a[i][j].su|", "substr"],
    ["map<int, deque<int>> a; a[i].|", "push_front"],
    ["array<vector<int>, 2> a; a[i].|", "push_back"],
    ["vector<int> a[10]; a[i].|", "push_back"],
    ["string a[2][4]; a[i][j].|", "substr"],
    ["vector<vector<int>> a; auto& row = a[i]; row.|", "push_back"],
    ["auto a=std::vector<std::vector<int>>(3); a[1].|", "push_back"],
    ["vector<Node> a; a[i].|", "visit"],
    ["const vector<vector<int>> a; a[i].|", "size", "push_back"],
    ["vector<int> a; a[0].|", undefined, "push_back"],
  ]) {
    const context = editor("using namespace std; struct Node { void visit(){} }; void f(){ " + body + "; }");
    const labels = cppVariableCompletions(context)?.options.map(o => o.label) ?? [];
    if (method) assert.ok(labels.includes(method), body);
    if (absent) assert.ok(!labels.includes(absent), body);
  }
});

test("C++ uses short names for imported std symbols and still inserts missing headers", () => {
  assert.equal(complete("using namespace std;\nvec|"), "#include <vector>\nusing namespace std;\nvector");
  const head = "#include <bits/stdc++.h>\nusing namespace std;\n";
  for (const label of ["vector", "sort", "cout", "priority_queue"]) {
    assert.equal(complete(head + "int main(){ " + label.slice(0, 2) + "| }", label), head + "int main(){ " + label + " }");
  }
  assert.equal(complete(head + "std::vec|"), head + "std::vector");
  assert.equal(complete("vec|"), "#include <vector>\nstd::vector");
  assert.equal(complete("other::vec|"), null);
});

test("C++ using declarations only affect their own names and lexical scope", () => {
  const head = "#include <bits/stdc++.h>\n";
  for (const [source, expected] of [
    ["using std::vector; vec|", "vector"],
    ["using ::std::cin, std::vector; vec|", "vector"],
    ["using std::string; vec|", "std::vector"],
    ["void f(){ using namespace /* here */ ::std; { vec|; } }", "vector"],
    ["void f(){ using namespace std; vec|", "vector"],
    ["void f(){ { using namespace std; } vec|; }", "std::vector"],
    ["void f(){ using namespace std; } void g(){ vec|; }", "std::vector"],
    ["namespace std { vec|; }", "vector"],
    ["namespace foo { using namespace std; } vec|", "std::vector"],
    ["// using namespace std;\nvec|", "std::vector"],
    ['const char* s = "using namespace std;"; vec|', "std::vector"],
    ["vec|; using namespace std;", "std::vector"],
  ]) assert.equal(complete(head + source), head + source.replace("vec|", expected), source);
});

test("Core's injected using directive and headers also apply to completion", () => {
  const prefix = "#include <vector>\nusing namespace std;\n";
  assert.equal(complete("vec|", "vector", prefix), "vector");
  assert.equal(complete("so|", "sort", prefix), "#include <algorithm>\nsort");
  assert.equal(complete("vec|", "vector", "#include <vector>\n"), "std::vector");
});

test("Short container names retain member completions in Core and with a selective import", () => {
  const doc = "void f(){ vector<int> xs; xs.pus|; }";
  const methods = context => cppVariableCompletions(context)?.options.map(item => item.label) ?? [];
  assert.ok(methods(editor(doc, "using namespace std;\n")).includes("push_back"));
  assert.ok(methods(editor("using std::cin, std::vector;\n" + doc)).includes("push_back"));
  assert.ok(!methods(editor("using std::cin;\n" + doc)).includes("push_back"));
});
