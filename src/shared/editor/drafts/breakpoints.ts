import type { ChangeDesc, Text } from "@codemirror/state";

export interface SavedBreakpoint {
  line: number;
  text: string;
  before?: string;
  after?: string;
}

export function saveBreakpoints(doc: Text, lines: readonly number[]): SavedBreakpoint[] {
  return normalizeBreakpointLines(lines, doc.lines).slice(0, 256).map(line => ({
    line, text: doc.line(line).text,
    before: line > 1 ? doc.line(line - 1).text : undefined,
    after: line < doc.lines ? doc.line(line + 1).text : undefined,
  }));
}

export function restoreBreakpoints(doc: Text, saved: SavedBreakpoint[]) {
  const lines: number[] = [];
  const pending: SavedBreakpoint[] = [];
  const candidates = new Map<string, number[]>();
  for (const entry of saved) {
    if (typeof entry?.text === "string") candidates.set(entry.text, []);
  }
  if (candidates.size) {
    for (let line = 1; line <= doc.lines; line++) candidates.get(doc.line(line).text)?.push(line);
  }
  for (const entry of saved) {
    const matches = candidates.get(entry?.text) ?? [];
    const contextual = matches.filter(line =>
      (line === 1 ? undefined : doc.line(line - 1).text) === entry.before &&
      (line === doc.lines ? undefined : doc.line(line + 1).text) === entry.after);
    if (contextual.includes(entry.line)) lines.push(entry.line);
    else if (contextual.length === 1) lines.push(contextual[0]);
    else if (matches.length === 1) lines.push(matches[0]);
    else pending.push(entry);
  }
  return { lines: normalizeBreakpointLines(lines, doc.lines), pending };
}

export function normalizeBreakpointLines(lines: readonly number[], lineCount: number) {
  return [...new Set(lines.filter((line) => Number.isInteger(line) && line >= 1 && line <= lineCount))]
    .sort((left, right) => left - right);
}

export function sameBreakpointLines(left: readonly number[], right: readonly number[]) {
  return left.length === right.length && left.every((line, index) => line === right[index]);
}

export function mapBreakpointLines(lines: readonly number[], before: Text, after: Text, changes: ChangeDesc) {
  return normalizeBreakpointLines(lines.flatMap((number) => {
    const { from, to } = before.line(number);
    // Drop a deleted line with its newline. Otherwise follow its original start through edits.
    const start = number < before.lines ? from : from - 1;
    const end = Math.min(to + 1, before.length);
    if (start >= 0 && changes.mapPos(start, -1) === changes.mapPos(end, 1)) return [];
    return [after.lineAt(changes.mapPos(from, 1)).number];
  }), after.lines);
}
