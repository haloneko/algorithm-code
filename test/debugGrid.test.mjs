import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModules } from "./loadModules.mjs";

const base = "/src/features/problem/visualization/";
const [{ loadGraph, sameGraph }, { gridStats, heatLevel, gridPath, gridStates, readOverlay }] =
  await loadModules(base + "graphData.ts", base + "gridModel.ts");

const signal = new AbortController().signal;
const source = { name: "dp", type: "list", reference: 1, value: "[]" };
const scalar = (v, i) => ({ name: "[" + i + "]", type: "int", value: String(v) });
const row = (i, ref) => ({ ...source, name: "[" + i + "]", reference: ref });

test("2D arrays page both axes and preserve ragged rows and exact scalar text", async () => {
  const rows = Array.from({ length: 130 }, (_, i) => row(i, i + 2));
  const values = Array.from({ length: 151 }, (_, i) => scalar(i, i));
  const more = nextReference => ({ name: "…", nextReference });
  const load = async ref => {
    if (ref === 1) return [...rows.slice(0, 128), more(900)];
    if (ref === 900) return rows.slice(128);
    if (ref === 131) return [...values.slice(0, 128), more(901)];
    if (ref === 901) return values.slice(128);
    return [scalar("9223372036854775807", 0)];
  };
  const result = await loadGraph(source, "grid", load, signal);
  assert.equal(result.grid.length, 130);
  assert.equal(result.grid[0][0], "9223372036854775807");
  assert.equal(result.grid[129][150], "150");
  assert.equal(gridStats(result.grid).count, 280);
  assert.equal(sameGraph(result, await loadGraph(source, "grid", load, signal)), true);
  values[150].value = "7";
  assert.equal(sameGraph(result, await loadGraph(source, "grid", load, signal)), false);
  assert.equal(sameGraph(result, { nodes: [], edges: [] }), false);
});

test("Grid accepts empty rows and Python maze strings, rejects truncated and nested data", async () => {
  const read = rows => loadGraph(source, "grid", async ref => ref === 1 ? rows : [row(0, 3)], signal);
  assert.deepEqual((await read([])).grid, []);
  const maze = { name: "[0]", type: "str", value: "'S.#E'" };
  assert.deepEqual((await read([maze, { name: "[1]", type: "list", value: "[]" }])).grid,
    [["S", ".", "#", "E"], []]);
  await assert.rejects(read([{ ...maze, value: "'S'…" }]), { code: "truncated" });
  await assert.rejects(read([row(0, 3)]), { code: "invalid" });
  await assert.rejects(read([scalar(42, 0)]), { code: "invalid" });
});

test("Heat scale ignores text, covers negative values and handles constant grids", () => {
  assert.deepEqual(gridStats([["-1", "0"], ["#", "3"]]), { columns: 2, count: 4, min: -1, max: 3 });
  assert.equal(heatLevel("0", -1, 3), 0.25);
  assert.equal(heatLevel("#", -1, 3), undefined);
  assert.equal(heatLevel("3", 3, 3), 0.5);
});

test("2D vis is aligned by coordinate, ignoring padding and preserving zero states", () => {
  const grid = [["a"], ["b", "c"]];
  const marks = gridStates(grid, [["True", "True"], ["False", "True"]]);
  assert.equal(marks.boolean, true);
  assert.deepEqual([...marks.values], [[0, 1], [2, 0], [3, 1]]);
  assert.deepEqual([...gridStates(grid, [["-1"], ["0", "2"]]).values], [[0, -1], [2, 0], [3, 2]]);
  assert.equal(gridStates(grid, [["bad"]]), undefined);
});

test("Grid paths support C++ pair coordinates; invalid overlays do not invalidate the grid", async () => {
  const grid = [["0", "1"], ["2"]];
  const load = async ref => ref === 1 ? [{ ...row(0, 2), type: "std::pair<int, int>" }] :
    [{ name: "first", type: "int", value: "1" }, { name: "second", type: "int", value: "0" }];
  const overlay = await readOverlay(source, load, signal, rows => gridPath(grid, rows));
  assert.deepEqual(overlay.value, [{ row: 1, column: 0 }]);
  assert.deepEqual(gridPath(grid, []), []);
  for (const pair of [["1", "1"], ["0"], ["0", "1.5"], ["-1", "0"]]) assert.equal(gridPath(grid, [pair]), undefined);
  assert.equal((await readOverlay(undefined, load, signal, gridPath)).error, "debugGraphUnavailable");
  assert.equal((await readOverlay(source, async () => { throw Error(); }, signal, gridPath)).error, "problemDebugVariableLoadFailed");
});
