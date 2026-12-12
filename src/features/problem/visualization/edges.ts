import type { GraphEdge } from "./graphData";
import type { Point } from "./layout";

export const nodeRadius = 18;

// Separate parallel and reciprocal edges on opposite sides of the same chord.
export function routeEdges(edges: GraphEdge[], positions: Map<number, Point>) {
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
      const radius = 35 + i * 14;
      const path = `M${a.x - 12} ${a.y - 15} c${-radius} ${-radius * 1.5} ${radius + 24} ${-radius * 1.5} 24 0`;
      return { edge, path, x: a.x, y: a.y - 15 - radius * 1.125 };
    }
    const bend = (i - (group.length - 1) / 2) * (from < to ? 1 : -1) * 58;
    const distance = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const centerX = (a.x + b.x) / 2;
    const centerY = (a.y + b.y) / 2;
    const cx = centerX - (b.y - a.y) * bend / distance;
    const cy = centerY + (b.x - a.x) * bend / distance;
    const rim = (p: Point) => {
      const ratio = (nodeRadius + 2) / (Math.hypot(cx - p.x, cy - p.y) || 1);
      return `${p.x + (cx - p.x) * ratio} ${p.y + (cy - p.y) * ratio}`;
    };
    const path = bend ? `M${rim(a)} Q${cx} ${cy} ${rim(b)}` : `M${rim(a)} L${rim(b)}`;
    return { edge, path, x: (centerX + cx) / 2, y: (centerY + cy) / 2 };
  }));
}
