import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutGraph, pointBounds, prepareLayout } from "../src/features/problem/visualization/layout.ts";
import { spaceVertices } from "../src/features/problem/visualization/graphGeometry.ts";
import { routeEdges } from "../src/features/problem/visualization/edges.ts";

function graph(nodes, pairs, directed = false) {
  const edges = pairs.map(([from, to]) => ({ from, to, weight: 1 }));
  return { nodes, edges, directed, weighted: false };
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function compactLayout(data) {
  const layout = prepareLayout(data);
  const { right, bottom } = pointBounds(layout.points);
  const center = { x: right / 2, y: bottom / 2 };
  const points = spaceVertices(layout.atSpacing(0.35), center, 0.35);
  const box = pointBounds(points);
  assert.ok(Math.abs(box.left + box.right - right) < 1e-6);
  assert.ok(Math.abs(box.top + box.bottom - bottom) < 1e-6);
  assert.equal(layout.atSpacing(0.65), layout.points);
  for (const [id, point] of points) {
    for (const [other, neighbor] of points) {
      if (id < other) assert.ok(distance(point, neighbor) >= 39, `nodes ${id} and ${other} overlap`);
    }
  }
  return points;
}

test("Compact paths and rings reach 42-unit gaps, with space for arrowheads and weights", () => {
  const path = compactLayout(graph([0, 1], [[0, 1]]));
  assert.equal(distance(path.get(0), path.get(1)), 42);
  const [forward] = routeEdges([{ from: 0, to: 1 }], path, { x: 60, y: 20 });
  assert.match(forward.path, /Q/);
  const [x, y, , , endX, endY] = forward.path.slice(1).split(/ Q?/).map(Number);
  assert.ok(Math.hypot(x - endX, y - endY) > 9);
  assert.ok(forward.y < -24);
  const ring = compactLayout(graph([0, 1, 2, 3], [[0, 1], [1, 2], [2, 3], [3, 0]]));
  assert.equal(Math.round(distance(ring.get(0), ring.get(1))), 42);
  const [loop] = routeEdges([{ from: 2, to: 2 }], ring, { x: ring.get(0).x, y: ring.get(1).y });
  assert.ok(loop.y > ring.get(2).y);
  const regular = new Map([[0, { x: 0, y: 0 }], [1, { x: 78, y: 0 }]]);
  assert.equal(routeEdges([forward.edge], regular)[0].path, "M20 0 L58 0");
});

test("Compact trees, folded paths and stars leave clearance for adjacent vertices", () => {
  const nodes = Array.from({ length: 19 }, (_, i) => i);
  const path = compactLayout(graph(nodes, nodes.slice(1).map((id) => [id - 1, id])));
  assert.ok(path.get(6).y - path.get(0).y > 60);
  compactLayout(graph(nodes, nodes.slice(1).map((id) => [0, id])));
  compactLayout(graph(nodes, nodes.slice(1).map((id) => [Math.floor((id - 1) / 2), id])));
});

test("A close pair in the force layout does not prevent the rest of the graph from shrinking", () => {
  const nodes = Array.from({ length: 25 }, (_, i) => i);
  const pairs = nodes.flatMap((i) => nodes.slice(i + 1).filter((j) =>
    j === i + 1 || (i * 13 + j * 17) % 5 === 0).map((j) => [i, j]));
  const data = graph(nodes, pairs);
  const box = pointBounds(compactLayout(data));
  assert.ok(box.right - box.left < pointBounds(layoutGraph(data)).right * 0.5);
});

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

test("Large branched trees place every descendant without recursive calls", () => {
  const nodes = Array.from({ length: 20000 }, (_, id) => id);
  const pairs = nodes.slice(1).map((id) => [id - 1, id]);
  pairs.push([0, nodes.length], [0, nodes.length + 1]);
  const points = layoutGraph(graph([...nodes, nodes.length, nodes.length + 1], pairs, true));
  assert.equal(points.size, nodes.length + 2);
  assert.ok(points.get(0).x > points.get(1).x && points.get(0).x < points.get(nodes.length + 1).x);
  assert.equal(points.get(nodes.length - 1).y, (nodes.length - 1) * 120);
});

test("Large mixed components retain all IDs in a compact, deterministic layout", () => {
  const nodes = Array.from({ length: 8000 }, (_, id) => id * 2);
  const pairs = nodes.flatMap((id, i) => [[id, nodes[(i + 1) % nodes.length]], [id, nodes[(i + 3) % nodes.length]]]);
  const data = graph(nodes, pairs, true);
  const points = layoutGraph(data);
  assert.deepEqual(points, layoutGraph(data));
  assert.deepEqual(new Set(points.keys()), new Set(nodes));
  assert.equal(new Set(Array.from(points.values(), ({ x, y }) => `${x},${y}`)).size, nodes.length);
  const { right, bottom } = pointBounds(points);
  assert.ok(right < 15000 && bottom < 15000);
});

test("Bounds do not expand a large point set into function arguments", () => {
  const points = new Map();
  for (let id = 0; id < 150000; id++) points.set(id, { x: id, y: 10 - id });
  assert.deepEqual(pointBounds(points), { left: 0, top: -149989, right: 149999, bottom: 10 });
});
