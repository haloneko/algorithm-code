import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { EditorView, keymap, showTooltip, ViewPlugin, type ViewUpdate, type Tooltip } from "@codemirror/view";

export interface CallSignature {
  anchor: number;
  name: string;
  params: { text: string }[];
  active?: { text: string };
  result?: string;
}

const show = StateEffect.define<null>();
const dismiss = StateEffect.define<null>();
type SignatureTooltip = Tooltip & { call: CallSignature };

interface NativeSignatures {
  enabled(state: EditorState): boolean;
  anchor(state: EditorState, pos: number): number | undefined;
  request(state: EditorState, pos: number): Promise<CallSignature | null | undefined>;
}

export function signatureHelp(callAt: (state: EditorState, pos: number) => CallSignature | undefined, native?: NativeSignatures) {
  const resolved = StateEffect.define<CallSignature | null>();
  const signature = StateField.define<SignatureTooltip | null>({
    create: () => null,
    update(previous, transaction) {
      if (transaction.effects.some((effect) => effect.is(dismiss))) return null;
      const reply = transaction.effects.find(effect => effect.is(resolved));
      if (!reply && !transaction.docChanged && !transaction.selection && !transaction.effects.some((effect) => effect.is(show))) return previous;
      const { state } = transaction;
      if (!state.selection.main.empty || state.selection.ranges.length > 1) return null;
      const pos = state.selection.main.head;
      if (!reply && native?.enabled(state)) {
        const anchor = native.anchor(state, pos);
        return previous && anchor === previous.pos ? previous : null;
      }
      const call = reply ? reply.value : callAt(state, pos);
      if (!call) return null;
      const last = previous?.call;
      if (last && call.anchor === last.anchor && call.name === last.name && call.result === last.result &&
          call.active?.text === last.active?.text && call.params.length === last.params.length &&
          call.params.every((param, i) => param.text === last.params[i].text)) return previous;
      return {
        call,
        pos: call.anchor,
        above: true,
        create(view) {
          const dom = view.dom.ownerDocument.createElement("div");
          dom.className = "cm-call-signature";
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

  const queries = native && ViewPlugin.fromClass(class {
    generation = 0;
    timer?: ReturnType<typeof setTimeout>;
    destroy() {
      clearTimeout(this.timer);
      this.generation++;
    }
    update({ view, state, transactions, docChanged, selectionSet }: ViewUpdate) {
      const effects = transactions.flatMap(t => t.effects);
      if (effects.some(e => e.is(dismiss))) { this.destroy(); return; }
      const explicit = effects.some(e => e.is(show));
      if (!docChanged && !selectionSet && !explicit) return;
      this.destroy();
      const pos = state.selection.main.head;
      if (!native.enabled(state) || !state.selection.main.empty || state.selection.ranges.length > 1 ||
          native.anchor(state, pos) === undefined) return;
      const id = this.generation;
      this.timer = setTimeout(async () => {
        const call = await native.request(state, pos);
        if (this.generation !== id || view.state.doc !== state.doc) return;
        const result = call === undefined ? callAt(state, pos) : call;
        view.dispatch({ effects: resolved.of(result ?? null) });
      }, explicit ? 0 : 65);
    }
  });

  return [
    signature,
    queries ?? [],
    EditorView.focusChangeEffect.of((_, focused) => focused ? null : dismiss.of(null)),
    keymap.of([{ key: "Ctrl-Shift-Space", run(view) {
      view.dispatch({ effects: show.of(null) });
      return !!view.state.field(signature) || !!native?.enabled(view.state);
    } }, { key: "Escape", run(view) {
      if (!view.state.field(signature) && !(native?.enabled(view.state) &&
          native.anchor(view.state, view.state.selection.main.head) !== undefined)) return false;
      view.dispatch({ effects: dismiss.of(null) });
      return true;
    } }]),
  ];
}
