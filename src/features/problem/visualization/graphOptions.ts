import type { DebugFrame, DebugVariable } from "../localDebug";
import type { BindingRange, ResolveScope, ScopeBinding } from "../debugScopes";
import type { GraphData, GraphEdgeMode, GraphFormat } from "./graphData";

interface VariableIdentity {
  key: string;
  name: string;
  scope: string;
  rawName: string;
}

export type VariableBinding = VariableIdentity & ScopeBinding;
type VariableChoice = VariableIdentity & { global: boolean; frame?: DebugFrame; occurrence: number };
export type PointerVariable = VariableChoice & { vertex: number };
export type PointerBinding = VariableBinding & { color: string };
export type StateVariable = VariableChoice & { reference?: number };

export interface ArrayOptions {
  left?: VariableBinding;
  right?: VariableBinding;
  exclusive: boolean;
  auxiliary?: VariableBinding;
  length?: VariableBinding;
  structure: "stack" | "queue";
  indices: boolean;
}

export interface GridOptions {
  row?: VariableBinding;
  column?: VariableBinding;
  path?: VariableBinding;
  vis?: VariableBinding;
  heat: boolean;
  changes: boolean;
}

export interface GraphOptions {
  grid: GridOptions;
  array: ArrayOptions;
  graphRange: BindingRange;
  modes: Partial<Record<GraphFormat, GraphEdgeMode>>;
  spacing: number;
  colors: ReadonlyMap<string, string>;
  pointers: readonly PointerBinding[];
  stateList?: VariableBinding;
  showStateValues: boolean;
  stateColors: ReadonlyMap<number, string>;
}

export const defaultGraphOptions: GraphOptions = {
  grid: { heat: false, changes: true },
  array: { exclusive: false, structure: "stack", indices: true },
  graphRange: "fixed", modes: {}, spacing: 1, colors: new Map(), pointers: [],
  showStateValues: false, stateColors: new Map(),
};

export const pointerColors = ["#e66a3b", "#258ad9", "#a16add", "#0b9b80"];

// Keep debugger names separate from display labels such as ::u and u #2.
export function graphVariables(variables: readonly DebugVariable[], scope: string, global: boolean, graphReference?: number,
  frame?: DebugFrame) {
  const occurrences = new Map<string, number>();
  const pointers: PointerVariable[] = [];
  const lists: StateVariable[] = [];
  for (const { name, reference, value, group, type } of variables) {
    const occurrence = occurrences.get(name) ?? 0;
    occurrences.set(name, occurrence + 1);
    if (group) continue;
    const binding = {
      key: JSON.stringify([scope, name, occurrence]), scope, global, frame, rawName: name, occurrence,
      name: (global ? "::" : "") + name + (occurrence ? ` #${occurrence + 1}` : ""),
    };
    if (reference != null) {
      if (reference !== graphReference && (type === "list" || type === "tuple" || type === "deque" ||
          /\[\d*\]$|\b(?:vector|deque|array|stack|queue)</.test(type))) lists.push({ ...binding, reference });
    } else if ((type === "deque" && value === "deque([])") || (type === "list" && value === "[]") || (type === "tuple" && value === "()")) {
      lists.push(binding);
    } else if (/^[+-]?\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value))) {
      pointers.push({ ...binding, vertex: Number(value) });
    }
  }
  return { pointers, lists };
}

function bindVariable(choice: VariableChoice, range: BindingRange): VariableBinding {
  const { key, name, scope, rawName } = choice;
  return { key, name, scope, rawName, range };
}

export function indexBinding(choice: PointerVariable, resolveScope?: ResolveScope): VariableBinding {
  const binding = bindVariable(choice, "visible");
  // Respect an explicit choice of a caller, a duplicate, or a shadowed global.
  if (choice.frame || choice.occurrence) binding.range = "fixed";
  else if (choice.global && resolveScope && resolveScope(binding) !== choice.scope) binding.range = "global";
  return binding;
}

export function pointerBinding(choice: PointerVariable, color: string, resolveScope?: ResolveScope): PointerBinding {
  return { ...indexBinding(choice, resolveScope), color };
}

export function stateBinding(choice: StateVariable): VariableBinding {
  return bindVariable(choice, choice.global ? "global" : "fixed");
}

export function boundVariable<T extends VariableChoice>(binding: VariableBinding, variables: readonly T[], resolveScope?: ResolveScope) {
  if (!resolveScope || binding.range === "fixed") return variables.find((item) => item.key === binding.key);
  const scope = resolveScope(binding);
  return variables.find((item) => item.scope === scope && item.rawName === binding.rawName && item.occurrence === 0);
}

export function bindingName(binding: VariableBinding) {
  if (binding.range === "visible") return binding.rawName;
  if (binding.range === "global") return `::${binding.rawName}`;
  return binding.name;
}

export function activePointers(bindings: readonly PointerBinding[], variables: readonly PointerVariable[], nodes: number[],
  resolveScope?: ResolveScope) {
  return bindings.flatMap((binding) => {
    const { key, color } = binding;
    const name = bindingName(binding);
    const variable = boundVariable(binding, variables, resolveScope);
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

export interface VertexStates {
  values: ReadonlyMap<number, number>;
  boolean: boolean;
}

// Use actual vertex IDs, including gaps in an edge list. Entries outside the
// graph (e.g. the unused index 0 of a one-based array) don't affect the palette.
export function vertexStates(nodes: readonly number[], rows: readonly DebugVariable[]): VertexStates | undefined {
  const values = new Map<number, number>();
  let boolean = true;
  for (const id of nodes) {
    const row = rows[id];
    if (!row) continue;
    if (row.name !== `[${id}]` || row.reference != null) return;
    const text = row.value.trim();
    if (/^(true|false)$/i.test(text)) {
      values.set(id, Number(text.toLowerCase() === "true"));
    } else if (/^[+-]?inf(?:inity)?$/i.test(text)) {
      boolean = false;
      values.set(id, text.startsWith("-") ? -Infinity : Infinity);
    } else {
      const number = Number(text);
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text) || !Number.isFinite(number)) return;
      boolean = false;
      values.set(id, number);
    }
  }
  return { values, boolean };
}

export function statePalette(states: VertexStates | undefined, overrides: GraphOptions["stateColors"]) {
  const colors = new Map<number, string>();
  if (!states) return colors;
  const codes = new Set(states.values.values());
  codes.delete(0);
  for (const code of [...codes].sort((a, b) => a - b)) {
    const color = code === 1 ? "#24b585" : code === 2 ? "#f5aa3c" : code === 3 ? "#a78bfa" : categoryColor(String(code));
    colors.set(code, overrides.get(code) ?? color);
  }
  return colors;
}

export function stateLabel(code: number, boolean: boolean) {
  if (code === Infinity) return "inf";
  if (code === -Infinity) return "-inf";
  return boolean ? (code ? "True" : "False") : String(code);
}

// Choose a readable vertex number for both native color-picker extremes.
export function stateTextColor(color: string) {
  const [r, g, b] = [1, 3, 5].map((offset) => {
    const c = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000000" : "#ffffff";
}
