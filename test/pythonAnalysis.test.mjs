import assert from "node:assert/strict";
import { test } from "node:test";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { loadModules } from "./loadModules.mjs";

const [{ codeLanguageExtensions }, { pythonCallAt }] = await loadModules(
  "/src/shared/editor/languageSupport.ts", "/src/shared/editor/analysis/python/calls.ts",
);

function callAtCursor(source) {
  const pos = source.indexOf("|");
  const state = EditorState.create({ doc: source.replace("|", ""), extensions: codeLanguageExtensions("python") });
  return pythonCallAt(state, pos);
}

async function complete(source, pos = source.length) {
  const state = EditorState.create({ doc: source, extensions: codeLanguageExtensions("python") });
  const context = new CompletionContext(state, pos, false);
  const results = await Promise.all(state.languageDataAt("autocomplete", pos).map((source) => source(context)));
  return results.flatMap((result) => result?.options ?? []);
}

const model = `
class Base:
    limit = 10
    def read(self, key: str) -> str:
        return key

class Box(Base):
    def __init__(self, title: str):
        local = 1
        self.title = title
        self.items = []

    @property
    def size(self) -> int:
        return len(self.items)

    def put(self, value: int = 0):
        self.items.append(value)

def build() -> Box:
    return Box('test')

box = build()
`;

test("Python completes inherited members, signatures and instance attributes without leaking locals", async () => {
  const items = await complete(model + "box.");
  const member = (name) => items.find(({ label }) => label === name);
  assert.equal(member("read").detail, "(key: str) -> str");
  assert.equal(member("limit").detail, "int");
  assert.equal(member("title").detail, "str");
  assert.equal(member("size").type, "property");
  assert.equal(member("put").detail, "(value: int = 0)");
  assert.equal(member("local"), undefined);
  assert.equal(member("value"), undefined);
  const onClass = await complete(model + "Box.");
  assert.ok(onClass.some(({ label }) => label === "limit"));
  assert.ok(!onClass.some(({ label }) => label === "items"));
});

test("Python resolves self, constructors, annotations and chained expressions", async () => {
  const body = model + "class Child(Box):\n    def use(self):\n        self.";
  assert.ok((await complete(body)).some(({ label }) => label === "put"));
  for (const expression of ["Box('x').items.", "build().items.", "def f(b: Box):\n    if b:\n        b.items."]) {
    assert.ok((await complete(model + expression)).some(({ label }) => label === "append"), expression);
  }
  assert.ok((await complete(model + "box.read('x').")).some(({ label }) => label === "split"));
});

test("Python infers list elements in loops and subscripts and keeps the list type for slices", async () => {
  for (const expression of [
    "def process(boxes: list[Box]):\n    for item in boxes:\n        item.",
    "boxes = [Box(str(n)) for n in range(3)]\nboxes[0].",
  ]) {
    assert.ok((await complete(model + expression)).some(({ label }) => label === "put"));
  }
  const slice = await complete(model + "boxes: list[Box] = []\nboxes[:].");
  assert.ok(slice.some(({ label }) => label === "append"));
});

test("Python indexes mixed literals by position and preserves nested types", async () => {
  for (const [source, method, absent] of [
    ["a=[[],{}]\na[0].", "append", "keys"],
    ["a=[[],{}]\na[1].", "keys", "append"],
    ["a: list = [[],{}]\na[1].", "keys", "append"],
    ["a=[[],{}]\na[0]={}\na[0].", "keys", "append"],
    ["a=[]\na.append([])\na[0].", "append"],
    ["a=[[],{}]\na.reverse()\na[0].", undefined, "append"],
    ["a=[[],{}]\nb=a[-1]\nb.", "get", "append"],
    ["a=[[],{}]\na[i].", undefined, "append"],
    ["a=[[],[]]\na[i].", "append"],
    ["a=[[],{}]\na[2].", undefined, "keys"],
    ["a=([{'key': []}], {})\na[0][0][\"key\"].", "append"],
    ["def f(a: list[dict[str, list[int]]]):\n    a[i][k].", "append"],
    ["def f(a: tuple[list[int],dict[str,int]]):\n    a[1].", "keys"],
    ["def f(): return [[],{}]\nf()[0].", "append"],
    ["a = [[{}] for _ in range(10)]\na[i][0].", "keys"],
  ]) {
    const labels = (await complete(source)).map(option => option.label);
    if (method) assert.ok(labels.includes(method), source);
    if (absent) assert.ok(!labels.includes(absent), source);
  }
});

test("Python infers simple returns but does not guess between branches", async () => {
  const direct = await complete(model + "def make():\n    return Box('x')\nmake().");
  assert.ok(direct.some(({ label }) => label === "put"));
  const ambiguous = await complete(model + "def make(ok):\n    if ok: return box\n    return []\nmake(1).");
  assert.deepEqual(ambiguous, []);
});

test("Python resolves later methods, class methods and static methods while editing a class", async () => {
  const source = `class Queue:
    @classmethod
    def build(cls):
        cls.
    @staticmethod
    def top(values: list[int]) -> int:
        return values[0]
    def __init__(self):
        self.pending = []
`;
  const items = await complete(source, source.indexOf("cls.") + 4);
  assert.equal(items.find(({ label }) => label === "top").detail, "(values: list[int]) -> int");
  assert.ok(!items.some(({ label }) => label === "pending"));
});

test("Python handles shadowing, aliases, partial input and non-code positions", async () => {
  for (const expression of ["box = unknown\nbox.", "def f(box):\n    box.", "# box.", 'text = "box.']) {
    assert.deepEqual(await complete(model + expression), [], expression);
  }
  const local = await complete("def gcd(x, y): pass\ngc");
  assert.deepEqual(local.filter(({ label }) => label === "gcd").map(({ detail }) => detail), ["(x, y)"]);
  const imported = await complete("from sys import stdin as stream\nstream.buffer.re");
  assert.ok(imported.some(({ label }) => label === "read"));
  const overridden = await complete("import math as box\n" + model + "box.pu");
  assert.ok(overridden.some(({ label }) => label === "put"));
  assert.ok(!overridden.some(({ label }) => label === "sqrt"));
});

const solution = `class Solution:
    def minMalwareSpread(self, graph: list[list[int]], initial: list[int]) -> int:
        return min(initial)
`;

test("Python highlights the second argument and prefers matching locals and keyword arguments", async () => {
  const source = "Solution().minMalwareSpread(graph,init";
  const call = callAtCursor(solution + source + "|)");
  assert.equal(call.active.text, "initial: list[int]");
  assert.equal(call.result, "int");
  assert.deepEqual(call.params.map(({ name }) => name), ["graph", "initial"]);
  for (const prefix of ["i", "in", "ini", "init"]) {
    const partial = solution + "Solution().minMalwareSpread(graph," + prefix;
    assert.deepEqual((await complete(partial)).map(({ label }) => label), ["initial="]);
    assert.equal(callAtCursor(partial + "|").active.name, "initial");
  }
  const options = await complete(solution + "initial = [0]\n" + source);
  assert.deepEqual(options.map(({ label }) => label), ["initial", "initial="]);
  assert.ok(options[0].boost > options[1].boost);
});

test("Python follows nested calls, constructors and explicitly supplied receivers", () => {
  assert.equal(callAtCursor(model + "Box(|)").active.name, "title");
  assert.equal(callAtCursor(model + "Box.put(|)").active.name, "self");
  assert.equal(callAtCursor(model + "box.put(box.read(|))").active.name, "key");
  assert.equal(callAtCursor(model + "box.put(box.read('x')|)").active.name, "value");
  assert.equal(callAtCursor(model + "box.put(1)|"), undefined);
});

test("Python respects positional-only, keyword-only and already supplied arguments", () => {
  const signature = "def f(a, /, b=(1,2), *, c: int = 3, **rest): pass\n";
  const first = callAtCursor(signature + "f(|)");
  assert.deepEqual(first.keywords.map(({ name }) => name), ["b", "c"]);
  assert.equal(first.params[2].text, "b=(1,2)");
  assert.equal(callAtCursor(signature + "f([1, 2], b=4, |").active.name, "c");
  assert.equal(callAtCursor(signature + "f(1, c=|)").active.name, "c");
  assert.equal(callAtCursor(signature + "f(1, other=|)").active.name, "rest");
  assert.deepEqual(callAtCursor(signature + "f(1, c=4, |)").keywords.map(({ name }) => name), ["b"]);
});
