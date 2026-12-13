import type { DebugVariable, LocalDebug } from "./localDebug";

// A continuation points to more siblings at the current stop. It isn't a
// variable and must not affect indices, name occurrences or graph edges.
export async function readVariablePages(first: readonly DebugVariable[], load: LocalDebug["loadVariableChildren"],
  signal: AbortSignal, { pages = Infinity, neededRows = Infinity } = {}): Promise<readonly DebugVariable[]> {
  signal.throwIfAborted();
  if (first.at(-1)?.nextReference == null || pages <= 1) return first;
  const seen = new Set<number>();
  const rows = first.slice();
  while (seen.size + 1 < pages && rows.length - 1 < neededRows) {
    const next = rows.at(-1)?.nextReference;
    if (next == null) break;
    if (seen.has(next) || !Number.isSafeInteger(next) || next <= 0) {
      throw new Error("Invalid variable page reference.");
    }
    seen.add(next);
    const page = await load(next);
    signal.throwIfAborted();
    if (!page.length) throw new Error("Missing variable page.");
    rows.pop();
    rows.push(...page);
  }
  return rows;
}
