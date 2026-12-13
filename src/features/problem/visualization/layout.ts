import type { GraphData } from "./graphData";

export type Point = { x: number; y: number };
type Neighbors = Map<number, Set<number>>;
const spacing = 120;
type Points = Map<number, Point>;
type Component = { points: Points; gapX?: number; gapY?: number; mixed?: boolean };
const compact = 0.35;
const regular = 0.65;

export function pointBounds(points: Map<number, Point>) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { x, y } of points.values()) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { left, top, right, bottom };
}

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

function layoutComponent(ids: number[], neighbors: Neighbors, incoming: Set<number>): Component {
  const degree = (id: number) => neighbors.get(id)!.size;
  const count = ids.length;
  const links = ids.reduce((sum, id) => sum + degree(id), 0) / 2;
  const points = new Map<number, Point>();
  const columns = count <= 6 ? count : Math.ceil(Math.sqrt(count * 1.6));
  function placeInRow(id: number) {
    const row = Math.floor(points.size / columns);
    const index = points.size % columns;
    points.set(id, { x: spacing * (row % 2 ? columns - 1 - index : index), y: spacing * row });
  }
  if (links === count - 1 && ids.every((id) => degree(id) <= 2)) {
    // Walk from an endpoint, folding long paths back and forth to fit the panel.
    let next = ids.find((id) => degree(id) <= 1 && !incoming.has(id)) ?? ids.find((id) => degree(id) <= 1);
    while (next !== undefined) {
      placeInRow(next);
      next = [...neighbors.get(next)!].find((id) => !points.has(id));
    }
    return { points, gapY: 62 };
  }
  if (links === count - 1) {
    const hub = ids.find((id) => degree(id) === count - 1);
    if (hub !== undefined) {
      const halfChord = Math.sin(Math.PI / (count - 1));
      const radius = Math.max(spacing, 38 / halfChord);
      // Keep the hub clear and leave at least 40 units between adjacent leaves.
      const gap = Math.max(64, 20 / halfChord) * spacing / radius;
      return { points: ring(ids.filter((id) => id !== hub), radius).set(hub, { x: 0, y: 0 }), gapX: gap, gapY: gap };
    }
    // Reverse the stack traversal to visit children left-to-right before their
    // parent, including trees too deep for the JavaScript call stack.
    const root = ids.find((id) => !incoming.has(id) && degree(id) > 1) ?? ids[0];
    const stack: { id: number; parent?: number; depth: number }[] = [{ id: root, depth: 0 }];
    const order = [];
    while (stack.length) {
      const node = stack.pop()!;
      order.push(node);
      for (const child of neighbors.get(node.id)!) {
        if (child !== node.parent) stack.push({ id: child, parent: node.id, depth: node.depth + 1 });
      }
    }
    let leaf = 0;
    for (const { id, parent, depth } of order.reverse()) {
      const children = [...neighbors.get(id)!].filter((child) => child !== parent);
      const x = children.length
        ? (points.get(children[0])!.x + points.get(children[children.length - 1])!.x) / 2
        : leaf++ * spacing;
      points.set(id, { x, y: depth * spacing });
    }
    return { points, gapX: 56, gapY: 60 };
  }
  // DFS already follows consecutive cycle vertices. Dense graphs also benefit
  // from keeping every label clear of the many edges through the interior.
  if (ids.every((id) => degree(id) === 2) || links >= count * (count - 1) / 3) return { points: ring(ids) };
  // Bound the all-pairs force calculation across all connected components.
  // DFS order keeps adjacent vertices close in a large mixed graph.
  if (neighbors.size > 256) {
    ids.forEach(placeInRow);
    return { points, gapX: 56, gapY: 60 };
  }
  return { points: relax(ids, neighbors), mixed: true };
}

// Only the small force layout can have irregular gaps. Push close pairs apart
// locally, keeping the rest of the component free to contract.
function separate(points: Points, scale: number) {
  const result = new Map(Array.from(points, ([id, p]) => [id, { ...p }]));
  const nodes = [...result.values()];
  const gap = 41 / scale;
  for (let step = 0; step < 20; step++) {
    let closest = gap;
    for (let i = 1; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = 0; j < i; j++) {
        const b = nodes[j];
        const dx = a.x - b.x, dy = a.y - b.y;
        if (dx * dx + dy * dy >= gap * gap) continue;
        const distance = Math.hypot(dx, dy) || 1;
        const shift = (gap / distance - 1) / 2;
        a.x += dx * shift;
        a.y += dy * shift;
        b.x -= dx * shift;
        b.y -= dy * shift;
        closest = Math.min(closest, distance);
      }
    }
    if (closest * scale > 40) break;
  }
  return result;
}

export function prepareLayout(graph: GraphData) {
  const neighbors: Neighbors = new Map();
  for (const id of graph.nodes) neighbors.set(id, new Set());
  const incoming = new Set<number>();
  for (const { from, to } of graph.edges) {
    if (from === to) continue;
    neighbors.get(from)!.add(to);
    neighbors.get(to)!.add(from);
    if (graph.directed) incoming.add(to);
  }

  const seen = new Set<number>();
  const components: (Component & { width: number; height: number })[] = [];
  let area = 0;
  for (const root of graph.nodes) {
    if (seen.has(root)) continue;
    const ids = [root];
    seen.add(root);
    const stack = [neighbors.get(root)!.values()];
    while (stack.length) {
      const next = stack[stack.length - 1].next();
      if (next.done) {
        stack.pop();
        continue;
      }
      const id = next.value;
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      stack.push(neighbors.get(id)!.values());
    }
    const block = layoutComponent(ids, neighbors, incoming);
    const { left, top, right, bottom } = pointBounds(block.points);
    const width = right - left + spacing;
    const height = bottom - top + spacing;
    components.push({ ...block, width, height });
    area += width * height;
  }

  // Keep the same row breaks when spacing changes. Reserve room between
  // branches and folded rows for weights, without widening short paths.
  components.sort((a, b) => b.height - a.height || b.width - a.width);
  const rowWidth = Math.sqrt(area * 1.6);
  function pack(scale: number) {
    const result: Points = new Map();
    // Interpolate to the shape's tightest gaps without flattening the last
    // few slider steps. These factors precede the canvas-wide scale.
    const t = Math.max(0, (regular - scale) / (regular - compact));
    const stretch = (gap = 0) => 1 + t * Math.max(0, gap / spacing - compact) / scale;
    let x = 0, y = 0, rowHeight = 0, row = 0;
    for (const block of components) {
      if (row && row + block.width > rowWidth + spacing / 2) {
        row = x = 0;
        y += rowHeight;
        rowHeight = 0;
      }
      const points = block.mixed && scale < regular ? separate(block.points, scale) : block.points;
      const { left, top, right, bottom } = pointBounds(points);
      const sx = stretch(block.gapX);
      const sy = stretch(block.gapY);
      for (const [id, point] of points) {
        result.set(id, { x: x + (point.x - left) * sx, y: y + (point.y - top) * sy });
      }
      row += block.width;
      x += (right - left) * sx + spacing;
      rowHeight = Math.max(rowHeight, (bottom - top) * sy + spacing);
    }
    return result;
  }
  const points = pack(1);
  function atSpacing(scale: number) {
    if (scale >= regular) return points;
    const adjusted = pack(scale);
    const base = pointBounds(points);
    const box = pointBounds(adjusted);
    for (const point of adjusted.values()) {
      point.x += (base.right - box.right) / 2;
      point.y += (base.bottom - box.bottom) / 2;
    }
    return adjusted;
  }
  return { points, atSpacing };
}

export function layoutGraph(graph: GraphData) {
  return prepareLayout(graph).points;
}
