import type { Point } from "./layout";

export interface GraphPointer {
  key?: string;
  name: string;
  vertex: number;
  color: string;
}

interface Box extends Point {
  width: number;
  height: number;
}

// Store dragged positions in layout units so adjusting spacing is reversible.
export function spaceVertices(points: Map<number, Point>, center: Point, spacing: number, moved?: Map<number, Point>) {
  if (spacing === 1 && !moved) return points;
  const result = new Map<number, Point>();
  for (const [id, initial] of points) {
    const point = moved?.get(id) ?? initial;
    result.set(id, {
      x: center.x + (point.x - center.x) * spacing,
      y: center.y + (point.y - center.y) * spacing,
    });
  }
  return result;
}

const directions = [-90, 90, 0, 180, -45, -135, 45, 135];

function overlaps(a: Box, b: Box) {
  return Math.abs(a.x - b.x) * 2 < a.width + b.width + 6 && Math.abs(a.y - b.y) * 2 < a.height + b.height + 6;
}

export interface Marker extends Box {
  pointer: GraphPointer;
  angle: number;
  label: string;
}

// Keep the badge upright and the shaft attached as the arrow rotates around
// a vertex. Diagonal arrows meet the corner, axial arrows meet the midpoint.
export function badgeOffset(angle: number, width: number, height: number) {
  const radians = angle * Math.PI / 180;
  const offset = (axis: number, size: number) =>
    38 * axis + Math.max(-1, Math.min(1, Math.SQRT2 * axis)) * size / 2;
  return { x: offset(Math.cos(radians), width), y: offset(Math.sin(radians), height) };
}

export interface PointerPose extends Point {
  angle: number;
  vertex: number;
}

export function interpolatePointer(from: PointerPose, to: PointerPose, progress: number): PointerPose {
  if (progress >= 1) return to;
  const t = 1 - (1 - progress) ** 3;
  const delta = to.angle - from.angle;
  const turn = delta - Math.round(delta / 360) * 360;
  return {
    vertex: to.vertex, angle: from.angle + turn * t,
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
  };
}

export function placePointers(
  pointers: readonly GraphPointer[], points: Map<number, Point>, viewport: Box,
  edges: readonly (Point & { edge: { from: number; to: number } })[],
  previous: readonly Marker[] = [],
) {
  const placed: Marker[] = [];
  if (!pointers.length) return placed;
  const targets = pointers.flatMap(({ vertex }) => points.has(vertex) ? [points.get(vertex)!] : []);
  // A badge spans at most 12 wide glyphs plus its arrow. Only nearby objects
  // can block it, including edge weights shown on hover in a dense graph.
  function nearby(x: number, y: number) {
    for (const target of targets) {
      if (Math.abs(x - target.x) < 220 && Math.abs(y - target.y) < 90) return true;
    }
    return false;
  }
  const vertices: Box[] = [];
  for (const point of points.values()) {
    if (nearby(point.x, point.y)) vertices.push({ ...point, width: 40, height: 40 });
  }
  const obstacles: Box[] = [];
  const loops: Box[] = [];
  for (const { x, y, edge } of edges) {
    if (nearby(x, y)) obstacles.push({ x, y, width: 26, height: 16 });
    if (edge.from === edge.to) {
      const p = points.get(edge.from)!;
      const cx = (p.x + x) / 2, cy = (p.y + y) / 2;
      if (nearby(cx, cy)) loops.push({ x: cx, y: cy, width: 60, height: 60 });
    }
  }

  // Let stationary pointers keep their slots when another variable joins or
  // leaves the same vertex. A slot can still change to avoid collisions.
  const priority = pointers.map((pointer) => {
    const last = previous.find(({ pointer: p }) => (p.key ?? p.name) === (pointer.key ?? pointer.name));
    return { pointer, preferred: last?.pointer.vertex === pointer.vertex ? last.angle : undefined };
  });
  priority.sort((a, b) => Number(a.preferred === undefined) - Number(b.preferred === undefined));
  for (const { pointer, preferred } of priority) {
    const node = points.get(pointer.vertex);
    if (!node) continue;
    const chars = Array.from(pointer.name);
    const label = chars.length <= 12 ? pointer.name : chars.slice(0, 8).join("") + "…" + chars.slice(-3).join("");
    const width = Math.max(26, 14 + Array.from(label).reduce((n, ch) => n + (ch.charCodeAt(0) < 128 ? 8 : 12), 0));
    const height = 22;
    let best: Marker | undefined;
    let bestScore = Infinity;
    for (const angle of preferred === undefined ? directions : [preferred, ...directions]) {
      const offset = badgeOffset(angle, width, height);
      const x = node.x + offset.x;
      const y = node.y + offset.y;
      const box = { x, y, width, height };
      const overflow = Math.max(0, Math.abs(x - viewport.x) + (width - viewport.width) / 2 + 3)
        + Math.max(0, Math.abs(y - viewport.y) + (height - viewport.height) / 2 + 3);
      const score = overflow + (vertices.some((v) => overlaps(box, v)) ? 150 : 0)
        + (placed.some((p) => p.angle === angle && p.pointer.vertex === pointer.vertex) ? 500 : 0)
        + (placed.some((p) => overlaps(box, p)) ? 100 : 0)
        + (loops.some((o) => overlaps(box, o)) ? 5 : 0)
        + (obstacles.some((o) => overlaps(box, o)) ? 10 : 0);
      if (score < bestScore) {
        best = { ...box, pointer, angle, label };
        bestScore = score;
        if (!score) break;
      }
    }
    placed.push(best!);
  }
  return placed.sort((a, b) => pointers.indexOf(a.pointer) - pointers.indexOf(b.pointer));
}
