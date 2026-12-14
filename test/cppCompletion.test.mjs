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

test("C++ member completion prioritizes common container operations and respects const", () => {
  for (const [type, expected] of [
    ["vector<Node>", ["push_back", "size", "back", "pop_back"]],
    ["const vector<Node>", ["size", "back", "empty"]],
    ["queue<int>", ["push", "front", "pop"]],
    ["stack<int>", ["push", "top", "pop"]],
    ["set<int>", ["insert", "find", "erase"]],
    ["string", ["size", "substr", "find"]],
  ]) {
    const context = editor(`using namespace std; struct Node {}; void f(){ ${type} a; a.| }`);
    const { options } = cppVariableCompletions(context);
    const top = options.slice(0, expected.length);
    assert.deepEqual(top.map(o => o.label), expected);
    assert.ok(top.every((o, i) => !i || o.boost < top[i - 1].boost));
  }
});

test("C++ fields on indexed objects supply member types through chained access", () => {
  const source = `using namespace std;
    struct Node { int id; string name; vector<int> edges; void visit(){} private: int hidden; };
    struct Graph { std::vector<Node> nodes; };
    void solve(){ vector<Node> nodes(5); Graph graph; `;
  const options = body => cppVariableCompletions(editor(source + body + "; }"))?.options ?? [];
  const has = (body, label) => options(body).some(o => o.label === label);
  const fields = options("nodes[0].|");
  assert.equal(fields.find(o => o.label === "edges")?.detail, "vector<int>");
  assert.ok(fields.some(o => o.label === "visit"));
  assert.ok(!fields.some(o => o.label === "hidden"));
  assert.ok(has("nodes[0].edges.pu|", "push_back"));
  assert.ok(has("nodes[0].name.|", "substr"));
  assert.ok(has("graph.nodes[0].edges.|", "push_back"));
  assert.ok(has("auto& e = nodes[0].edges; e.|", "push_back"));
  assert.ok(has("const vector<Node> a; a[0].edges.|", "size"));
  assert.ok(!has("const vector<Node> a; a[0].edges.|", "push_back"));
  assert.ok(!has("nodes[0].edges[0].|", "push_back"));
});

test("Consecutive unfinished member expressions resolve pair fields and nested map values independently", () => {
  const prefix = `using namespace std; void f() {
    vector<vector<string>> a;
    map<int, vector<int>> b;
    vector<pair<int, string>> c;
    vector<map<int, string>> d;
  `;
  const lines = ["c[0].", "c[0].second.", "d[0].", "d[0][1].", "a[0][1].", "b[0]."];
  const options = lines.map((_, i) => cppVariableCompletions(editor(prefix +
    lines.map((line, j) => line + (i === j ? "|" : "")).join("\n    ") + "\n}"))?.options ?? []);
  assert.deepEqual(options[0].map(o => [o.label, o.detail]), [["first", "int"], ["second", "string"]]);
  for (const [i, label] of ["second", "substr", "find", "substr", "substr", "push_back"].entries()) {
    assert.ok(options[i].some(o => o.label === label), lines[i]);
  }
});

test("Nested map values only offer string members across all registered completion sources", async () => {
  const prefix = "using namespace std; void f(){ vector<map<int,string>> d;\n";
  for (const previous of ["d[0].find", "d[0].find(1)", "d[0].", "d[0]. // unfinished", ""]) {
    const { state, pos } = editor(prefix + previous + "\n    |\n}");
    let draft = state, cursor = pos;
    for (const ch of "d[0][1].su") {
      draft = draft.update({ changes: { from: cursor, insert: ch }, selection: { anchor: ++cursor }, userEvent: "input.type" }).state;
      if (ch !== "." && ch !== "u") continue;
      for (const explicit of [false, true]) {
        const context = new CompletionContext(draft, cursor, explicit);
        const sources = draft.languageDataAt("autocomplete", cursor);
        const options = (await Promise.all(sources.map(source => source(context)))).flatMap(r => r?.options ?? []);
        assert.ok(options.some(o => o.label === "substr"), previous);
        assert.ok(options.every(o => o.type === "method" && o.detail === "string"), previous);
      }
    }
  }
});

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
    ["std::vector<std::pair<int, std::string>> c; c[0].se|", "second"],
    ["vector<pair<int,string>> c; c[0].\nsecond.su|", "substr"],
    ["pair<vector<string>,int> p; p.first[0].|", "substr"],
    ["vector<pair<int,string>> c; auto& s=c[0].second; s.|", "append"],
    ["const pair<int,string> p; p.second.|", "size", "append"],
    ["vector<map<int,string>> d; d[0][1].su|", "substr"],
    ["const vector<vector<int>> a; a[i].|", "size", "push_back"],
    ["vector<int> a; a[0].|", undefined, "push_back"],
  ]) {
    const context = editor("using namespace std; struct Node { void visit(){} }; void f(){ " + body + "; }");
    const labels = cppVariableCompletions(context)?.options.map(o => o.label) ?? [];
    if (method) assert.ok(labels.includes(method), body);
    if (absent) assert.ok(!labels.includes(absent), body);
  }
});

test("C++ propagates indices into tuple access and typed element methods", () => {
  for (const [body, method] of [
    ["tuple<vector<int>,string> a; constexpr int i=2-1; std::get<i>(a).|", "substr"],
    ["pair<vector<int>,string> a; const int k=1; get<k-1>(a).|", "push_back"],
    ["tuple<vector<int>,string> a; constexpr int i=1; auto& s=std::get<i>(a); s.|", "substr"],
    ["vector<vector<string>> a; a.front().at(0).|", "substr"],
    ["vector<string> a; auto x=a.back(); x.|", "substr"],
  ]) {
    const context = editor("using namespace std; void f(){ " + body + "; }");
    assert.ok(cppVariableCompletions(context)?.options.some(o => o.label === method), body);
  }
});

test("C++ updates known values and sequence sizes in statement order", () => {
  function details(body) {
    const context = editor("using namespace std; void f(){ " + body + " | }");
    return Object.fromEntries(cppVariableCompletions(context).options.map(o => [o.label, o.detail]));
  }
  const result = details(`int i=3-2; int j=i+1; ++i; j+=3;
    vector<int> a={2,0}; a.push_back(j); a[1]=i; reverse(a.begin(),a.end());
    int first=a.front(); int middle=a[1]; int n=a.size(); a.pop_back();`);
  assert.equal(result.first, "int = 5");
  assert.equal(result.middle, "int = 2");
  assert.equal(result.n, "int = 3");
  assert.equal(result.a, "vector<int> · size = 2");
  const edited = details("vector<int> a{2,3}; a.insert(a.begin()+1,7); a.erase(a.begin()); int n=a[0]; a.clear();");
  assert.equal(edited.n, "int = 7");
  assert.equal(details("vector<int> a{1,2}; std::swap(a[0],a[1]); int x=a[0];").x, "int = 2");
  assert.equal(details("vector<int> a{1,2,3}; a.erase(a.begin(),a.begin()+2); int x=a[0];").x, "int = 3");
  assert.equal(edited.a, "vector<int> · size = 0");
  assert.equal(details("int x=1; if(flag) x=3; int y=x;").y, "int");
  assert.equal(details("int x=-3/2; int y=x;").y, "int = -1");
  assert.equal(details("vector<int> a{1,2}; auto& b=a; b.push_back(4); int y=a.back();").y, "int = 4");
  assert.equal(details("vector<int> a{1,2}; auto b=a; b.push_back(4); int y=a.back();").y, "int = 2");
  assert.equal(details("vector<int> a{1,2}; mutate(a); int y=a.back();").y, "int");
  assert.equal(details("array<int,5> a{1,2}; int n=a.size();").n, "int = 5");
  assert.equal(details("auto a=std::vector<int>(5,3); int x=a[1];").x, "int = 3");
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
