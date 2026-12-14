import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { loadModules } from "./loadModules.mjs";

const [{ inlineValues }, { codeLanguageExtensions }] = await loadModules(
  "/src/features/problem/debugInlineValues.ts", "/src/shared/editor/languageSupport.ts",
);

for (const language of ["python", "cpp"]) {
  const doc = language === "python" ? [
    "def other():", "    hidden = 9", "def solve(n):", "    x = n",
    "    y = x + x", "    print(y, obj.hidden, 'text') # ignored", "    print(n)",
  ] : [
    "void other(){", "    int hidden = 9; }", "void solve(int n){", "    int x = n;",
    "    int y = x + x;", '    print(y, obj.hidden, "text"); // ignored', "    print(n); }",
  ];
  const state = EditorState.create({ doc: doc.join("\n"), extensions: codeLanguageExtensions(language) });
  const vars = ["hidden", "n", "x", "y", "text", "ignored", "print"].map(name => ({
    name, type: "int", value: "4", group: name === "print" ? "function" : undefined,
  }));
  test(language + " shows only assignment targets, excluding arguments, reads and other functions", () => {
    const rows = inlineValues(state, 6, vars);
    assert.deepEqual([...rows].map(([pos, values]) => [state.doc.lineAt(pos).number, values.map(v => v.name)]),
      [[4, ["x"]], [5, ["y"]]]);
    for (const pos of rows.keys()) assert.equal(pos, state.doc.lineAt(pos).to);
  });
  test(language + " inline values follow frame changes and skip missing snapshots", () => {
    assert.deepEqual([...inlineValues(state, 6, vars).keys()], [state.doc.line(4).to, state.doc.line(5).to]);
    assert.deepEqual([...inlineValues(state, 4, vars).keys()], [state.doc.line(4).to]);
    const edited = state.update({ changes: { from: 0, insert: "\n" } }).state;
    assert.deepEqual([...inlineValues(edited, 5, vars).keys()], [edited.doc.line(5).to]);
    assert.equal(inlineValues(state, 4, vars).get(state.doc.line(4).to)[0].value, "4");
    assert.equal(inlineValues(state, 4, [{...vars[2], value: "5"}]).get(state.doc.line(4).to)[0].value, "5");
    assert.equal(inlineValues(state, 4, []).size, 0);
    assert.equal(inlineValues(state, 8, vars).size, 0);
  });
}

function assignments(language, lines) {
  const state = EditorState.create({ doc: lines.join("\n"), extensions: codeLanguageExtensions(language) });
  const vars = "a b i j n total obj src".split(" ").map(name => ({ name, type: "int", value: "4" }));
  return [...inlineValues(state, lines.length, vars)].map(([pos, values]) =>
    [state.doc.lineAt(pos).number, values.map(v => v.name)]);
}

test("Python keeps the first assignment stable across loop updates and ignores member writes", () => {
  assert.deepEqual(assignments("python", [
    "a = [1, 2, 3]", "n = len(a)", "total = 0", "for i in range(n):",
    "    total += a[i]", "    obj.b = src", "    src[j] = total", "print(total)",
  ]), [[1, ["a"]], [2, ["n"]], [3, ["total"]], [4, ["i"]]]);
  assert.deepEqual(assignments("python", ["a, b = src", "i = j = n", "total += n", "print(src)"]),
    [[1, ["a", "b"]], [2, ["i", "j"]], [3, ["total"]]]);
});

test("C++ distinguishes initializers, loop bindings and updates from their operands", () => {
  assert.deepEqual(assignments("cpp", [
    "void f(){", "int a = n, b = a;", "int total;", "total = 0;",
    "for (int i=0; i<n; ++i) total += src[i];", "for (auto &j : src) obj.b = j;",
    "src[n] = total;", "print(total);", "}",
  ]), [[2, ["a", "b"]], [4, ["total"]], [5, ["i"]], [6, ["j"]]]);
  assert.deepEqual(assignments("cpp", ["void f(){", "auto [a,b] = src;", "++i;", "total += n;", "}"]),
    [[2, ["a", "b"]], [3, ["i"]], [4, ["total"]]]);
});
