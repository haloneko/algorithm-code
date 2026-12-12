import type { DebugVariable } from "../localDebug";
import type { GraphData, GraphEdgeMode, GraphFormat } from "./graphData";

export interface PointerVariable {
  key: string;
  name: string;
  global: boolean;
  vertex: number;
}

export type PointerBinding = Omit<PointerVariable, "vertex"> & { color: string };

export interface GraphOptions {
  modes: Partial<Record<GraphFormat, GraphEdgeMode>>;
  spacing: number;
  colors: ReadonlyMap<string, string>;
  pointers: readonly PointerBinding[];
}

export const defaultGraphOptions: GraphOptions = {
  modes: {}, spacing: 1, colors: new Map(), pointers: [],
};

export const pointerColors = ["#e66a3b", "#258ad9", "#a16add", "#0b9b80"];

// References and values change on every step. Bind by scope, name and occurrence
// so a shadowing local or a different frame cannot take over an existing pointer.
export function pointerVariables(variables: readonly DebugVariable[], scope: string, global: boolean): PointerVariable[] {
  const occurrences = new Map<string, number>();
  const result: PointerVariable[] = [];
  for (const { name, reference, value, group } of variables) {
    const occurrence = occurrences.get(name) ?? 0;
    occurrences.set(name, occurrence + 1);
    if (group || reference != null || !/^[+-]?\d+$/.test(value.trim())) continue;
    const vertex = Number(value);
    if (!Number.isSafeInteger(vertex)) continue;
    result.push({
      key: JSON.stringify([scope, name, occurrence]), global, vertex,
      name: (global ? "::" : "") + name + (occurrence ? ` #${occurrence + 1}` : ""),
    });
  }
  return result;
}

export function activePointers(bindings: readonly PointerBinding[], variables: readonly PointerVariable[], nodes: number[]) {
  return bindings.flatMap(({ key, name, color }) => {
    const variable = variables.find((item) => item.key === key);
    return variable && nodes.includes(variable.vertex) ? [{ key, name, color, vertex: variable.vertex }] : [];
  });
}

const namedColors = new Map(Object.entries({
  red: "#ef4444", orange: "#ed831d", yellow: "#eab308", green: "#16a34a", blue: "#3982e5",
  purple: "#a06ada", cyan: "#089ebc", pink: "#ec4899", gray: "#808080", grey: "#808080",
  black: "#000000", white: "#ffffff",
}));

// Debugger text is a category, never a CSS expression. A stable hue keeps a
// category recognizable when an edge is added, removed or reordered.
export function categoryColor(label: string) {
  const name = label.toLowerCase();
  if (/^#[\da-f]{6}$/.test(name)) return name;
  if (/^#[\da-f]{3}$/.test(name)) return "#" + [...name.slice(1)].map((v) => v + v).join("");
  const known = namedColors.get(name);
  if (known) return known;
  let hash = 0;
  for (const char of label) hash = (Math.imul(31, hash) + char.charCodeAt(0)) | 0;
  const hue = ((hash * 137.508 % 360) + 360) % 360;
  // HSL with fixed saturation and lightness, converted for native color inputs.
  return "#" + [0, 8, 4].map((offset) => {
    const k = (offset + hue / 30) % 12;
    return Math.round(128 - 88 * Math.max(-1, Math.min(k - 3, 9 - k, 1))).toString(16);
  }).join("");
}

export function graphColors(graph: GraphData | undefined, overrides: GraphOptions["colors"]) {
  const colors = new Map<string, string>();
  for (const { color } of graph?.edges ?? []) {
    if (color !== undefined && !colors.has(color)) colors.set(color, overrides.get(color) ?? categoryColor(color));
  }
  return colors;
}
