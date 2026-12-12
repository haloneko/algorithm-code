import { StateEffect, StateField } from "@codemirror/state";
import { EditorView, keymap, showTooltip, type Tooltip } from "@codemirror/view";
import { pythonCallAt } from "./calls";

const dismiss = StateEffect.define<null>();
type SignatureTooltip = Tooltip & { call: NonNullable<ReturnType<typeof pythonCallAt>> };

const signature = StateField.define<SignatureTooltip | null>({
  create: () => null,
  update(previous, transaction) {
    if (transaction.effects.some((effect) => effect.is(dismiss))) return null;
    if (!transaction.docChanged && !transaction.selection) return previous;
    const { state } = transaction;
    if (!state.selection.main.empty || state.selection.ranges.length > 1) return null;
    const call = pythonCallAt(state, state.selection.main.head);
    if (!call) return null;
    const last = previous?.call;
    if (last && call.anchor === last.anchor && call.name === last.name && call.result === last.result &&
        call.active?.name === last.active?.name && call.params.length === last.params.length &&
        call.params.every((param, i) => param.text === last.params[i].text)) return previous;
    return {
      call,
      pos: call.anchor,
      above: true,
      create(view) {
        const dom = view.dom.ownerDocument.createElement("div");
        dom.className = "cm-python-signature";
        dom.setAttribute("role", "tooltip");
        dom.append(call.name + "(");
        call.params.forEach((param, index) => {
          if (index) dom.append(", ");
          if (param === call.active) {
            const active = dom.ownerDocument.createElement("strong");
            active.textContent = param.text;
            dom.append(active);
          } else dom.append(param.text);
        });
        dom.append(call.result ? ") -> " + call.result : ")");
        return { dom, offset: { x: 0, y: 5 } };
      },
    };
  },
  provide: (field) => showTooltip.from(field),
});

export const pythonSignatureHelp = [
  signature,
  EditorView.focusChangeEffect.of((_, focused) => focused ? null : dismiss.of(null)),
  keymap.of([{ key: "Escape", run(view) {
    if (!view.state.field(signature)) return false;
    view.dispatch({ effects: dismiss.of(null) });
    return true;
  } }]),
];
