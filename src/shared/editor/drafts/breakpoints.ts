import type { ChangeDesc, Text } from "@codemirror/state";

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
