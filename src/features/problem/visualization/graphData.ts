import type { DebugVariable } from "../localDebug";

export type GraphFormat = "matrix" | "list" | "edges";
export type GraphEdge = { from: number; to: number; weight: number };
export type GraphData = { nodes: number[]; edges: GraphEdge[]; directed: boolean; weighted: boolean };

export class GraphDataError extends Error {
  readonly code: "invalid" | "truncated" | "empty";
  constructor(code: GraphDataError["code"]) {
    super(code);
    this.code = code;
  }
}

export function isGraphContainer({ reference, type }: DebugVariable) {
  return reference != null || type === "list" || type === "tuple";
}

function scalar({ value, reference }: DebugVariable, vertex = false) {
  if (reference != null) throw new GraphDataError("invalid");
  const text = value.trim();
  if (text.endsWith("…") || text.endsWith("...")) throw new GraphDataError("truncated");
  if (!vertex && /^(true|false)$/i.test(text)) return Number(text.toLowerCase() === "true");
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) throw new GraphDataError("invalid");
  const number = Number(text);
  if (!Number.isFinite(number) || (vertex && (!Number.isSafeInteger(number) || number < 0))) {
    throw new GraphDataError("invalid");
  }
  return number;
}

// Count both directions, including repeated neighbors in an adjacency list.
function isSymmetric(edges: GraphEdge[]) {
  const counts = new Map<string, number>();
  for (const { from, to, weight } of edges) {
    if (from === to) continue;
    const key = `${Math.min(from, to)}:${Math.max(from, to)}:${weight}`;
    counts.set(key, (counts.get(key) ?? 0) + (from < to ? 1 : -1));
  }
  return [...counts.values()].every((count) => count === 0);
}

export async function loadGraph(
  variable: DebugVariable,
  format: GraphFormat,
  loadChildren: (reference: number) => Promise<readonly DebugVariable[]>,
  signal: AbortSignal,
): Promise<GraphData> {
  async function children({ reference, type, value }: DebugVariable, allowPair = false) {
    signal.throwIfAborted();
    if (reference == null) {
      // Python's inspector doesn't allocate references for empty containers.
      if ((type === "list" && value === "[]") || (type === "tuple" && value === "()")) return [];
      if (type === "list" || type === "tuple") throw new GraphDataError("truncated");
      throw new GraphDataError("invalid");
    }
    const items = await loadChildren(reference);
    signal.throwIfAborted();
    if (items.some(({ name }) => name === "…" || name === "...")) throw new GraphDataError("truncated");
    // GDB exposes std::pair by member name for both edges and weighted neighbors.
    if (allowPair && /^(?:const )?std::pair</.test(type) && items.length === 2 &&
        items[0].name === "first" && items[1].name === "second") return items;
    if (items.some(({ name }, i) => name !== `[${i}]`)) throw new GraphDataError("invalid");
    return items;
  }

  const rows = await children(variable);
  if (!rows.length) throw new GraphDataError("empty");
  const edges: GraphEdge[] = [];
  const vertices = new Set<number>();
  let hasWeightedNeighbors = false;
  // The debugger services one reference at a time. Don't enqueue the remaining rows after cancellation.
  for (const [i, row] of rows.entries()) {
    const cells = await children(row, format === "edges");
    if (format === "matrix") {
      if (cells.length !== rows.length) throw new GraphDataError("invalid");
      for (const [j, cell] of cells.entries()) {
        const weight = scalar(cell);
        if (weight !== 0) edges.push({ from: i, to: j, weight });
      }
    } else if (format === "list") {
      for (const cell of cells) {
        let neighbor = cell;
        let weight = 1;
        if (isGraphContainer(cell)) {
          const pair = await children(cell, true);
          if (pair.length !== 2) throw new GraphDataError("invalid");
          neighbor = pair[0];
          weight = scalar(pair[1]);
          hasWeightedNeighbors = true;
        }
        const to = scalar(neighbor, true);
        if (to >= rows.length) throw new GraphDataError("invalid");
        edges.push({ from: i, to, weight });
      }
    } else {
      if (cells.length !== 2 && cells.length !== 3) throw new GraphDataError("invalid");
      const from = scalar(cells[0], true);
      const to = scalar(cells[1], true);
      vertices.add(from).add(to);
      edges.push({ from, to, weight: cells.length === 3 ? scalar(cells[2]) : 1 });
    }
  }
  const directed = format === "edges" || !isSymmetric(edges);
  return {
    nodes: format === "edges" ? [...vertices].sort((a, b) => a - b) : [...rows.keys()],
    edges: directed ? edges : edges.filter(({ from, to }) => from <= to),
    directed,
    weighted: hasWeightedNeighbors || edges.some(({ weight }) => weight !== 1),
  };
}
