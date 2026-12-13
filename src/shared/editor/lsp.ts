import { findClusterBreak, type Text } from "@codemirror/state";

interface Position {
  line: number;
  character: number;
}

export interface LspDiagnostic {
  range: { start: Position; end: Position };
  code: string;
  severity: number;
  message: string;
  source: string;
}

function offset(doc: Text, { line, character }: Position) {
  if (line >= doc.lines) return doc.length;
  const row = doc.line(Math.max(0, line) + 1);
  return row.from + Math.min(row.length, Math.max(0, character));
}

export function visibleRange(doc: Text, { start, end }: LspDiagnostic["range"]) {
  const from = offset(doc, start);
  const to = offset(doc, end);
  // A full-width space can itself be the offending token.
  if (to > from && /[\S\u3000]/.test(doc.sliceString(from, to))) return { from, to };

  // A missing token often points at a newline or EOF. Underline the nearest
  // visible character instead of rendering an empty marker on the next line.
  let row = doc.lineAt(from);
  if (from < row.to && row.text.slice(from - row.from).trim()) {
    const index = from - row.from + row.text.slice(from - row.from).search(/\S/);
    return { from: row.from + index, to: row.from + findClusterBreak(row.text, index) };
  }
  while (row.number > 1 && !row.text.trim()) row = doc.line(row.number - 1);
  const index = row.text.trimEnd().length;
  return { from: row.from + findClusterBreak(row.text, index, false), to: row.from + index };
}
