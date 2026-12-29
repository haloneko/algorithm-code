import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { loadModules } from "./loadModules.mjs";
import { variableTooltipLayout } from "../src/features/problem/variableTooltip.ts";

test("Sidebar previews open to the right of the pointer and leave the downward path clear", () => {
  const area = { left: 4, right: 720, top: 120, bottom: 420 };
  for (const x of [76, 170, 296]) {
    const below = variableTooltipLayout(area, { x, y: 160 });
    assert.equal(below.left, x + 6);
    assert.equal(below.top, 166);
    assert.equal(below.maxHeight, 100);
    assert.equal(below.maxWidth, Math.min(480, area.right - below.left));
  }
  const above = variableTooltipLayout(area, { x: 170, y: 410 });
  assert.equal(above.bottom, 404);
  assert.equal(above.left, 176);
  assert.equal(variableTooltipLayout({ ...area, bottom: 180 }, { x: 170, y: 160 }), undefined);
});

const [{ debugValueAt }, { codeLanguageExtensions }] = await loadModules(
  "/src/features/problem/debugHover.ts", "/src/shared/editor/languageSupport.ts",
);

function hover(language, source, snapshot, signal = new AbortController().signal, side = 1) {
  const pos = source.indexOf("|");
  const state = EditorState.create({ doc: source.replace("|", ""), extensions: codeLanguageExtensions(language) });
  return debugValueAt(state, pos, side, snapshot, signal);
}

for (const language of ["python", "cpp"]) {
  const source = expr => language === "cpp" ? "void f(){ " + expr + "; }" : expr;
  test(language + " hover reads locals before globals and stops searching after a match", async () => {
    const calls = [];
    const pages = {
      1: [{ name: "count", type: "int", value: "5" }, { nextReference: 2 }],
      2: [{ name: "other", type: "int", value: "4" }],
      3: [{ name: "count", type: "int", value: "99" }, { name: "total", type: "int", value: "100" }],
    };
    const snapshot = { variables: [{ nextReference: 1 }], globalsReference: 3,
      async loadVariableChildren(id) { calls.push(id); return pages[id]; } };
    assert.equal((await hover(language, source("|count"), snapshot)).variable.value, "5");
    assert.deepEqual(calls, [1]);
    assert.equal((await hover(language, source("total|"), snapshot, undefined, -1)).variable.value, "100");
    assert.deepEqual(calls, [1, 1, 2, 3]);
  });

  test(language + " hover resolves indexed values and fields without evaluating calls", async () => {
    const snapshot = {
      variables: [{ name: "a", reference: 1, value: "[...]" }, { name: "i", type: "int", value: "1" }],
      async loadVariableChildren(id) {
        return id === 1 ? [{ name: "[1]", value: "{...}", reference: 2 }] : [{ name: "cost", value: "42" }];
      },
    };
    for (const [expr, name, value] of [
      ["|a[i]", "a", "[...]"], ["a[|i]", "i", "1"], ["a[i|]", "a[i]", "{...}"],
      ["a[|1]", "a[1]", "{...}"], ["a[i].co|st", "a[i].cost", "42"],
    ]) {
      const result = await hover(language, source(expr), snapshot);
      assert.equal(result?.name, name, expr);
      assert.equal(result?.variable.value, value);
    }
    for (const expr of ['"|i"', "a[f()|]", "f().|cost", "a[i+1|]", language === "cpp" ? "// |i" : "# |i"]) {
      assert.equal(await hover(language, source(expr), snapshot), undefined, expr);
    }
  });
}

test("Hover discards late replies after stepping or switching stack frames", async () => {
  const controller = new AbortController();
  const snapshot = { variables: [], globalsReference: 1, async loadVariableChildren() {
    controller.abort();
    return [{ name: "count", type: "int", value: "1" }];
  } };
  assert.equal(await hover("python", "co|unt", snapshot, controller.signal), undefined);
});

test("Python hover recognizes Unicode variable names", async () => {
  const result = await hover("python", "print(总|和)", { variables: [{ name: "总和", type: "int", value: "42" }] });
  assert.equal(result.variable.value, "42");
});
