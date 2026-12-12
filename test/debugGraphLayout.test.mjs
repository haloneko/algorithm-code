import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutGraph } from "../src/features/problem/visualization/layout.ts";
import { routeEdges } from "../src/features/problem/visualization/edges.ts";

function graph(nodes, pairs, directed = false) {
  const edges = pairs.map(([from, to]) => ({ from, to, weight: 1 }));
  return { nodes, edges, directed, weighted: false };
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

test("Opposite arrows, parallel edges and loops use distinct curves and labels", () => {
  const data = graph([0, 1], [[0, 1], [1, 0], [0, 0], [0, 0]], true);
  const positions = layoutGraph(data);
  const [forward, backward, loop, secondLoop] = routeEdges(data.edges, positions);
  assert.ok((forward.y - positions.get(0).y) * (backward.y - positions.get(0).y) < 0);
  assert.ok(secondLoop.y < loop.y && loop.y < positions.get(0).y);
  const parallel = routeEdges([data.edges[0], data.edges[0]], positions);
  assert.notEqual(parallel[0].path, parallel[1].path);
  positions.set(0, positions.get(1));
  for (const { path } of routeEdges(data.edges, positions)) assert.doesNotMatch(path, /NaN|Infinity/);
});

function checkLayout(data) {
  const result = layoutGraph(data);
  assert.deepEqual(result, layoutGraph(data));
  assert.equal(result.size, data.nodes.length);
  for (const id of data.nodes) {
    const point = result.get(id);
    assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y));
    for (const other of data.nodes) {
      if (other < id) assert.ok(distance(point, result.get(other)) > 59, `nodes ${id} and ${other} overlap`);
    }
  }
  return result;
}

test("Directed chains follow the source even with shuffled labels, loops and parallel edges", () => {
  const points = checkLayout(graph([10, 4, 22], [[22, 10], [10, 4], [10, 4], [10, 10]], true));
  assert.ok(points.get(22).x < points.get(10).x && points.get(10).x < points.get(4).x);
  assert.equal(points.get(22).y, points.get(4).y);
});

test("Trees put a parent above and between its children, and stars center their hub", () => {
  const tree = checkLayout(graph([1, 2, 3, 4, 5], [[3, 1], [3, 2], [3, 4], [4, 5]], true));
  assert.ok(tree.get(3).y < tree.get(4).y && tree.get(4).y < tree.get(5).y);
  assert.equal(tree.get(3).x, (tree.get(1).x + tree.get(4).x) / 2);
  const star = checkLayout(graph([0, 1, 2, 3, 4], [[2, 0], [2, 1], [2, 3], [2, 4]]));
  for (const id of [0, 1, 3, 4]) assert.equal(Math.round(distance(star.get(id), star.get(2))), 120);
});

test("Disconnected components stay separate, including self-loops and isolated nodes", () => {
  const data = graph([1, 2, 3, 4, 5, 6, 7, 8], [[1, 3], [3, 2], [2, 4], [4, 1], [5, 6], [7, 7]]);
  const points = checkLayout(data);
  for (const edge of data.edges.slice(0, 4)) {
    assert.equal(Math.round(distance(points.get(edge.from), points.get(edge.to))), 120);
  }
  assert.deepEqual(layoutGraph(graph([], [])), new Map());
});

test("Mixed and dense 128-node graphs are deterministic and have no node overlaps", () => {
  const nodes = Array.from({ length: 128 }, (_, id) => id);
  const pairs = nodes.flatMap((id) => nodes.slice(id + 1).map((other) => [id, other]));
  checkLayout(graph(nodes, pairs.filter(([a, b]) => (a * 13 + b * 7) % 5 < 2)));
  checkLayout(graph(nodes, pairs));
});
