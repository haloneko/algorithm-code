import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModules } from "./loadModules.mjs";

const [{ GraphDataError, loadGraph, sameGraph }] = await loadModules("/src/features/problem/visualization/graphData.ts");

function inspector(rows, mode) {
  const variable = { name: "graph", type: "list", value: "[[…], …]", reference: 1 };
  const refs = new Map();
  let nextReference = 2;
  function entry(value, i, type = "list") {
    const name = `[${i}]`;
    if (!Array.isArray(value)) return { name, type: "int", value: String(value) };
    if (!value.length) return { name, type, value: type === "list" ? "[]" : "()" };
    const reference = nextReference++;
    refs.set(reference, value.map((item, j) => entry(item, j, "tuple")));
    return { name, type, value: "…", reference };
  }
  refs.set(1, rows.map((row, i) => entry(row, i)));
  const controller = new AbortController();
  return {
    refs, controller,
    load: (format, get = async (ref) => refs.get(ref)) => loadGraph(variable, format, get, controller.signal, mode),
  };
}

function pagedInspector(rows, size = 128, mode) {
  const fixture = inspector(rows, mode);
  const { refs } = fixture;
  let nextReference = refs.size + 1;
  for (const [reference, items] of [...refs]) {
    let current = reference;
    for (let offset = 0; offset < items.length; offset += size) {
      const page = items.slice(offset, offset + size);
      refs.set(current, page);
      if (offset + size < items.length) {
        page.push({ name: "…", value: "", type: "", nextReference });
        current = nextReference++;
      }
    }
  }
  return fixture;
}

test("Graph reads every page of both matrix axes and retains the last vertex", async () => {
  const n = 257;
  const matrix = Array.from({ length: n }, () => Array(n).fill(0));
  matrix[0][128] = 3;
  matrix[128][256] = 7;
  matrix[256][0] = 9;
  const graph = await pagedInspector(matrix).load("matrix");
  assert.equal(graph.nodes.length, n);
  assert.deepEqual(graph.edges, [
    { from: 0, to: 128, weight: 3 }, { from: 128, to: 256, weight: 7 }, { from: 256, to: 0, weight: 9 },
  ]);
});

test("Pagination covers long neighbor lists, weighted tuples, and edge lists", async () => {
  const neighbors = Array.from({ length: 301 }, (_, i) => [i, i + 1, i % 3]);
  const rows = neighbors.map(() => []);
  rows[300] = neighbors;
  const list = await pagedInspector(rows, 100, "distanceColor").load("list");
  const edges = await pagedInspector(neighbors.map((row) => [300, ...row]), 128, "distanceColor").load("edges");
  assert.deepEqual(list, edges);
  assert.equal(list.edges.length, 301);
  assert.deepEqual(list.edges[300], { from: 300, to: 300, weight: 301, color: "0" });
});

test("A cancelled, failed or cyclic continuation never yields a partial graph", async () => {
  const { controller, refs, load } = pagedInspector([[1], [0], []], 1);
  const next = refs.get(1).at(-1).nextReference;
  await assert.rejects(load("list", async (ref) => {
    if (ref === next) throw new Error("lost page");
    return refs.get(ref);
  }), /lost page/);
  refs.get(next).at(-1).nextReference = next;
  await assert.rejects(load("list"), /Invalid variable page/);
  const calls = [];
  await assert.rejects(load("list", async (ref) => {
    calls.push(ref);
    if (ref === next) controller.abort();
    return refs.get(ref);
  }), { name: "AbortError" });
  assert.deepEqual(calls, [1, next]);
});

test("A repeated graph can reuse paths only when all rendered data is unchanged", async () => {
  const graph = await inspector([[0, 1, 7, 3], [1, 2, 4, 8]], "distanceColor").load("edges");
  assert.ok(sameGraph(graph, structuredClone(graph)));
  for (const change of [
    { directed: false }, { weighted: false }, { nodes: [0, 1, 3] }, { nodes: [0, 1, 2, 3] },
    { edges: graph.edges.slice(1) }, { edges: graph.edges.slice().reverse() },
  ]) assert.equal(sameGraph(graph, { ...graph, ...change }), false);
  for (const field of ["from", "to", "weight", "color"]) {
    const next = structuredClone(graph);
    next.edges[1][field] = field === "color" ? "red" : 9;
    assert.equal(sameGraph(graph, next), false);
  }
});

test("Matrix reads full children, retaining loops, weights and isolated nodes", async () => {
  const { load } = inspector([["True", -2.5, 0], [-2.5, "false", 0], [0, 0, 0]]);
  assert.deepEqual(await load("matrix"), {
    nodes: [0, 1, 2], directed: false, weighted: true,
    edges: [{ from: 0, to: 0, weight: 1 }, { from: 0, to: 1, weight: -2.5 }],
  });
});

test("C++ array children with unequal reverse weights stay directed", async () => {
  const { refs, load } = inspector([[0, "2e+1"], [3, 0]]);
  for (const row of refs.get(1)) Object.assign(row, { type: "int [2]", value: "[2]" });
  const graph = await load("matrix");
  assert.equal(graph.directed, true);
  assert.deepEqual(graph.edges, [{ from: 0, to: 1, weight: 20 }, { from: 1, to: 0, weight: 3 }]);
});

test("Adjacency lists support empty rows, repeated edges and aliased children", async () => {
  const { refs, load } = inspector([[1, 1], [0, 0], [], []]);
  refs.get(1)[3] = { name: "[3]", type: "std::vector<int>", reference: 5, value: "{…}" };
  refs.set(5, []);
  assert.deepEqual(await load("list"), {
    nodes: [0, 1, 2, 3], directed: false, weighted: false,
    edges: [{ from: 0, to: 1, weight: 1 }, { from: 0, to: 1, weight: 1 }],
  });
  refs.get(1)[1].reference = 2;
  assert.equal((await load("list")).directed, true);
});

test("Weighted adjacency lists read (neighbor, weight) tuples and distinguish reverse weights", async () => {
  const { load } = inspector([[[1, 1]], [[2, 3]], [[1, 5]]]);
  assert.deepEqual(await load("list"), {
    nodes: [0, 1, 2], directed: true, weighted: true,
    edges: [{ from: 0, to: 1, weight: 1 }, { from: 1, to: 2, weight: 3 }, { from: 2, to: 1, weight: 5 }],
  });
});

test("Weighted neighbors coexist with plain IDs and preserve zero, negative and unit weights", async () => {
  const { load } = inspector([[1, [1, 0], [0, -2.5]], [[0, 0], 0], []]);
  assert.deepEqual(await load("list"), {
    nodes: [0, 1, 2], directed: false, weighted: true,
    edges: [{ from: 0, to: 1, weight: 1 }, { from: 0, to: 1, weight: 0 }, { from: 0, to: 0, weight: -2.5 }],
  });
  assert.equal((await inspector([[[0, 1]]]).load("list")).weighted, true);
});

test("Weighted neighbors accept C++ pairs but reject malformed or truncated pairs", async () => {
  const { refs, load } = inspector([[[0, 5]]]);
  const pair = refs.get(2)[0];
  pair.type = "std::pair<int, int>";
  const members = refs.get(pair.reference);
  members[0].name = "first";
  members[1].name = "second";
  assert.deepEqual((await load("list")).edges, [{ from: 0, to: 0, weight: 5 }]);
  members.push({ name: "…", value: "", type: "" });
  await assert.rejects(load("list"), { code: "truncated" });
  for (const invalid of [[], [0], [0, 1, 2], [1, 3], [-1, 4], [0.5, 1], [0, "nan"]]) {
    await assert.rejects(inspector([[invalid]]).load("list"), { code: "invalid" });
  }
});

test("Edge lists retain actual vertex numbers and optional weights", async () => {
  assert.deepEqual(await inspector([[17, 3], [0, 17, -4]]).load("edges"), {
    nodes: [0, 3, 17], directed: true, weighted: true,
    edges: [{ from: 17, to: 3, weight: 1 }, { from: 0, to: 17, weight: -4 }],
  });
});

test("C++ std::pair is a valid edge row but cannot replace an entire adjacency row", async () => {
  const { refs, load } = inspector([[0, 1], [1, 0]]);
  refs.get(1)[0].type = "std::pair<int, int>";
  refs.get(2)[0].name = "first";
  refs.get(2)[1].name = "second";
  assert.deepEqual((await load("edges")).edges[0], { from: 0, to: 1, weight: 1 });
  await assert.rejects(load("matrix"), { code: "invalid" });
  await assert.rejects(load("list"), { code: "invalid" });
  refs.get(1)[1].reference = 2;
  await assert.rejects(load("edges"), { code: "invalid" });
});

test("Color mode reads C++ pairs, numeric color zero, quoted labels and plain neighbors", async () => {
  const { refs, load } = inspector([[[1, 0], [1, "'red'"], 1], [[0, '"#00ff00"']]], "color");
  const pair = refs.get(2)[0];
  pair.type = "std::pair<int, int>";
  refs.get(pair.reference)[0].name = "first";
  refs.get(pair.reference)[1].name = "second";
  assert.deepEqual(await load("list"), {
    nodes: [0, 1], directed: true, weighted: false,
    edges: [
      { from: 0, to: 1, weight: 1, color: "0" },
      { from: 0, to: 1, weight: 1, color: "red" },
      { from: 0, to: 1, weight: 1 },
      { from: 1, to: 0, weight: 1, color: "#00ff00" },
    ],
  });
});

test("Matrix colors preserve absent edges and distinguish reverse colors", async () => {
  const rows = [[0, "'blue'"], [2, "False"]];
  assert.deepEqual(await inspector(rows, "color").load("matrix"), {
    nodes: [0, 1], directed: true, weighted: false,
    edges: [{ from: 0, to: 1, weight: 1, color: "blue" }, { from: 1, to: 0, weight: 1, color: "2" }],
  });
  assert.deepEqual(await inspector(rows, "ignore").load("matrix"), {
    nodes: [0, 1], directed: false, weighted: false,
    edges: [{ from: 0, to: 1, weight: 1 }],
  });
});

test("Color mode matches parallel reverse edges by label, independent of order", async () => {
  const rows = [[[1, 2], [1, 3]], [[0, 3], [0, 2]]];
  const graph = await inspector(rows, "color").load("list");
  assert.equal(graph.directed, false);
  assert.deepEqual(graph.edges.map(({ color }) => color), ["2", "3"]);
  rows[1][0][1] = 2;
  assert.equal((await inspector(rows, "color").load("list")).directed, true);
  assert.equal((await inspector(rows, "ignore").load("list")).directed, false);
});

test("Edge lists and adjacency lists support both orders of distance and color", async () => {
  for (const mode of ["distanceColor", "colorDistance"]) {
    const fields = mode === "distanceColor" ? [-2.5, "'red'"] : ["'red'", -2.5];
    const expected = {
      nodes: [0, 1], directed: true, weighted: true,
      edges: [{ from: 0, to: 1, weight: -2.5, color: "red" }, { from: 1, to: 0, weight: 1 }],
    };
    assert.deepEqual(await inspector([[[1, ...fields]], [0]], mode).load("list"), expected);
    assert.deepEqual(await inspector([[0, 1, ...fields], [1, 0]], mode).load("edges"), expected);
    await assert.rejects(inspector([[0]], mode).load("matrix"), { code: "invalid" });
    await assert.rejects(inspector([[0, 1, 2]], mode).load("edges"), { code: "invalid" });
  }
  assert.equal((await inspector([[3, 7, 1, 0]], "distanceColor").load("edges")).weighted, true);
});

test("Ignoring edge metadata still validates vertex IDs and skips nested attributes", async () => {
  const rows = [[13, 5, "'green'"], [5, 13, [2, 3]]];
  const { refs, load } = inspector(rows, "ignore");
  const calls = [];
  const graph = await load("edges", async (ref) => { calls.push(ref); return refs.get(ref); });
  assert.deepEqual(calls, [1, 2, 3]);
  assert.deepEqual(graph, {
    nodes: [5, 13], directed: true, weighted: false,
    edges: [{ from: 13, to: 5, weight: 1 }, { from: 5, to: 13, weight: 1 }],
  });
  await assert.rejects(inspector([[1, -2, 5]], "ignore").load("edges"), { code: "invalid" });
  await assert.rejects(inspector([[[1, 5]]], "ignore").load("list"), { code: "invalid" });
});

test("Only color fields accept quoted labels, and truncated values are rejected", async () => {
  const rows = [[4, 8, '"red"']];
  assert.deepEqual((await inspector(rows, "color").load("edges")).edges,
    [{ from: 4, to: 8, weight: 1, color: "red" }]);
  await assert.rejects(inspector(rows).load("edges"), { code: "invalid" });
  await assert.rejects(inspector([[4, 8, 1, 2]]).load("edges"), { code: "invalid" });
  await assert.rejects(inspector([[4, 8, 1, 2]], "color").load("edges"), { code: "invalid" });
  await assert.rejects(inspector([[4, 8, "''"]], "color").load("edges"), { code: "invalid" });
  await assert.rejects(inspector([[4, 8, "'long'…"]], "color").load("edges"), { code: "truncated" });
});

test("Reject malformed data and incomplete debugger results before displaying a graph", async () => {
  const error = (code) => (e) => e instanceof GraphDataError && e.code === code;
  await assert.rejects(inspector([]).load("matrix"), error("empty"));
  for (const [format, rows] of [
    ["matrix", [[0, 1], [0]]], ["matrix", [["'1'"]]], ["matrix", [["inf"]]],
    ["list", [[1]]], ["list", [[-1]]], ["edges", [[1]]], ["edges", [[1, 2.2]]],
  ]) await assert.rejects(inspector(rows).load(format), error("invalid"));
  for (const ref of [1, 2]) {
    const { refs, load } = inspector([[1]]);
    refs.get(ref).push({ name: "…", type: "", value: "" });
    await assert.rejects(load("matrix"), error("truncated"));
  }
  const { refs, load } = inspector([[0]]);
  refs.get(1)[0].name = "field";
  await assert.rejects(load("matrix"), error("invalid"));
});

test("Abort stops further row requests and debugger failures propagate", async () => {
  const { refs, controller, load } = inspector([[0, 1], [1, 0]]);
  const calls = [];
  await assert.rejects(load("matrix", async (ref) => {
    calls.push(ref);
    if (ref === 2) controller.abort();
    return refs.get(ref);
  }), { name: "AbortError" });
  assert.deepEqual(calls, [1, 2]);
  const failed = new Error("offline");
  await assert.rejects(inspector([[1]]).load("matrix", async () => { throw failed; }), failed);
});
