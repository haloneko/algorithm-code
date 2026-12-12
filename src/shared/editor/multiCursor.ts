import { SearchQuery } from "@codemirror/search";
import { countColumn, EditorSelection, EditorState, findColumn, type SelectionRange, type StateCommand } from "@codemirror/state";
import { EditorView, rectangularSelection } from "@codemirror/view";

export const multiCursor = [
  EditorState.allowMultipleSelections.of(true),
  EditorView.clickAddsSelectionRange.of((event) => event.altKey && !event.shiftKey),
  rectangularSelection({ eventFilter: (event) => event.button === 0 && event.altKey && event.shiftKey }),
];

// A short line can clip either end of a rectangle. Keep the original columns with
// the immutable selection so reversing direction and undoing a cursor step both work.
type ColumnPosition = { line: number; column: number };
const columnSelections = new WeakMap<EditorSelection, { anchor: ColumnPosition; head: ColumnPosition }>();

function columnPosition(state: EditorState, pos: number): ColumnPosition {
  const line = state.doc.lineAt(pos);
  return { line: line.number, column: countColumn(line.text, state.tabSize, pos - line.from) };
}

function columnSelect(direction: -1 | 1): StateCommand {
  return ({ state, dispatch }) => {
    const { selection, doc, tabSize } = state;
    const previous = columnSelections.get(selection);
    const anchor = previous?.anchor ?? columnPosition(state, selection.main.anchor);
    const head = previous?.head ?? columnPosition(state, selection.main.head);
    const nextLine = head.line + direction;
    if (nextLine < 1 || nextLine > doc.lines) return false;

    const start = Math.min(anchor.line, nextLine);
    const end = Math.max(anchor.line, nextLine);
    const ranges: SelectionRange[] = [];
    for (let i = start; i <= end; i++) {
      const line = doc.line(i);
      const from = findColumn(line.text, anchor.column, tabSize, anchor.column < head.column);
      const to = findColumn(line.text, head.column, tabSize, head.column < anchor.column);
      // A cursor can sit at a short line's end, but a text rectangle may miss the line entirely.
      if (from < 0 || to < 0) continue;
      ranges.push(EditorSelection.range(line.from + from, line.from + to));
    }
    const next = EditorSelection.create(ranges, nextLine < anchor.line ? 0 : ranges.length - 1);
    columnSelections.set(next, { anchor, head: { line: nextLine, column: head.column } });
    dispatch(state.update({ selection: next, scrollIntoView: true, userEvent: "select.column" }));
    return true;
  };
}

export const columnSelectUp = columnSelect(-1);
export const columnSelectDown = columnSelect(1);

// CodeMirror's selection history falls back to a text edit when it runs out of selections.
export function selectionOnly(command: StateCommand): StateCommand {
  return ({ state, dispatch }) => command({ state, dispatch(transaction) {
    if (!transaction.docChanged) dispatch(transaction);
  } });
}

// Keep the same word boundaries as selectNextOccurrence, including after repeated Ctrl+D.
export const selectAllOccurrences: StateCommand = ({ state, dispatch }) => {
  const { main } = state.selection;
  const word = state.wordAt(main.head);
  const target = main.empty ? word : main;
  if (!target) return false;
  const query = new SearchQuery({
    search: state.sliceDoc(target.from, target.to), literal: true, caseSensitive: true,
    wholeWord: word?.from === target.from && word.to === target.to,
  });
  const ranges: SelectionRange[] = [];
  let mainIndex = 0;
  const cursor = query.getCursor(state);
  for (let match = cursor.next(); !match.done; match = cursor.next()) {
    const { from, to } = match.value;
    if (from === target.from) mainIndex = ranges.length;
    ranges.push(EditorSelection.range(from, to));
  }
  if (!ranges.length) return false;
  dispatch(state.update({ selection: EditorSelection.create(ranges, mainIndex), userEvent: "select.search.matches" }));
  return true;
};

export const cursorsAtLineEnds: StateCommand = ({ state, dispatch }) => {
  const cursors: SelectionRange[] = [];
  let mainIndex = 0;
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    // A selection ending at column one doesn't include that last line.
    const last = state.doc.lineAt(range.empty ? range.to : range.to - 1).number;
    if (range === state.selection.main) mainIndex = cursors.length + (range.head === range.to ? last - first : 0);
    for (let line = first; line <= last; line++) {
      cursors.push(EditorSelection.cursor(Math.min(state.doc.line(line).to, range.to)));
    }
  }
  const selection = EditorSelection.create(cursors, mainIndex);
  if (selection.eq(state.selection)) return false;
  dispatch(state.update({ selection, scrollIntoView: true, userEvent: "select" }));
  return true;
};
