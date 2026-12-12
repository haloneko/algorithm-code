import assert from "node:assert/strict";
import { test } from "node:test";
import { activePointers, categoryColor, graphColors, pointerVariables } from "../src/features/problem/visualization/graphOptions.ts";

const integer = (name, value) => ({ name, value: String(value), type: "int" });
const locals = (variables, scope = "1:0:walk") => pointerVariables(variables, scope, false);
const globals = (variables) => pointerVariables(variables, "1:global", true);

test("Pointer choices retain signed integers but exclude containers, strings, special variables and unsafe IDs", () => {
  const choices = locals([
    integer("u", 0), integer("v", -1), integer("limit", Number.MAX_SAFE_INTEGER + 1),
    { ...integer("field", 1), reference: 7 }, { ...integer("__line__", 3), group: "special" },
    { name: "value", value: "'5'", type: "str" }, { name: "weight", value: "1.25", type: "double" },
  ]);
  assert.deepEqual(choices.map(({ name, vertex }) => [name, vertex]), [["u", 0], ["v", -1]]);
});

test("Pointers follow the variable across stops and do not retain a stale or out-of-range vertex", () => {
  const [variable] = locals([integer("u", 0)]);
  const bindings = [{ ...variable, color: "#ee6677" }];
  const resolve = (variables) => activePointers(bindings, variables, [0, 4, 9]);
  assert.deepEqual(resolve(locals([integer("other", 1), integer("u", 4)])),
    [{ key: variable.key, vertex: 4, color: "#ee6677", name: "u" }]);
  assert.deepEqual(resolve(locals([integer("u", -1)])), []);
  assert.deepEqual(resolve(locals([integer("u", 1)])), []);
  assert.deepEqual(resolve(locals([integer("u", 4)], "1:1:walk")), []);
  assert.deepEqual(resolve(globals([integer("u", 4)])), []);
  assert.deepEqual(resolve([]), []);
  assert.equal(resolve(locals([integer("u", 0)]))[0].vertex, 0);
});

test("Same-name globals and shadowed locals can point to different vertices", () => {
  const current = [...locals([integer("v", 0), integer("v", 1)]), ...globals([integer("v", 2)])];
  const bindings = current.map((variable) => ({ ...variable, color: "#4477ee" }));
  const next = [...globals([integer("v", 1)]), ...locals([integer("v", 2), integer("v", 0)])];
  assert.deepEqual(activePointers(bindings, next, [0, 1, 2]).map(({ vertex }) => vertex), [2, 0, 1]);
  assert.equal(new Set(current.map((v) => v.name)).size, 3);
});

test("Color labels have stable swatches independent of edge order, with per-value overrides", () => {
  const edges = [{ color: "2" }, { color: "0" }, {}, { color: "2" }, { color: "red" }];
  const first = graphColors({ edges }, new Map());
  const next = graphColors({ edges: edges.slice().reverse() }, new Map([["0", "#3399ff"]]));
  assert.equal(first.size, 3);
  assert.notEqual(first.get("0"), first.get("2"));
  assert.equal(first.get("2"), next.get("2"));
  assert.equal(next.get("0"), "#3399ff");
  assert.equal(next.get("red"), categoryColor("Red"));
  assert.equal(categoryColor("#F0b"), "#ff00bb");
  assert.equal(categoryColor("#2FA901"), "#2fa901");
  for (const value of ["a", "0", "π", "var(--x)", "url(#test)", "constructor", "rgb(0,0,0)"]) {
    assert.match(categoryColor(value), /^#[0-9a-f]{6}$/);
  }
});
