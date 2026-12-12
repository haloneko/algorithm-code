import assert from "node:assert/strict";
import { test } from "node:test";
import { GraphDataError, loadGraph } from "../src/features/problem/visualization/graphData.ts";

function inspector(rows) {
  const variable = { name: "graph", type: "list", value: "[[…], …]", reference: 1 };
  const refs = new Map();
  refs.set(1, rows.map((row, i) => {
    const name = `[${i}]`;
    if (!row.length) return { name, type: "list", value: "[]" };
    const reference = i + 2;
    refs.set(reference, row.map((value, j) => ({
      name: `[${j}]`, type: "int", value: String(value),
    })));
    return { name, type: "list", value: "[…]", reference };
  }));
  const controller = new AbortController();
  return {
    refs, controller,
    load: (format, get = async (ref) => refs.get(ref)) => loadGraph(variable, format, get, controller.signal),
  };
}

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

test("Edge lists retain actual vertex numbers and optional weights", async () => {
  assert.deepEqual(await inspector([[17, 3], [0, 17, -4]]).load("edges"), {
    nodes: [0, 3, 17], directed: true, weighted: true,
    edges: [{ from: 17, to: 3, weight: 1 }, { from: 0, to: 17, weight: -4 }],
  });
});

test("Only edge list rows may use C++ std::pair member names", async () => {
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
