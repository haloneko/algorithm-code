import assert from "node:assert/strict";
import { test } from "node:test";
import { badgeOffset, interpolatePointer, placePointers, spaceVertices } from "../src/features/problem/visualization/graphGeometry.ts";
import { routeEdges } from "../src/features/problem/visualization/edges.ts";

const frame = { x: 0, y: 0, width: 410, height: 250 };

function pointer(name, vertex = 0) {
  return { name, vertex, color: "#316bd2" };
}

test("Spacing is relative to the layout center and preserves dragged coordinates", () => {
  const center = { x: 120, y: 60 };
  const points = new Map([[0, { x: 0, y: 60 }], [1, { x: 140, y: 90 }]]);
  assert.equal(spaceVertices(points, center, 1), points);
  const enlarged = spaceVertices(points, center, 1.8);
  assert.deepEqual(enlarged.get(0), { x: -96, y: 60 });
  assert.deepEqual(enlarged.get(1), { x: 156, y: 114 });
  assert.deepEqual(spaceVertices(enlarged, center, 1 / 1.8), points);
  assert.deepEqual(points.get(1), { x: 140, y: 90 });
});

test("Four pointers targeting the same vertex have separate labels and arrows", () => {
  const points = new Map([[0, { x: 0, y: 0 }]]);
  const pointers = ["current", "i", "left", "next"].map((name) => pointer(name));
  const labels = placePointers(pointers, points, frame, []);
  assert.equal(new Set(labels.map(({ angle }) => angle)).size, 4);
  for (const a of labels) {
    for (const b of labels) {
      if (a === b) continue;
      assert.ok(Math.abs(a.x - b.x) > (a.width + b.width) / 2 || Math.abs(a.y - b.y) > (a.height + b.height) / 2);
    }
  }
});

test("Markers avoid loops, neighbors, and viewport edges and ignore missing vertices", () => {
  const points = new Map([[0, { x: 160, y: 50 }], [1, { x: 160, y: 105 }]]);
  const edges = routeEdges([{ from: 0, to: 0, weight: 2 }], points);
  const name = "current_pointer_with_long_name";
  const labels = placePointers([pointer(name), pointer("missing", 8)], points, frame, edges);
  assert.equal(labels.length, 1);
  assert.equal(labels[0].angle, 180);
  assert.equal(labels[0].pointer.name, name);
  assert.match(labels[0].label, /…/);
  assert.ok(Math.abs(labels[0].x) + labels[0].width / 2 < frame.width / 2);
  assert.ok(Math.abs(labels[0].y) + labels[0].height / 2 < frame.height / 2);
});

test("A pointer uses the shorter turn and can change destination during a step", () => {
  const a = { x: 0, y: 40, vertex: 0, angle: 135 };
  const b = { x: 120, y: 40, vertex: 1, angle: -135 };
  const c = { x: 120, y: 160, vertex: 2, angle: 90 };
  const mid = interpolatePointer(a, b, 0.5);
  assert.ok(mid.x > 60 && mid.x < 120);
  assert.ok(mid.angle > 180 && mid.angle < 225);
  assert.deepEqual(interpolatePointer(mid, c, 0), { ...mid, vertex: c.vertex });
  assert.deepEqual(interpolatePointer(mid, c, 1.1), c);
});

test("The arrow shaft stays under the badge as the label rotates", () => {
  for (let angle = -180; angle <= 180; angle += 5) {
    const radians = angle * Math.PI / 180;
    const badge = badgeOffset(angle, 64, 22);
    assert.ok(Math.abs(badge.x - 41 * Math.cos(radians)) <= 32);
    assert.ok(Math.abs(badge.y - 41 * Math.sin(radians)) <= 11);
  }
});

test("An unchanged pointer keeps its slot when another pointer leaves and returns", () => {
  const points = new Map([[0, { x: 0, y: 0 }], [1, { x: 120, y: 0 }]]);
  const a = { ...pointer("i"), key: "frame:i" };
  const b = { ...pointer("i"), key: "global:i" };
  const together = placePointers([a, b], points, frame, []);
  const apart = placePointers([{ ...a, vertex: 1 }, b], points, frame, [], together);
  assert.deepEqual(apart[1], together[1]);
  const again = placePointers([a, b], points, frame, [], apart);
  assert.deepEqual(again, together);
});
