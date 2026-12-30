import { foldedRanges, unfoldEffect } from "@codemirror/language";
import { EditorState, RangeSet, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, gutterLineClass, GutterMarker, lineNumberMarkers, lineNumbers, ViewPlugin } from "@codemirror/view";
import { formatShortcut, registerShortcutScope } from "../keybindings";
import { mapBreakpointLines, sameBreakpointLines } from "../editor/drafts/breakpoints";

export const setBreakpointLines = StateEffect.define<readonly number[]>();
export const setDebugLine = StateEffect.define<number | undefined>();
const toggleBreakpointLine = StateEffect.define<number>();

export const breakpointLines = StateField.define<readonly number[]>({
  create: () => [],
  compare: sameBreakpointLines,
  update(lines, transaction) {
    let next = lines;
    const replacement = transaction.effects.find((effect) => effect.is(setBreakpointLines));
    if (replacement) next = replacement.value;
    else if (transaction.docChanged) next = mapBreakpointLines(lines, transaction.startState.doc, transaction.newDoc, transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(toggleBreakpointLine)) {
        const line = effect.value;
        next = next.includes(line) ? next.filter((item) => item !== line) : [...next, line].sort((a, b) => a - b);
      }
    }
    return next;
  },
});

function lineHighlight(setLine: typeof setDebugLine, className: string) {
  const decoration = Decoration.line({ class: className });
  return StateField.define<number | undefined>({
    create: () => undefined,
    update(line, transaction) {
      if (transaction.docChanged) line = undefined;
      for (const effect of transaction.effects) {
        if (effect.is(setLine)) line = effect.value;
      }
      return line;
    },
    provide: (field) => EditorView.decorations.compute([field, "doc"], (state) => {
      const line = state.field(field);
      return line === undefined ? Decoration.none : Decoration.set(decoration.range(state.doc.line(line).from));
    }),
  });
}

const setExceptionLine = StateEffect.define<number | undefined>();
export const debugLine = lineHighlight(setDebugLine, "cm-debug-current-line");
export const exceptionLine = lineHighlight(setExceptionLine, "cm-debug-exception-line");

export function showDebugLine(view: EditorView, requested: number | undefined, reveal: boolean, fault?: number) {
  const { doc } = view.state;
  const line = requested && requested > 0 && requested <= doc.lines ? requested : undefined;
  const changed = view.state.field(debugLine) !== line;
  const exception = fault && fault > 0 && fault <= doc.lines ? fault : undefined;
  const effects: StateEffect<unknown>[] = changed ? [setDebugLine.of(line)] : [];
  if (view.state.field(exceptionLine) !== exception) effects.push(setExceptionLine.of(exception));
  if (!effects.length && !reveal) return;
  if (line !== undefined) {
    const pos = doc.line(line).from;
    // Unfold all enclosing ranges, keeping unrelated folds intact.
    foldedRanges(view.state).between(pos, pos, (from, to) => {
      if (from < pos && pos <= to) effects.push(unfoldEffect.of({ from, to }));
    });
    const block = view.lineBlockAt(pos);
    const top = view.scrollDOM.scrollTop * view.scaleY;
    const bottom = top + view.scrollDOM.clientHeight * view.scaleY - view.documentPadding.top;
    // Leave horizontal scrolling alone while stepping through visible code.
    if (reveal || effects.some(effect => effect.is(unfoldEffect)) || block.top < top || block.bottom > bottom) {
      effects.push(EditorView.scrollIntoView(pos));
    }
  }
  if (effects.length) view.dispatch({ effects });
}

class DebugGutterMarker extends GutterMarker {
  constructor(readonly elementClass: string) { super(); }
}

const breakpointMarker = new DebugGutterMarker("cm-debug-breakpoint");
const pausedMarker = new DebugGutterMarker("cm-debug-paused");
const exceptionMarker = new DebugGutterMarker("cm-debug-exception");

function toggleBreakpointAt(view: EditorView, position: number) {
  view.dispatch({ effects: toggleBreakpointLine.of(view.state.doc.lineAt(position).number) });
}

const breakpointShortcuts = ViewPlugin.define((view) => ({
  destroy: registerShortcutScope(view.contentDOM, "editor", {
    "editor.toggleBreakpoint": () => toggleBreakpointAt(view, view.state.selection.main.head),
  }),
}));

export function codeEditorBreakpointGutter(hint: string, shortcut: string | null) {
  return [
    EditorView.editorAttributes.compute(["doc"], ({ doc }) => ({
      "data-breakpoint-space": doc.lines < 1_000 ? "wide" : doc.lines < 10_000 ? "compact" : "minimal",
    })),
    lineNumberMarkers.compute([breakpointLines, "doc"], (state) =>
      RangeSet.of(state.field(breakpointLines).map(line => breakpointMarker.range(state.doc.line(line).from)), true)),
    gutterLineClass.compute([debugLine, exceptionLine, "doc"], (state) => {
      const active = state.field(debugLine);
      const fault = state.field(exceptionLine);
      const markers = [];
      if (active !== undefined) markers.push(pausedMarker.range(state.doc.line(active).from));
      if (fault !== undefined) markers.push(exceptionMarker.range(state.doc.line(fault).from));
      return RangeSet.of(markers, true);
    }),
    lineNumbers({
      domEventHandlers: {
        click: (view, block, event) => {
          if (!(event.target instanceof HTMLElement) || !event.target.classList.contains("cm-gutterElement")) return false;
          toggleBreakpointAt(view, block.from);
          return true;
        },
        pointerover: (_view, _block, event) => {
          if (event.target instanceof HTMLElement && event.target.classList.contains("cm-gutterElement")) {
            event.target.title = hint;
          }
          return false;
        },
      },
    }),
    breakpointShortcuts,
    shortcut ? EditorView.contentAttributes.of({ "aria-keyshortcuts": formatShortcut(shortcut).replace(/^Ctrl\+/, "Control+") }) : [],
  ];
}

export const codeEditorDebugReadOnly = [
  EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ tabindex: "0" }),
];
