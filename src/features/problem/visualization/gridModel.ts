import type { LocalDebug } from "../localDebug";
import { GraphDataError, loadGraph } from "./graphData";
import type { StateVariable, VertexStates } from "./graphOptions";

export type Point = { row: number; column: number };

export function gridStats(grid: string[][]) {
  let columns = 0, count = 0, min = Infinity, max = -Infinity;
  for (const row of grid) {
    columns = Math.max(columns, row.length);
    count += row.length;
    for (const text of row) {
      const n = Number(text);
      if (!text.trim() || !Number.isFinite(n)) continue;
      min = Math.min(min, n);
      max = Math.max(max, n);
    }
  }
  return { columns, count, min, max };
}

export function heatLevel(text: string, min: number, max: number) {
  const n = Number(text);
  if (!text.trim() || !Number.isFinite(n)) return;
  return min === max ? 0.5 : (n - min) / (max - min);
}

export function gridPath(grid: string[][], rows: string[][]): Point[] | undefined {
  const points: Point[] = [];
  for (const pair of rows) {
    if (pair.length !== 2 || !pair.every(v => /^\+?\d+$/.test(v.trim()))) return;
    const [row, column] = pair.map(Number);
    if (grid[row]?.[column] === undefined) return;
    points.push({ row, column });
  }
  return points;
}

export function gridStates(grid: string[][], rows: string[][]): VertexStates | undefined {
  const values = new Map<number, number>();
  let boolean = true;
  const columns = grid.reduce((n, row) => Math.max(n, row.length), 0);
  for (let r = 0; r < Math.min(grid.length, rows.length); r++) {
    for (let c = 0; c < Math.min(grid[r].length, rows[r].length); c++) {
      const text = rows[r][c].trim();
      const key = r * columns + c;
      if (/^(true|false)$/i.test(text)) values.set(key, Number(text.toLowerCase() === "true"));
      else {
        if (!text || !Number.isFinite(Number(text))) return;
        boolean = false;
        values.set(key, Number(text));
      }
    }
  }
  return { values, boolean };
}

export async function readOverlay<T>(list: StateVariable | undefined, load: LocalDebug["loadVariableChildren"],
  signal: AbortSignal, parse: (rows: string[][]) => T | undefined) {
  if (!list) return { error: "debugGraphUnavailable" as const };
  try {
    const rows = list.reference == null ? [] : (await loadGraph({
      name: list.rawName, type: "list", value: "", reference: list.reference,
    }, "grid", load, signal)).grid!;
    return { value: parse(rows) };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof GraphDataError) {
      return error.code === "truncated" ? { error: "debugGraphTruncated" as const } : {};
    }
    return { error: "problemDebugVariableLoadFailed" as const };
  }
}
