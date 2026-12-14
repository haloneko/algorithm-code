import { EditorSelection, EditorState, findClusterBreak, StateEffect, StateField } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

const toggle = StateEffect.define<null>();

export const overtype = StateField.define<boolean>({
  create: () => false,
  update: (enabled, transaction) => transaction.effects.some(effect => effect.is(toggle)) ? !enabled : enabled,
});

export function overwriteText(state: EditorState, text: string) {
  let next = 1;
  return state.changeByRange(range => {
    const limit = state.selection.ranges[next++]?.from ?? state.doc.length;
    let to = range.to;
    if (range.empty) {
      const line = state.doc.lineAt(to);
      for (let i = 0; i < text.length && to < line.to; i = findClusterBreak(text, i)) {
        const end = line.from + findClusterBreak(line.text, to - line.from);
        if (end > limit) break;
        to = end;
      }
    }
    return {
      changes: { from: range.from, to, insert: text },
      range: EditorSelection.cursor(range.from + text.length),
    };
  });
}

export const overtypeExtension = [
  overtype,
  EditorView.domEventHandlers({
    keydown(event, view) {
      if (event.key !== "Insert" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
          event.isComposing || view.state.readOnly) return false;
      if (!event.repeat) view.dispatch({ effects: toggle.of(null) });
      return true;
    },
  }),
  EditorView.inputHandler.of((view, from, to, text) => {
    const { state } = view;
    // Leave IME composition, deletion, and line breaks to CodeMirror.
    if (!state.field(overtype) || state.readOnly || view.compositionStarted || !text || /[\r\n]/.test(text) ||
        from !== state.selection.main.from || to !== state.selection.main.to) return false;
    view.dispatch({ ...overwriteText(state, text), userEvent: "input.type", scrollIntoView: true });
    return true;
  }),
];
