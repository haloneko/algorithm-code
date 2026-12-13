import type { GraphEdge } from "./graphData";
import type { Point } from "./layout";

export const nodeRadius = 18;
export const arrowSize = 9;

// Separate parallel and reciprocal edges on opposite sides of the same chord.
export function routeEdges(edges: GraphEdge[], positions: Map<number, Point>, compactCenter?: Point, directed = false) {
  // The marker is anchored at its center. End the shaft underneath the solid
  // part of the head while keeping the tip at the original vertex clearance.
  const inset = directed ? arrowSize / 2 : 0;
  const groups = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    const { from, to } = edge;
    const key = from <= to ? `${from}:${to}` : `${to}:${from}`;
    const group = groups.get(key);
    if (group) group.push(edge);
    else groups.set(key, [edge]);
  }
  return [...groups.values()].flatMap((group) => group.map((edge, i) => {
    const { from, to } = edge;
    const a = positions.get(from)!;
    const b = positions.get(to)!;
    if (from === to) {
      // In tight rings a loop facing up from the bottom can disappear behind
      // another node. Rotate the entire curve and its label towards the outside.
      const dx = compactCenter ? a.x - compactCenter.x : 0;
      const dy = compactCenter ? a.y - compactCenter.y : 0;
      const length = Math.hypot(dx, dy);
      const ux = length ? dx / length : 0;
      const uy = length ? dy / length : -1;
      const point = (x: number, y: number) => `${a.x - uy * x + ux * y} ${a.y + ux * x + uy * y}`;
      const radius = (compactCenter ? 31 : 35) + i * 14;
      const slope = 1.5;
      const h = 15 + radius * slope;
      const back = inset / Math.hypot(1, slope);
      const end = point(12 + back, 15 + back * slope);
      const path = `M${point(-12, 15)} C${point(-12 - radius, h)} ${point(12 + radius, h)} ${end}`;
      const offset = 15 + radius * 1.125;
      return { edge, path, x: a.x + ux * offset, y: a.y + uy * offset };
    }
    const parallel = (i - (group.length - 1) / 2) * (from < to ? 1 : -1) * 58;
    const distance = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const centerX = (a.x + b.x) / 2;
    const centerY = (a.y + b.y) / 2;
    const nx = (a.y - b.y) / distance;
    const ny = (b.x - a.x) / distance;
    // Short chords have no space between the rims for a 9-unit arrowhead.
    // Bow them outwards on rings and move the weight clear of the tip.
    const compact = Math.sqrt(Math.min(1, Math.max(0, (64 - distance) / 20)));
    const side = compactCenter && (centerX - compactCenter.x) * nx + (centerY - compactCenter.y) * ny < 0 ? -1 : 1;
    const bend = parallel || side * 26 * compact;
    const cx = centerX + nx * bend;
    const cy = centerY + ny * bend;
    const rim = (p: Point, extra = 0) => {
      const ratio = (nodeRadius + 2 + extra) / (Math.hypot(cx - p.x, cy - p.y) || 1);
      return `${p.x + (cx - p.x) * ratio} ${p.y + (cy - p.y) * ratio}`;
    };
    const path = bend ? `M${rim(a)} Q${cx} ${cy} ${rim(b, inset)}` : `M${rim(a)} L${rim(b, inset)}`;
    const offset = bend / 2 + Math.sign(bend) * 20 * compact;
    return { edge, path, x: centerX + nx * offset, y: centerY + ny * offset };
  }));
}
