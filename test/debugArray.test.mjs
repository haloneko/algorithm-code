import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModules } from "./loadModules.mjs";

const base = "/src/features/problem/visualization/";
const [{ loadGraph, sameGraph }, { arrayBounds, arrayEntries, visibleRange }, { graphVariables, stateBinding }] =
  await loadModules(base + "graphData.ts", base + "arrayModel.ts", base + "graphOptions.ts");

const signal = new AbortController().signal;
const list = { type: "list", value: "[...]", reference: 1 };

test("Array preview reads paged scalar values without converting large integers", async () => {
  const rows = Array.from({ length: 301 }, (_, i) => ({ name: "[" + i + "]", value: String(i), type: "int" }));
  rows[300].value = "9223372036854775807";
  const load = () => loadGraph(list, "array", async ref => ref === 1 ?
    [...rows.slice(0, 128), { name: "…", nextReference: 2 }] : rows.slice(128), signal);
  const graph = await load();
  assert.equal(graph.nodes.length, 301);
  assert.equal(graph.cells[300], "9223372036854775807");
  assert.equal(sameGraph(graph, await load()), true);
  rows[300].value = "1";
  assert.equal(sameGraph(graph, await load()), false);
  assert.equal(sameGraph(graph, { ...graph, cells: undefined }), false);
  const visible = visibleRange(301, 640, 291 * 64, 64);
  assert.equal(visible.at(-1), 300);
  assert.ok(visible.length < 20);
});

test("Empty sequences are valid, nested lists are not scalar cells", async () => {
  const empty = { type: "deque", value: "deque([])", name: "q" };
  assert.deepEqual((await loadGraph(empty, "array", null, signal)).cells, []);
  const { lists } = graphVariables([empty], "local", false);
  assert.equal(stateBinding(lists[0]).name, "q");
  for (const row of [{ type: "list", value: "[]" }, { reference: 2 }]) {
    await assert.rejects(loadGraph(list, "array", async () => [{ ...row, name: "[0]" }], signal), { code: "invalid" });
  }
});

test("Sliding windows resolve scopes, half-open ends and active stack length per stop", () => {
  const make = (name, vertex, scope = "local") => ({ scope, rawName: name, vertex, occurrence: 0 });
  const vars = [make("l", 1), make("r", 4), make("r", 6, "global"), make("top", 2)];
  const bind = rawName => ({ rawName, range: "visible" });
  const options = { left: bind("l"), right: bind("r"), length: bind("top") };
  const local = () => "local";
  const bounds = arrayBounds(6, options, vars, local);
  assert.equal(bounds.window.first, 1);
  assert.equal(bounds.window.end, 5);
  assert.equal(bounds.length, 2);
  assert.equal(arrayBounds(6, { ...options, exclusive: true }, vars, local).window.end, 4);
  assert.equal(arrayBounds(6, options, vars, () => "global").window, undefined);
  assert.equal(arrayBounds(6, { left: options.left, exclusive: true }, vars, local).window.end, 6);
});

test("Stack and deque preserve order, duplicates, inactive capacity and invalid indices", () => {
  const cells = ["10", "10", "5"];
  const { entries, members } = arrayEntries(["2", "0", "-1", "9", "1"], cells, true, 4);
  assert.deepEqual(entries.map(entry => entry.value), ["5", "10", undefined, undefined]);
  assert.deepEqual([...members], [2, 0]);
  const values = arrayEntries(["10", "10"], cells, false, 2);
  assert.deepEqual(values.entries.map(entry => entry.value), ["10", "10"]);
  assert.equal(values.members.size, 0);
  assert.equal(arrayEntries(["2"], cells, true, 0).entries.length, 0);
});
