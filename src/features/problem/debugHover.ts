import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { hoverTooltip } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import type { DebugVariable, LocalDebug } from "./localDebug";
import { valueKind } from "./variableValue";

type Snapshot = Pick<LocalDebug, "variables" | "globalsReference" | "loadVariableChildren">;

// Stop at the first match. In particular, an unread local page may shadow a global.
async function lookup(rows: readonly DebugVariable[], name: string, load: Snapshot["loadVariableChildren"], signal: AbortSignal) {
  const visited = new Set<number>();
  while (!signal.aborted) {
    const match = rows.find(row => row.nextReference == null && row.name === name);
    if (match) return match;
    const next = rows.at(-1)?.nextReference;
    if (!next || visited.has(next)) return;
    visited.add(next);
    rows = await load(next);
  }
}

export async function debugValueAt(state: EditorState, pos: number, side: -1 | 1, snapshot: Snapshot, signal: AbortSignal) {
  const token = syntaxTree(state).resolveInner(pos, side);
  const text = (node: SyntaxNode) => state.sliceDoc(node.from, node.to);
  const identifier = (node: SyntaxNode) => node.name === "Identifier" || node.name === "VariableName";
  const { variables = [], globalsReference, loadVariableChildren: load } = snapshot;
  if (signal.aborted) return;

  async function root(name: string) {
    const local = await lookup(variables, name, load, signal);
    if (local || signal.aborted || globalsReference == null) return local;
    return lookup(await load(globalsReference), name, load, signal);
  }

  // Resolve only paths present in the debugger snapshot, never evaluate user expressions.
  async function resolve(node: SyntaxNode, depth = 0): Promise<DebugVariable | undefined> {
    if (depth > 12 || signal.aborted) return;
    if (identifier(node)) {
      if (node.parent?.name === "ScopedIdentifier") return;
      return root(text(node));
    }
    if (!["MemberExpression", "FieldExpression", "SubscriptExpression"].includes(node.name)) return;
    const base = node.firstChild, last = node.lastChild;
    if (!base || !last) return;
    let key: string;
    if (last.name === "PropertyName" || last.name === "FieldIdentifier") {
      key = text(last);
    } else if (last.name === "]") {
      const index = node.getChild("[")?.nextSibling;
      if (!index || index.nextSibling?.name !== "]") return;
      const value = identifier(index) ? (await root(text(index)))?.value : text(index);
      if (!value || !/^(?:0|[1-9]\d*)$/.test(value)) return;
      key = "[" + value + "]";
    } else return;
    const parent = await resolve(base, depth + 1);
    if (parent?.reference == null || signal.aborted) return;
    return lookup(await load(parent.reference), key, load, signal);
  }

  const target = identifier(token) ? token :
    ["PropertyName", "FieldIdentifier", "Number", "[", "]"].includes(token.name) ? token.parent : null;
  if (!target || target.from === target.to) return;
  const variable = await resolve(target);
  if (!variable || signal.aborted) return;
  return { from: token.from, to: token.to, name: text(target), variable };
}

export function debugHover(snapshot: Snapshot, signal: AbortSignal) {
  return hoverTooltip(async (view, pos, side) => {
    const match = await debugValueAt(view.state, pos, side, snapshot, signal).catch(() => undefined);
    if (!match || signal.aborted) return null;
    const { name, variable } = match;
    return {
      pos: match.from, end: match.to, above: true,
      create() {
        const doc = view.dom.ownerDocument;
        const dom = doc.createElement("div");
        dom.className = "debug-hover";
        dom.setAttribute("role", "tooltip");
        dom.setAttribute("data-selectable", "");
        const heading = doc.createElement("div");
        const label = doc.createElement("strong");
        label.textContent = name;
        const type = doc.createElement("span");
        type.textContent = variable.type;
        heading.append(label, type);
        const value = doc.createElement("div");
        value.className = "debug-hover__value";
        value.textContent = variable.value || '""';
        const kind = valueKind(variable.type, variable.value);
        if (kind) value.dataset.kind = kind;
        dom.append(heading, value);
        return { dom };
      },
    };
  }, { hoverTime: 300, hideOnChange: true });
}
