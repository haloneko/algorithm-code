import type { DebugVariable } from "../localDebug";
import { readVariablePages } from "../variablePages";

export type GraphFormat = "grid" | "array" | "matrix" | "list" | "edges";
export type GraphEdgeMode = "distance" | "color" | "ignore" | "distanceColor" | "colorDistance";
export type GraphEdge = { from: number; to: number; weight: number; color?: string };
export type GraphData = { grid?: string[][]; cells?: string[]; nodes: number[]; edges: GraphEdge[]; directed: boolean; weighted: boolean };

// A fresh debugger reference doesn't necessarily mean any vertices or edges
// changed. Keep the canvas's cached paths and color map for unchanged graphs.
export function sameGraph(a: GraphData, b: GraphData) {
  if (a.grid || b.grid) {
    const right = b.grid;
    return !!a.grid && !!right && a.grid.length === right.length && a.grid.every((row, i) =>
      row.length === right[i].length && row.every((cell, j) => cell === right[i][j]));
  }
  if (a.cells || b.cells) {
    const right = b.cells;
    return !!a.cells && !!right && a.cells.length === right.length && a.cells.every((cell, i) => cell === right[i]);
  }
  return a.directed === b.directed && a.weighted === b.weighted &&
    a.nodes.length === b.nodes.length && a.edges.length === b.edges.length &&
    a.nodes.every((id, index) => id === b.nodes[index]) &&
    a.edges.every(({ from, to, weight, color }, index) => {
      const edge = b.edges[index];
      return from === edge.from && to === edge.to && weight === edge.weight && color === edge.color;
    });
}

export class GraphDataError extends Error {
  readonly code: "invalid" | "truncated" | "empty";
  constructor(code: GraphDataError["code"]) {
    super(code);
    this.code = code;
  }
}

export function isGraphContainer({ reference, type }: DebugVariable) {
  return reference != null || type === "list" || type === "tuple" || type === "deque";
}

export function arrayCells(rows: readonly DebugVariable[]) {
  return rows.map(({ name, value, reference, type }, index) => {
    if (name === "…" || name === "...") throw new GraphDataError("truncated");
    if (name !== `[${index}]` || reference != null || ["list", "tuple", "deque", "dict", "set"].includes(type)) {
      throw new GraphDataError("invalid");
    }
    return value;
  });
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

// Keep quoted labels distinct from numeric zero, which denotes a missing matrix edge.
function colorValue(cell: DebugVariable): number | string {
  const text = cell.value.trim();
  if (text.length >= 2 && (text[0] === '"' || text[0] === "'") && text.at(-1) === text[0]) {
    const label = text.slice(1, -1).trim();
    if (!label) throw new GraphDataError("invalid");
    return label;
  }
  return scalar(cell);
}

// Count both directions, including repeated neighbors in an adjacency list.
function isSymmetric(edges: GraphEdge[]) {
  const counts = new Map<string, number>();
  for (const { from, to, weight, color } of edges) {
    if (from === to) continue;
    const key = `${Math.min(from, to)}:${Math.max(from, to)}:${weight}:${color ?? ""}`;
    counts.set(key, (counts.get(key) ?? 0) + (from < to ? 1 : -1));
  }
  return [...counts.values()].every((count) => count === 0);
}

export async function loadGraph(
  variable: DebugVariable,
  format: GraphFormat,
  loadChildren: (reference: number) => Promise<readonly DebugVariable[]>,
  signal: AbortSignal,
  mode: GraphEdgeMode = "distance",
  onProgress?: (completed: number, total: number) => void,
): Promise<GraphData> {
  async function children({ reference, type, value }: DebugVariable, allowPair = false) {
    signal.throwIfAborted();
    if (reference == null) {
      // Also accept snapshots that describe empty containers without references.
      if ((type === "deque" && value === "deque([])") || (type === "list" && value === "[]") || (type === "tuple" && value === "()")) return [];
      if (type === "list" || type === "tuple") throw new GraphDataError("truncated");
      throw new GraphDataError("invalid");
    }
    const items = await readVariablePages(await loadChildren(reference), loadChildren, signal);
    if (items.some(({ name }) => name === "…" || name === "...")) throw new GraphDataError("truncated");
    // GDB exposes std::pair by member name for both edges and weighted neighbors.
    if (allowPair && /^(?:const )?std::pair</.test(type) && items.length === 2 &&
        items[0].name === "first" && items[1].name === "second") return items;
    if (items.some(({ name }, i) => name !== `[${i}]`)) throw new GraphDataError("invalid");
    return items;
  }

  const combined = mode === "distanceColor" || mode === "colorDistance";
  if (format === "matrix" && combined) throw new GraphDataError("invalid");
  const rows = await children(variable);
  if (format === "grid") {
    const grid: string[][] = [];
    for (const row of rows) {
      signal.throwIfAborted();
      if (row.type === "str" && row.reference == null) {
        // The Python driver returns repr(). Never split an escape or a truncated preview into fake cells.
        if (row.value.endsWith("…")) throw new GraphDataError("truncated");
        if (!/^(['"])[^\\]*\1$/u.test(row.value)) throw new GraphDataError("invalid");
        grid.push(Array.from(row.value.slice(1, -1)));
      } else {
        const items = await children(row, true);
        const pair = items[0]?.name === "first";
        grid.push(arrayCells(pair ? items.map((item, i) => ({ ...item, name: `[${i}]` })) : items));
      }
      onProgress?.(grid.length, rows.length);
    }
    return { grid, nodes: [], edges: [], directed: false, weighted: false };
  }
  if (format === "array") {
    return { cells: arrayCells(rows), nodes: rows.map((_, i) => i), edges: [], directed: false, weighted: false };
  }
  if (!rows.length) throw new GraphDataError("empty");
  onProgress?.(0, rows.length);
  const edges: GraphEdge[] = [];
  const vertices = new Set<number>();
  let explicitDistance = false;

  // Adjacency entries and edge rows share the same optional fields after the vertex IDs.
  function addEdge(from: number, to: number, fields: readonly DebugVariable[]) {
    if (!fields.length || mode === "ignore") {
      edges.push({ from, to, weight: 1 });
      return;
    }
    if (fields.length !== (combined ? 2 : 1)) throw new GraphDataError("invalid");
    const weight = mode === "color" ? 1 : scalar(fields[mode === "colorDistance" ? 1 : 0]);
    const edge: GraphEdge = { from, to, weight };
    if (mode !== "distance") edge.color = String(colorValue(fields[mode === "distanceColor" ? 1 : 0]));
    if (combined || (format === "list" && mode === "distance")) explicitDistance = true;
    edges.push(edge);
  }

  // The debugger services one reference at a time. Don't enqueue the remaining rows after cancellation.
  for (const [i, row] of rows.entries()) {
    const cells = await children(row, format === "edges");
    if (format === "matrix") {
      if (cells.length !== rows.length) throw new GraphDataError("invalid");
      for (const [j, cell] of cells.entries()) {
        if (mode === "distance") {
          const weight = scalar(cell);
          if (weight !== 0) edges.push({ from: i, to: j, weight });
        } else {
          const value = colorValue(cell);
          if (value === 0) continue;
          const edge: GraphEdge = { from: i, to: j, weight: 1 };
          if (mode === "color") edge.color = String(value);
          edges.push(edge);
        }
      }
    } else if (format === "list") {
      for (const cell of cells) {
        const entry = isGraphContainer(cell) ? await children(cell, true) : undefined;
        if (entry && entry.length < 2) throw new GraphDataError("invalid");
        const to = scalar(entry ? entry[0] : cell, true);
        if (to >= rows.length) throw new GraphDataError("invalid");
        addEdge(i, to, entry ? entry.slice(1) : []);
      }
    } else {
      if (cells.length < 2) throw new GraphDataError("invalid");
      const from = scalar(cells[0], true);
      const to = scalar(cells[1], true);
      vertices.add(from).add(to);
      addEdge(from, to, cells.slice(2));
    }
    onProgress?.(i + 1, rows.length);
  }
  const directed = format === "edges" || !isSymmetric(edges);
  return {
    nodes: format === "edges" ? [...vertices].sort((a, b) => a - b) : [...rows.keys()],
    edges: directed ? edges : edges.filter(({ from, to }) => from <= to),
    directed,
    weighted: explicitDistance || edges.some(({ weight }) => weight !== 1),
  };
}
