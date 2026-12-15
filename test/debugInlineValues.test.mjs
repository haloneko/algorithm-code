import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { loadModules } from "./loadModules.mjs";

const [{ inlineValues, assignmentTargets }, { codeLanguageExtensions }, { InlineSteps }] = await loadModules(
  "/src/features/problem/debugInlineValues.ts", "/src/shared/editor/languageSupport.ts",
  "/src/features/problem/inlineSteps.ts",
);

function atBreakpoint(state, line, variables) {
  const steps = new InlineSteps(n => assignmentTargets(state, n));
  const history = steps.pause([{ id: 0, name: "solve", line }], variables, false);
  return inlineValues(state, line, variables, history);
}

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
    const rows = atBreakpoint(state, 6, vars);
    assert.deepEqual([...rows].map(([pos, values]) => [state.doc.lineAt(pos).number, values.map(v => v.name)]),
      [[5, ["y"]], [4, ["x"]]]);
    for (const pos of rows.keys()) assert.equal(pos, state.doc.lineAt(pos).to);
  });
  test(language + " inline values follow frame changes and skip missing snapshots", () => {
    assert.deepEqual([...atBreakpoint(state, 6, vars).keys()], [state.doc.line(5).to, state.doc.line(4).to]);
    assert.equal(atBreakpoint(state, 4, vars).size, 0);
    const edited = state.update({ changes: { from: 0, insert: "\n" } }).state;
    assert.deepEqual([...atBreakpoint(edited, 6, vars).keys()], [edited.doc.line(5).to]);
    assert.equal(atBreakpoint(state, 5, vars).get(state.doc.line(4).to)[0].value, "4");
    assert.equal(atBreakpoint(state, 5, [{...vars[2], value: "5"}]).get(state.doc.line(4).to)[0].value, "5");
    assert.equal(atBreakpoint(state, 5, []).size, 0);
    assert.equal(atBreakpoint(state, 8, vars).size, 0);
  });
}

function assignments(language, lines) {
  const state = EditorState.create({ doc: lines.join("\n"), extensions: codeLanguageExtensions(language) });
  return [...assignmentTargets(state, lines.length)];
}

test("Python indexes repeated writes and ignores member writes", () => {
  assert.deepEqual(assignments("python", [
    "a = [1, 2, 3]", "n = len(a)", "total = 0", "for i in range(n):",
    "    total += a[i]", "    obj.b = src", "    src[j] = total", "print(total)",
  ]), [[1, ["a"]], [2, ["n"]], [3, ["total"]], [4, ["i"]], [5, ["total"]]]);
  assert.deepEqual(assignments("python", ["a, b = src", "i = j = n", "total += n", "print(src)"]),
    [[1, ["a", "b"]], [2, ["i", "j"]], [3, ["total"]]]);
});

test("C++ distinguishes initializers, loop bindings and updates from their operands", () => {
  assert.deepEqual(assignments("cpp", [
    "void f(){", "int a = n, b = a;", "int total;", "total = 0;",
    "for (int i=0; i<n; ++i) total += src[i];", "for (auto &j : src) obj.b = j;",
    "src[n] = total;", "print(total);", "}",
  ]), [[2, ["a", "b"]], [4, ["total"]], [5, ["i", "total"]], [6, ["j"]]]);
  assert.deepEqual(assignments("cpp", ["void f(){", "auto [a,b] = src;", "++i;", "total += n;", "}"]),
    [[2, ["a", "b"]], [3, ["i"]], [4, ["total"]]]);
});

const a = value => ({ name: "a", value: String(value), type: "int" });
const frame = (line, id = 0, name = "main") => ({ line, id, name });

test("A Python stop renders executed writes only, highlighting the most recent change", () => {
  const state = EditorState.create({ doc: "a=1\na+=1\na-=1\npass" });
  const history = [1, 2, 1].map((value, index) => ({ line: index + 1, variables: [a(value)] }));
  const current = { ...a(1), previous: a(2) };
  const rows = inlineValues(state, 4, [current], history);
  const value = line => rows.get(state.doc.line(line).to)?.[0];
  assert.deepEqual([1, 2, 3, 4].map(line => value(line)?.value), ["1", "2", "1", undefined]);
  assert.ok(value(3).previous);
  assert.equal(value(1).previous, undefined);
  assert.equal(inlineValues(state, 4, [current], []).size, 0);
  assert.equal(inlineValues(state, 4, [], [history[1]]).size, 1);
});

test("C++ steps freeze repeated assignments, refresh loop rows and isolate recursive calls", () => {
  const state = EditorState.create({ doc: "int main(){\nint a=1;\na+=1;\n--a;\nreturn a;\n}",
    extensions: codeLanguageExtensions("cpp") });
  const steps = new InlineSteps(line => assignmentTargets(state, line));
  const pause = (line, value, step = true) => steps.pause([frame(line)], [a(value)], step);
  assert.deepEqual(pause(2, 0, false), []);
  assert.deepEqual(pause(3, 1), [{ line: 2, variables: [a(1)] }]);
  pause(4, 2);
  const snapshot = pause(5, 1);
  assert.deepEqual(snapshot.map(row => row.variables[0].value), ["1", "2", "1"]);
  assert.deepEqual(steps.pause([frame(2), frame(5, 1)], [a(99)], true), []);
  assert.deepEqual(steps.inspect(1, [a(1)]), snapshot);
  pause(3, 1);
  const next = pause(4, 7);
  assert.equal(next.length, 3);
  assert.deepEqual(next.at(-1), { line: 3, variables: [a(7)] });
  assert.equal(snapshot[1].variables[0].value, "2");
  assert.equal(atBreakpoint(state, 5, [a(1)]).size, 0);
});
