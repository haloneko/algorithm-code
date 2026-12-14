import type { ResolveScope } from "../debugScopes";
import { bindingName, boundVariable, type ArrayOptions, type PointerVariable, type VariableBinding } from "./graphOptions";

export function arrayBounds(size: number, options: ArrayOptions, variables: readonly PointerVariable[], resolve?: ResolveScope) {
  function value(binding?: VariableBinding) {
    return binding && boundVariable(binding, variables, resolve)?.vertex;
  }
  const { left, right, exclusive } = options;
  const first = left ? value(left) : 0;
  const last = right ? value(right) : exclusive ? size : size - 1;
  const length = value(options.length);
  const window = !left && !right || first === undefined || last === undefined ? undefined : {
    first, last, end: exclusive ? last : last + 1,
    left: left && bindingName(left), right: right && bindingName(right),
  };
  return { window, length };
}

export function arrayEntries(source: readonly string[], cells: readonly string[], indices: boolean, count: number) {
  const members = new Set<number>();
  const entries = source.slice(0, count).map(raw => {
    if (!indices) return { raw, value: raw };
    const index = Number(raw);
    if (!/^[+]?\d+$/.test(raw.trim()) || !Number.isSafeInteger(index) || index >= cells.length) {
      return { raw, value: undefined };
    }
    members.add(index);
    return { raw, value: cells[index], index };
  });
  return { entries, members };
}

export function visibleRange(total: number, width: number, offset: number, stride: number) {
  const start = Math.max(0, Math.floor(offset / stride) - 3);
  const end = Math.min(total, Math.ceil((offset + width) / stride) + 3);
  return Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);
}
