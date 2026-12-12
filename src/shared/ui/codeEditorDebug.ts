import { EditorState, RangeSet, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, lineNumberMarkers, lineNumbers, ViewPlugin } from "@codemirror/view";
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

const currentLine = Decoration.line({ class: "cm-debug-current-line" });

export const debugLine = StateField.define<number | undefined>({
  create: () => undefined,
  update(line, transaction) {
    if (transaction.docChanged) line = undefined;
    for (const effect of transaction.effects) {
      if (effect.is(setDebugLine)) line = effect.value;
    }
    return line;
  },
  provide: (field) => [
    EditorView.decorations.compute([field, "doc"], (state) => {
      const line = state.field(field);
      return line === undefined ? Decoration.none : Decoration.set(currentLine.range(state.doc.line(line).from));
    }),
    // Keep both indicators on stable parents. CodeMirror recycles individual
    // lines and gutter elements when the viewport changes.
    EditorView.updateListener.of(({ view, state, startState, geometryChanged }) => {
      const line = state.field(field);
      const previous = startState.field(field);
      if (line === previous && (!line || !geometryChanged)) return;
      const { scrollDOM, scaleY } = view;
      if (line === undefined) {
        delete scrollDOM.dataset.debugPosition;
        return;
      }
      const block = view.lineBlockAt(state.doc.line(line).from);
      const top = (view.documentPadding.top + block.top) / scaleY;
      const last = parseFloat(scrollDOM.style.getPropertyValue("--debug-line-top"));
      if (line !== previous || top !== last) {
        const move = previous !== undefined && previous !== line && Math.abs(top - last) <= 8 * block.height / scaleY;
        scrollDOM.dataset.debugPosition = move ? "move" : "show";
        scrollDOM.style.setProperty("--debug-line-top", `${top}px`);
      }
      scrollDOM.style.setProperty("--debug-line-height", `${block.height / scaleY}px`);
    }),
  ],
});

export function showDebugLine(view: EditorView, requested: number | undefined, reveal: boolean) {
  const { doc } = view.state;
  const line = requested && requested > 0 && requested <= doc.lines ? requested : undefined;
  const changed = view.state.field(debugLine) !== line;
  if (!changed && !reveal) return;
  const effects: StateEffect<unknown>[] = changed ? [setDebugLine.of(line)] : [];
  if (line !== undefined) {
    const pos = doc.line(line).from;
    const block = view.lineBlockAt(pos);
    const top = view.scrollDOM.scrollTop * view.scaleY;
    const bottom = top + view.scrollDOM.clientHeight * view.scaleY - view.documentPadding.top;
    // Leave horizontal scrolling alone while stepping through visible code.
    if (reveal || block.top < top || block.bottom > bottom) effects.push(EditorView.scrollIntoView(pos));
  }
  if (effects.length) view.dispatch({ effects });
}

class DebugGutterMarker extends GutterMarker {
  constructor(readonly elementClass: string) { super(); }
}

const breakpointMarker = new DebugGutterMarker("cm-debug-breakpoint");
const pausedMarker = new DebugGutterMarker("cm-debug-paused");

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
    lineNumberMarkers.compute([breakpointLines, debugLine, "doc"], (state) => {
      const markers = state.field(breakpointLines).map((line) => breakpointMarker.range(state.doc.line(line).from));
      const active = state.field(debugLine);
      if (active !== undefined) markers.push(pausedMarker.range(state.doc.line(active).from));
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
