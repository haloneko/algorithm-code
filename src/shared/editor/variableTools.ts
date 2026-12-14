import { closeCompletion } from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { Facet, StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, repositionTooltips, showTooltip, ViewPlugin, type TooltipView } from "@codemirror/view";
import { t } from "../../i18n";
import type { CodeLanguage } from "../codeLanguages";
import { variableAt } from "./analysis/variableReferences";

type Target = NonNullable<ReturnType<typeof variableAt>> & { pos: number };
const language = Facet.define<CodeLanguage, CodeLanguage | undefined>({ combine: values => values[0] });
const open = StateEffect.define<Target | null>();
const session = StateField.define<Target | null>({
  create: () => null,
  update(previous, tr) {
    if (tr.docChanged || tr.selection || tr.state.readOnly) return null;
    for (const effect of tr.effects) if (effect.is(open)) return effect.value;
    return previous;
  },
  provide: field => showTooltip.from(field, target => target ? { pos: target.pos, create: renameTooltip } : null),
});

const definition = Decoration.mark({ class: "cm-variable-reference cm-variable-definition" });
const reference = Decoration.mark({ class: "cm-variable-reference" });

function selectionTarget(state: EditorState) {
  const current = state.facet(language);
  return current && variableAt(state, current);
}

function highlights(state: EditorState) {
  const target = selectionTarget(state);
  if (!target) return Decoration.none;
  return Decoration.set(target.ranges.map(range =>
    (range.declaration ? definition : reference).range(range.from, range.to)));
}

const highlight = ViewPlugin.define(view => ({
  decorations: highlights(view.state),
  update(update) {
    if (update.docChanged || update.selectionSet || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = highlights(update.state);
    }
  },
}), { decorations: plugin => plugin.decorations });

export function variableTools(current: CodeLanguage) {
  return [language.of(current), session, highlight];
}

export function canRenameVariable(state: EditorState) {
  return !state.readOnly && !!selectionTarget(state);
}

export function renameVariable(view: EditorView) {
  if (view.state.readOnly) return false;
  const target = selectionTarget(view.state);
  if (!target) return false;
  const cursor = view.state.selection.main.from;
  const range = target.ranges.find(r => r.from <= cursor && cursor <= r.to);
  closeCompletion(view);
  view.dispatch({ effects: open.of({ ...target, pos: range?.from ?? cursor }) });
  return true;
}

export function renameTransaction(state: EditorState, next: string) {
  const target = selectionTarget(state);
  if (!target || state.readOnly || next === target.name || target.validate(next)) return;
  return state.update({
    changes: target.ranges.map(({ from, to }) => ({ from, to, insert: next })),
    annotations: isolateHistory.of("full"),
    userEvent: "input.rename", scrollIntoView: true,
  });
}

function renameTooltip(view: EditorView): TooltipView {
  const target = view.state.field(session)!;
  const doc = view.dom.ownerDocument;
  const dom = doc.createElement("div");
  dom.className = "cm-variable-rename";
  const input = doc.createElement("input");
  input.setAttribute("aria-label", t("editorRename"));
  input.autocomplete = "off";
  input.spellcheck = false;
  input.value = target.name;
  const status = doc.createElement("div");
  status.setAttribute("role", "status");
  const changes = doc.createElement("div");
  changes.className = "cm-rename-changes";
  changes.tabIndex = 0;
  changes.hidden = true;
  dom.append(input, status, changes);

  function validate() {
    const error = target.validate(input.value);
    input.setAttribute("aria-invalid", String(!!error));
    status.textContent = error ? t(error) : t("editorRenameHint");
    changes.hidden = true;
    changes.replaceChildren();
  }

  function togglePreview() {
    if (input.value === target.name || target.validate(input.value)) return;
    if (!changes.hidden) {
      validate();
    } else {
      const source = view.state.doc;
      const rows = doc.createDocumentFragment();
      for (const { from, to } of target.ranges) {
        const line = source.lineAt(from);
        const row = doc.createElement("div");
        const number = doc.createElement("span");
        number.textContent = String(line.number);
        const replacement = doc.createElement("mark");
        replacement.textContent = input.value;
        row.append(number, source.sliceString(Math.max(line.from, from - 16), from).trimStart(),
          replacement, source.sliceString(to, Math.min(line.to, to + 40)));
        rows.append(row);
      }
      changes.append(rows);
      changes.hidden = false;
      status.textContent = t("editorRenameCount", { total: target.ranges.length }) + " · " + target.name + " → " + input.value;
    }
    input.focus({ preventScroll: true });
    repositionTooltips(view);
  }

  function close() {
    view.dispatch({ effects: open.of(null) });
    view.focus();
  }
  function commit() {
    if (view.state.field(session) !== target) return;
    if (input.value === target.name) return close();
    const transaction = renameTransaction(view.state, input.value);
    if (!transaction) return;
    view.dispatch(transaction);
    view.focus();
  }
  input.oninput = () => {
    validate();
    repositionTooltips(view);
  };
  dom.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === "Escape") close();
    else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) togglePreview();
    else if (event.key === "Enter" && event.target === input) commit();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  dom.addEventListener("focusout", () => queueMicrotask(() => {
    if (dom.isConnected && !dom.contains(doc.activeElement) && view.state.field(session) === target) {
      view.dispatch({ effects: open.of(null) });
    }
  }));
  validate();
  return {
    dom, offset: { x: -8, y: 3 },
    mount() {
      input.focus({ preventScroll: true });
      input.select();
    },
  };
}
