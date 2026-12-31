import assert from "node:assert/strict";
import { test } from "node:test";
import { activePointers, categoryColor, graphColors, graphVariables, stateLabel, statePalette, stateTextColor, vertexStates } from "../src/features/problem/visualization/graphOptions.ts";

const integer = (name, value) => ({ name, value: String(value), type: "int" });
const locals = (variables, scope = "1:0:walk") => graphVariables(variables, scope, false).pointers;
const globals = (variables) => graphVariables(variables, "1:global", true).pointers;

function list(values) {
  return values.map((value, index) => integer(`[${index}]`, value));
}

test("State bindings follow a named container across stops, excluding the graph and internal objects", () => {
  const vis = { name: "vis", type: "list", reference: 8, value: "[False, True]" };
  const variables = [vis, { ...vis, name: "g", reference: 9 }, { ...vis, name: "__x__", group: "special" },
    { ...vis, name: "module", type: "module" }, integer("other", 1)];
  const { lists } = graphVariables(variables, "1:0:walk", false, 9);
  assert.equal(lists.length, 1);
  for (const type of ["tuple", "bool [200]", "int [3]", "std::vector<int>", "const std::vector<bool, std::allocator<bool> > &"]) {
    const [next] = graphVariables([{ ...vis, type, reference: 33 }], "1:0:walk", false).lists;
    assert.equal(next.key, lists[0].key);
    assert.equal(next.reference, 33);
  }
  assert.notEqual(graphVariables([vis], "1:global", true).lists[0].key, lists[0].key);
  assert.notEqual(graphVariables([vis], "1:0:other", false).lists[0].key, lists[0].key);
});

test("Both debugger boolean conventions leave false unpainted, including all-false and all-true arrays", () => {
  for (const values of [["True", "False"], ["true", "false"], ["False", "False"], ["true", "true"]]) {
    const states = vertexStates([0, 1], list(values));
    assert.equal(states.boolean, true);
    const palette = statePalette(states, new Map([[0, "#888888"], [1, "#224466"]]));
    assert.equal(palette.has(0), false);
    for (const [id, code] of states.values) {
      const visited = values[id].toLowerCase() === "true";
      assert.equal(palette.get(code), visited ? "#224466" : undefined);
      assert.equal(stateLabel(code, states.boolean), visited ? "True" : "False");
    }
  }
});

test("Colors follow state values across steps and index the array by vertex ID", () => {
  const states = vertexStates([1, 3, 4, 5, 6, 99], list([555, 0, 666, 1, 2, 2, -1]));
  assert.deepEqual([...states.values], [[1, 0], [3, 1], [4, 2], [5, 2], [6, -1]]);
  const colors = statePalette(states, new Map());
  assert.deepEqual([...colors.keys()], [-1, 1, 2]);
  assert.equal(new Set(colors.values()).size, 3);
  const next = statePalette(vertexStates([0, 1], list([2, 1])), new Map([[2, "#ffaa66"]]));
  assert.equal(next.get(1), colors.get(1));
  assert.equal(next.get(2), "#ffaa66");
  assert.equal(stateTextColor("#ffffff"), "#000000");
  assert.equal(stateTextColor("#000000"), "#ffffff");
});

test("Infinite distances remain numeric vertex states and keep their colors across steps", () => {
  const rows = list([0, "inf", "inf", "-inf", 2.5]).map(row => ({ ...row, type: "float" }));
  const states = vertexStates([0, 1, 2, 3, 4], rows);
  assert.equal(states.boolean, false);
  assert.deepEqual([...states.values.values()], [0, Infinity, Infinity, -Infinity, 2.5]);
  assert.equal(stateLabel(states.values.get(1), states.boolean), "inf");
  assert.equal(stateLabel(states.values.get(3), states.boolean), "-inf");
  const colors = statePalette(states, new Map([[Infinity, "#224466"]]));
  assert.deepEqual([...colors.keys()], [-Infinity, 2.5, Infinity]);
  assert.equal(colors.get(Infinity), "#224466");
  const next = vertexStates([0, 1, 2, 3, 4], list([0, 7, "+INF", "-Infinity", 2.5]));
  assert.equal(next.values.get(1), 7);
  assert.equal(next.values.get(2), Infinity);
  assert.equal(next.values.get(3), -Infinity);
  assert.equal(statePalette(next, new Map()).get(-Infinity), colors.get(-Infinity));
});

test("Invalid state data cannot color vertices or masquerade as a zero", () => {
  for (const value of ["", "'1'", "'inf'", "nan", "1e999", "0xff", "…", "[0]"]) {
    assert.equal(vertexStates([0], list([value])), undefined);
  }
  assert.equal(vertexStates([0], [{ ...list([0])[0], reference: 3 }]), undefined);
  assert.equal(vertexStates([0], [{ ...list([0])[0], name: "[1]" }]), undefined);
  assert.equal(vertexStates([0], []).values.size, 0);
});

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
