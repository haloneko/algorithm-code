import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModules } from "./loadModules.mjs";
import { activePointers, boundVariable, defaultGraphOptions, graphVariables, pointerBinding, stateBinding } from "../src/features/problem/visualization/graphOptions.ts";

const [{ debugVariableScope, readVariableScopes }] = await loadModules("/src/features/problem/debugScopes.ts");
const graph = (reference) => ({ name: "g", type: "list", value: "[…]", reference });
const variables = (ref, u) => [graph(ref), { ...graph(ref + 1), name: "vis" }, { name: "u", type: "int", value: String(u) }];
const stack = (...names) => ({
  launchId: 1, language: "python", selectedFrame: 0,
  frames: names.map((name, id) => ({ id, name, line: 20 + id })),
  loadFrameVariables: async () => assert.fail("unexpected background frame"),
  loadVariableChildren: async () => assert.fail("unexpected variable read"),
});
const binding = (scope, rawName = "g", range = "fixed") => ({ scope, rawName, range });
const read = (pause, primary, bindings = [], includeGlobals = false) =>
  readVariableScopes(pause, primary, bindings, new AbortController().signal, includeGlobals);
const lookup = ({ sources, resolveScope }, item) =>
  sources.get(resolveScope(item))?.rows.find((row) => row.name === item.rawName);
const pointer = (scope) => pointerBinding(graphVariables(variables(10, 1), scope, false).pointers[0], "#f00");
function vertices({ sources, resolveScope }, ...bindings) {
  const global = resolveScope(binding("", "u", "global"));
  const choices = [...sources].flatMap(([scope, { rows, frame }]) =>
    graphVariables(rows, scope, scope === global, undefined, frame).pointers);
  return activePointers(bindings, choices, [0, 1, 2, 3], resolveScope).map(({ vertex }) => vertex);
}

test("A module graph and its visit list stay global while the default pointer follows a parameter", async () => {
  const top = { ...stack("<module>"), variables: variables(10, 0), globalsReference: 9 };
  const scope = debugVariableScope(top);
  assert.equal(scope, debugVariableScope(top, true));
  assert.equal((await read(top, binding(scope))).sources.size, 1);
  const original = graphVariables(top.variables, scope, true, 10);
  const states = stateBinding(original.lists[0]);
  const u = pointerBinding(original.pointers[0], "#112233");
  assert.equal(defaultGraphOptions.graphRange, "fixed");
  assert.equal(states.range, "global");
  assert.equal(u.range, "visible");
  const inner = { ...stack("walk", "<module>"), variables: variables(30, 9), globalsReference: 19,
    loadVariableChildren: async (ref) => {
      assert.equal(ref, 19);
      return variables(20, 1);
    } };
  const result = await read(inner, binding(scope), [states, u]);
  const { sources, resolveScope } = result;
  assert.equal(sources.get(scope).rows[0].reference, 20);
  assert.equal(sources.get(debugVariableScope(inner)).rows[0].reference, 30);
  const updated = graphVariables(sources.get(scope).rows, scope, true, 20);
  const local = graphVariables(inner.variables, debugVariableScope(inner), false, 30);
  const lists = [...local.lists, ...updated.lists];
  assert.equal(boundVariable(states, lists, resolveScope).reference, 21);
  assert.equal(boundVariable({ ...states, range: "visible" }, lists, resolveScope).reference, 31);
  assert.equal(stateBinding(local.lists[0]).range, "fixed");
  const explicitGlobal = pointerBinding(updated.pointers[0], "#334455", resolveScope);
  assert.equal(explicitGlobal.range, "global");
  const pointers = activePointers([u, explicitGlobal], [...local.pointers, ...updated.pointers], [0, 1, 9], resolveScope);
  assert.deepEqual(pointers.map(({ name, vertex }) => [name, vertex]), [["u", 9], ["::u", 1]]);
  assert.equal(debugVariableScope({ ...inner, selectedFrame: 1 }), scope);
  assert.equal(debugVariableScope({ ...top, sessionId: 9 }), scope, "restarting keeps the graph bound to the same launch");
  assert.notEqual(debugVariableScope({ ...top, launchId: 2 }), scope);
});

test("Recursion keeps the original frame, reads its continuation once, and releases it on return", async () => {
  const owner = debugVariableScope(stack("dfs", "<module>"));
  const reads = [];
  const recursive = { ...stack("dfs", "dfs", "dfs", "<module>"), variables: [graph(90)],
    loadFrameVariables: async (id) => { reads.push(id); return [{ name: "…", nextReference: 5 }]; },
    loadVariableChildren: async (ref) => { reads.push(ref); return [graph(20)]; } };
  assert.notEqual(debugVariableScope(recursive), owner);
  assert.equal(debugVariableScope({ ...recursive, selectedFrame: 2 }), owner);
  const { sources } = await read(recursive, binding(owner), [binding(owner, "u")]);
  assert.deepEqual(reads, [2, 5]);
  assert.equal(sources.get(owner).rows[0].reference, 20);
  const returned = await read({ ...stack("<module>"), variables: [graph(40)] }, binding(owner));
  assert.equal(returned.sources.has(owner), false);
});

test("C++ frame IDs can have gaps and a selected caller can still inspect a bound callee", async () => {
  const main = debugVariableScope({ ...stack("main"), language: "cpp" });
  const pause = { ...stack("visit", "main"), language: "cpp", selectedFrame: 3,
    frames: [{ name: "visit", id: 3, line: 7 }, { name: "main", id: 5, line: 22 }],
    loadFrameVariables: async (id) => [graph(id)] };
  const callee = debugVariableScope(pause);
  assert.equal((await read(pause, binding(main))).sources.get(main).rows[0].reference, 5);
  const caller = { ...pause, selectedFrame: 5 };
  assert.equal(debugVariableScope(caller), main);
  assert.equal((await read(caller, binding(main), [binding(callee, "u")])).sources.get(callee).rows[0].reference, 3);
});

test("Visible pointers follow the selected recursive frame while fixed pointers stay with the graph", async () => {
  const owner = debugVariableScope(stack("dfs", "<module>"));
  const visible = pointer(owner);
  const fixed = { ...visible, range: "fixed" };
  const reads = [];
  const pause = { ...stack("dfs", "dfs", "dfs", "<module>"), globalsReference: 90,
    loadFrameVariables: async (id) => { reads.push(id); return variables(10, 1); },
    loadVariableChildren: async (ref) => { reads.push(ref); return variables(90, 9); } };
  for (const [selectedFrame, u] of [[0, 3], [1, 2]]) {
    const selected = { ...pause, selectedFrame, variables: variables(30, u) };
    const result = await read(selected, binding(owner), [visible, fixed]);
    assert.equal(result.primaryScope, owner);
    assert.equal(result.resolveScope(visible), debugVariableScope(selected));
    assert.deepEqual(vertices(result, visible, fixed), [u, 1]);
  }
  assert.deepEqual(reads, [2, 2]);
});

test("A visible pointer missing locally falls back to globals, never to a live caller", async () => {
  const owner = debugVariableScope(stack("main"));
  const visible = pointer(owner);
  const reads = [];
  const pause = { ...stack("visit", "walk", "main"), variables: [], globalsReference: 9,
    loadFrameVariables: async (id) => { reads.push(id); return variables(10, 1); },
    loadVariableChildren: async (ref) => { reads.push(ref); return variables(20, 2); } };
  const result = await read(pause, binding(owner), [visible]);
  assert.equal(result.resolveScope(visible), debugVariableScope(pause, true));
  assert.deepEqual(vertices(result, visible), [2]);
  assert.deepEqual(reads, [2, 9]);
  const missing = await read({ ...pause, globalsReference: undefined }, binding(owner), [visible]);
  assert.deepEqual(vertices(missing, visible), []);
});

test("A non-integer local on a later page shadows a global pointer even when globals are loaded", async () => {
  const reads = [];
  const pause = { ...stack("walk", "<module>"), variables: [graph(10), { name: "…", nextReference: 5 }],
    globalsReference: 9, loadVariableChildren: async (ref) => {
      reads.push(ref);
      return ref === 5 ? [{ name: "u", type: "str", value: "'hidden'" }] : variables(20, 2);
    } };
  const current = debugVariableScope(pause);
  const visible = pointer(current);
  const global = { ...visible, range: "global" };
  const localOnly = await read(pause, binding(current), [visible]);
  assert.equal(localOnly.resolveScope(visible), current);
  assert.deepEqual(reads, [5]);
  const both = await read(pause, binding(current), [visible, global]);
  assert.equal(both.resolveScope(visible), current);
  assert.equal(lookup(both, visible).type, "str");
  assert.deepEqual(vertices(both, visible), []);
  assert.deepEqual(vertices(both, global), [2]);
  assert.deepEqual(reads, [5, 5, 9]);
});

test("Switching graph range changes its source independently of a visible state list", async () => {
  const owner = debugVariableScope(stack("main"));
  const reads = [];
  const pause = { ...stack("walk", "main"), variables: variables(20, 2), globalsReference: 9,
    loadFrameVariables: async (id) => { reads.push(id); return variables(10, 1); },
    loadVariableChildren: async (ref) => { reads.push(ref); return variables(30, 3); } };
  const states = binding(owner, "vis", "visible");
  for (const [range, scope, ref] of [["fixed", owner, 10], ["visible", debugVariableScope(pause), 20],
    ["global", debugVariableScope(pause, true), 30]]) {
    const result = await read(pause, binding(owner, "g", range), [states]);
    assert.equal(result.primaryScope, scope);
    assert.equal(result.sources.get(scope).rows[0].reference, ref);
    assert.equal(lookup(result, states).reference, 21);
  }
  assert.deepEqual(reads, [1, 9]);
});

test("Global reads are opt-in and only fail the graph if its own range needs globals", async () => {
  const reads = [];
  const pause = { ...stack("visit", "main"), variables: [graph(10)], globalsReference: 9,
    loadVariableChildren: async (ref) => { reads.push(ref); throw new Error("globals unavailable"); } };
  const graphBinding = binding(debugVariableScope(pause), "g", "visible");
  const local = await read(pause, graphBinding);
  assert.equal(local.globalsFailed, false);
  assert.deepEqual(reads, []);
  const settings = await read(pause, graphBinding, [], true);
  assert.equal(settings.globalsFailed, true);
  assert.equal(lookup(settings, graphBinding).reference, 10);
  await assert.rejects(read({ ...pause, variables: [] }, graphBinding), /globals unavailable/);
  assert.deepEqual(reads, [9, 9]);
});
