import type { GraphData } from "./graphData";

export type Point = { x: number; y: number };
type Neighbors = Map<number, Set<number>>;
const spacing = 120;

function ring(ids: number[], radius = spacing / (2 * Math.sin(Math.PI / ids.length))) {
  const points = new Map<number, Point>();
  ids.forEach((id, index) => {
    const angle = index * 2 * Math.PI / ids.length - Math.PI / 2;
    points.set(id, { x: radius * Math.cos(angle), y: radius * Math.sin(angle) });
  });
  return points;
}

// Relax a deterministic circular seed. Each pair repels, and adjacent nodes attract.
function relax(ids: number[], neighbors: Neighbors) {
  const result = ring(ids, spacing * Math.sqrt(ids.length) / 2);
  const points = [...result.values()];
  const forces = points.map(() => ({ x: 0, y: 0 }));
  for (let step = 0; step < 56; step++) {
    for (let i = 0; i < ids.length; i++) {
      const adjacent = neighbors.get(ids[i])!;
      for (let j = 0; j < i; j++) {
        const dx = points[i].x - points[j].x;
        const dy = points[i].y - points[j].y;
        const squared = Math.max(1, dx * dx + dy * dy);
        const force = spacing ** 2 / squared - (adjacent.has(ids[j]) ? Math.sqrt(squared) / spacing : 0);
        forces[i].x += dx * force;
        forces[i].y += dy * force;
        forces[j].x -= dx * force;
        forces[j].y -= dy * force;
      }
    }
    const limit = spacing * 0.4 * (1 - step / 56) ** 2;
    forces.forEach((force, i) => {
      const factor = Math.min(0.25, limit / Math.hypot(force.x, force.y));
      points[i].x += force.x * factor;
      points[i].y += force.y * factor;
      force.x = force.y = 0;
    });
  }
  // High-degree vertices can squeeze neighbors together. Preserve the shape
  // while leaving enough space between the closest pair of node circles.
  let closest = 60;
  for (let i = 1; i < points.length; i++) {
    for (let j = 0; j < i; j++) {
      closest = Math.min(closest, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y));
    }
  }
  if (closest < 1) return ring(ids);
  for (const point of points) {
    point.x *= 60 / closest;
    point.y *= 60 / closest;
  }
  return result;
}

function layoutComponent(ids: number[], neighbors: Neighbors, incoming: Set<number>) {
  const degree = (id: number) => neighbors.get(id)!.size;
  const count = ids.length;
  const links = ids.reduce((sum, id) => sum + degree(id), 0) / 2;
  const points = new Map<number, Point>();
  if (links === count - 1 && ids.every((id) => degree(id) <= 2)) {
    // Walk from an endpoint, folding long paths back and forth to fit the panel.
    const columns = count <= 6 ? count : Math.ceil(Math.sqrt(count * 1.6));
    let next = ids.find((id) => degree(id) <= 1 && !incoming.has(id)) ?? ids.find((id) => degree(id) <= 1);
    while (next !== undefined) {
      const row = Math.floor(points.size / columns);
      const index = points.size % columns;
      points.set(next, { x: spacing * (row % 2 ? columns - 1 - index : index), y: spacing * row });
      next = [...neighbors.get(next)!].find((id) => !points.has(id));
    }
    return points;
  }
  if (links === count - 1) {
    const hub = ids.find((id) => degree(id) === count - 1);
    if (hub !== undefined) {
      const radius = Math.max(spacing, 38 / Math.sin(Math.PI / (count - 1)));
      return ring(ids.filter((id) => id !== hub), radius).set(hub, { x: 0, y: 0 });
    }
    // Center tree parents over their children, respecting a directed tree's root.
    let leaf = 0;
    function place(id: number, parent: number | undefined, depth: number): number {
      const children = [...neighbors.get(id)!].filter((child) => child !== parent);
      const positions = children.map((child) => place(child, id, depth + 1));
      const x = positions.length ? (positions[0] + positions[positions.length - 1]) / 2 : leaf++ * spacing;
      points.set(id, { x, y: depth * spacing });
      return x;
    }
    const root = ids.find((id) => !incoming.has(id) && degree(id) > 1) ?? ids[0];
    place(root, undefined, 0);
    return points;
  }
  // DFS already follows consecutive cycle vertices. Dense graphs also benefit
  // from keeping every label clear of the many edges through the interior.
  if (ids.every((id) => degree(id) === 2) || links >= count * (count - 1) / 3) return ring(ids);
  return relax(ids, neighbors);
}

export function layoutGraph(graph: GraphData): Map<number, Point> {
  const neighbors: Neighbors = new Map(graph.nodes.map((id) => [id, new Set<number>()]));
  const incoming = new Set<number>();
  for (const { from, to } of graph.edges) {
    if (from === to) continue;
    neighbors.get(from)!.add(to);
    neighbors.get(to)!.add(from);
    if (graph.directed) incoming.add(to);
  }

  const seen = new Set<number>();
  const components = [];
  let area = 0;
  for (const root of graph.nodes) {
    if (seen.has(root)) continue;
    const ids: number[] = [];
    function visit(id: number) {
      seen.add(id);
      ids.push(id);
      for (const next of neighbors.get(id)!) if (!seen.has(next)) visit(next);
    }
    visit(root);
    const points = layoutComponent(ids, neighbors, incoming);
    const xs = [...points.values()].map((point) => point.x);
    const ys = [...points.values()].map((point) => point.y);
    const left = Math.min(...xs), top = Math.min(...ys);
    const width = Math.max(...xs) - left + spacing;
    const height = Math.max(...ys) - top + spacing;
    components.push({ points, left, top, width, height });
    area += width * height;
  }

  // Pack disconnected components in rows, leaving room for self-loops.
  const result = new Map<number, Point>();
  const rowWidth = Math.sqrt(area * 1.6);
  let x = 0, y = 0, rowHeight = 0;
  for (const block of components.sort((a, b) => b.height - a.height || b.width - a.width)) {
    if (x && x + block.width > rowWidth + spacing / 2) {
      x = 0;
      y += rowHeight;
      rowHeight = 0;
    }
    for (const [id, point] of block.points) {
      result.set(id, { x: x + point.x - block.left, y: y + point.y - block.top });
    }
    x += block.width;
    rowHeight = Math.max(rowHeight, block.height);
  }
  return result;
}
