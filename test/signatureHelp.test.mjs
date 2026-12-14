import assert from "node:assert/strict";
import { test } from "node:test";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { showTooltip } from "@codemirror/view";
import { loadModules } from "./loadModules.mjs";

const [{ codeLanguageExtensions }, { cppCallAt }, { pythonCallAt }] = await loadModules(
  "/src/shared/editor/languageSupport.ts", "/src/shared/editor/analysis/cpp/calls.ts",
  "/src/shared/editor/analysis/python/calls.ts",
);

function editor(source, language = "cpp") {
  const pos = source.indexOf("|");
  const initial = EditorState.create({ doc: source.replace("|", ""), extensions: codeLanguageExtensions(language) });
  const state = initial.update({ selection: { anchor: pos } }).state;
  return { state, pos };
}

function call(source, language = "cpp") {
  const { state, pos } = editor(source, language);
  return language === "cpp" ? cppCallAt(state, pos) : pythonCallAt(state, pos);
}

async function complete(source, label) {
  const { state, pos } = editor(source);
  const context = new CompletionContext(state, pos, false);
  const results = await Promise.all(state.languageDataAt("autocomplete", pos).map(source => source(context)));
  return results.flatMap(result => result?.options ?? []).filter(option => option.label === label);
}

const dfs = "int dfs(int u, int parent = -1) { return u; }\n";

test("Indexed receivers supply method signatures", () => {
  assert.ok(call("using namespace std; void f(){ vector<pair<int,string>> c; c[0].second.substr(|); }")?.active);
  assert.equal(call("struct Node { std::vector<int> edges; }; void f(){ std::vector<Node> nodes(5); nodes[0].edges.push_back(|); }")?.active.text, "value");
  assert.equal(call("void f(){ std::vector<std::vector<int>> a; a[0].push_back(|); }")?.active.text, "value");
  assert.ok(call("a=[[],{}]\na[0].append(|)", "python")?.active);
});

test("C++ completion shows user function parameters, defaults and return type", async () => {
  const options = await complete(dfs + "int main(){ df| }", "dfs");
  assert.equal(options.length, 1);
  assert.equal(options[0].type, "function");
  assert.equal(options[0].detail, "(int u, int parent = -1) -> int");
  assert.deepEqual(await complete(dfs + "int main(){ // df|\n}", "dfs"), []);
  assert.deepEqual(await complete(dfs + "int main(){ other.df|; }", "dfs"), []);
  assert.deepEqual(await complete("namespace graph { " + dfs + " } int main(){df|;}", "dfs"), []);
  assert.equal((await complete("namespace graph { " + dfs + " } int main(){graph::df|;}", "dfs")).length, 1);
});

test("C++ highlights direct arguments across nested calls, templates, braces and unfinished code", () => {
  assert.equal(call(dfs + "int main(){dfs(|);}").active.text, "int u");
  assert.equal(call(dfs + "int main(){dfs(1, |);}").active.text, "int parent = -1");
  assert.equal(call(dfs + "int main(){dfs(|").active.text, "int u");
  assert.equal(call(dfs + "int main(){dfs(dfs(1, 2), |").active.text, "int parent = -1");
  assert.equal(call("int dfs(int u, int v){return dfs(u, |);}").active.text, "int v");
  const prototype = "long long sum(const vector<pair<int,int>>& a, int n);\n";
  const hint = call(prototype + "int main(){sum({{1,2}, {3,4}}, |);}");
  assert.deepEqual(hint.params.map(p => p.text), ["const vector<pair<int,int>>& a", "int n"]);
  assert.equal(hint.active.text, "int n");
  assert.equal(hint.result, "long long");
  assert.equal(call(dfs + "int main(){dfs(1)|;}"), undefined);
  assert.equal(call("void dfs(int u, |){}"), undefined);
  assert.equal(call(dfs + 'int main(){ auto s = "dfs(|)"; }'), undefined);
});

test("C++ resolves overloads by argument count, methods, namespaces and local lambdas", async () => {
  const overloads = "int f(int i); double f(double x, double y);";
  assert.equal(call(overloads + "int main(){f(0, |);}").active.text, "double y");
  assert.equal(call("namespace graph {" + dfs + "} int main(){graph::dfs(1, |);}").active.text, "int parent = -1");
  const box = "struct Box { int get(int index) {return index;} }; int main(){Box box; ";
  assert.equal(call(box + "box.get(|);}").active.text, "int index");
  assert.equal((await complete(box + "box.ge|;}", "get"))[0].detail, "(int index) -> int");
  assert.equal(call(box + "get(|);}"), undefined);
  const lambda = "int main(){auto go = [&](int i, int p)->int{return i;}; ";
  assert.equal(call(lambda + "go(0, |);}").active.text, "int p");
  assert.equal((await complete(lambda + "go|;}", "go"))[0].type, "function");
  assert.equal(call("template<class T> T add(T a,T b); int main(){add<int>(1,|);}").active.text, "T b");
});

test("C++ library signatures honor std visibility", () => {
  assert.equal(call("int main(){std::sort(a.begin(), |);}").active.text, "last");
  assert.equal(call("using namespace std; int main(){lower_bound(a,b,|);}").active.text, "value");
  assert.equal(call("int main(){sort(a, |);}"), undefined);
  assert.equal(call("int main(){std::vector<int> a; a.push_back(|);}").active.text, "value");
  assert.equal(call("int main(){std::vector<int> a; a.insert(a.begin(), |);}").active.text, "value");
  assert.equal(call("int main(){std::vector<int> a; a.push_front(|);}"), undefined);
  assert.equal(call(dfs + "int main(){ int dfs = 0; dfs(|); }"), undefined);
  assert.equal(call("using namespace std; void f(int sort){sort(|);}"), undefined);
});

test("Python builtins, keyword-only arguments, aliases and shadowing", () => {
  const py = source => call(source, "python");
  assert.equal(py("range(|)").active.name, "stop");
  assert.equal(py("range(0, |)").active.name, "stop");
  assert.equal(py("sorted([1,2], reverse=|)").active.name, "reverse");
  assert.equal(py("print(1, 2, |)").active.name, "objects");
  assert.equal(py("xs = []\nxs.insert(1, |)").active.name, "object");
  assert.equal(py("import heapq as h\nh.heappush(a, |)").active.name, "item");
  assert.equal(py("from bisect import bisect_left as left\nleft(a, |)").active.name, "x");
  assert.equal(py("def len(data): pass\nlen(|)").active.name, "data");
  assert.equal(py("sorted = something\nsorted(|)"), undefined);
});

test("Both editors install the signature tooltip and dismiss it outside the call", () => {
  for (const [source, language] of [[dfs + "dfs(1, |)", "cpp"], ["sorted(xs, |)", "python"]]) {
    const { state } = editor(source, language);
    assert.ok(state.facet(showTooltip).some(tooltip => tooltip?.call?.active));
    const outside = state.update({ selection: { anchor: state.doc.length } }).state;
    assert.ok(!outside.facet(showTooltip).some(tooltip => tooltip?.call));
  }
});
