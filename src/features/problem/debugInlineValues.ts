import { syntaxTree } from "@codemirror/language";
import { StateEffect, type EditorState } from "@codemirror/state";
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import type { DebugInlineRow, DebugVariable } from "./localDebug";
import { valueKind } from "./variableValue";

const scopes = new Set(["FunctionDefinition", "ClassDefinition", "LambdaExpression", "Lambda"]);

function isAssignmentTarget(node: SyntaxNode): boolean {
  const python = node.name === "VariableName";
  for (let parent = node.parent; parent; node = parent, parent = node.parent) {
    switch (parent.name) {
      case "ParenthesizedExpression":
      case "StructuredBindingDeclarator":
      case "PointerDeclarator":
      case "ReferenceDeclarator":
        continue;
      case "ArrayDeclarator":
        if (parent.firstChild?.from !== node.from) return false;
        continue;
      case "ArrayExpression":
      case "TupleExpression":
        if (!python) return false;
        continue;
      case "AssignStatement":
        // Python unpacking and chained assignments can have several targets.
        return node.to <= (parent.getChildren("AssignOp").at(-1)?.from ?? -1);
      case "ForStatement":
        return python && node.to <= (parent.getChild("in")?.from ?? -1);
      case "ForRangeLoop":
        // The C++ grammar omits the colon between the binding and the range.
        return node.nextSibling?.nextSibling?.name === ")";
      case "UpdateExpression":
        return true;
      case "NamedExpression":
      case "UpdateStatement":
      case "InitDeclarator":
      case "AssignmentExpression":
        return parent.firstChild?.from === node.from;
      default:
        return false;
    }
  }
  return false;
}

// The same syntax tree survives across steps. Index each function once.
type Targets = Map<number, string[]>;
const targets = new WeakMap<Tree, Map<string, Targets>>();

export function assignmentTargets(state: EditorState, line: number): Targets {
  if (line < 1 || line > state.doc.lines) return new Map();
  const tree = syntaxTree(state);
  const current = state.doc.line(line);
  const start = current.from + current.text.search(/\S|$/);
  let scope = tree.resolveInner(start, 1);
  while (scope.parent && !scopes.has(scope.name)) scope = scope.parent;

  const key = scope.from + ":" + scope.to + ":" + scope.name;
  const index = targets.get(tree) ?? new Map<string, Targets>();
  const cached = index.get(key);
  if (cached) return cached;
  const lines: Targets = new Map();
  tree.iterate({
    from: scope.from, to: scope.to,
    enter(node) {
      if (scopes.has(node.name) && (node.from !== scope.from || node.to !== scope.to)) {
        // Descend through enclosing functions, skip siblings and nested definitions.
        return node.from <= scope.from && node.to >= scope.to;
      }
      if (node.name !== "VariableName" && node.name !== "Identifier") return;
      if (!isAssignmentTarget(node.node)) return;
      const name = state.sliceDoc(node.from, node.to);
      const line = state.doc.lineAt(node.from).number;
      const names = lines.get(line) ?? [];
      if (!names.includes(name)) names.push(name);
      lines.set(line, names);
    },
  });
  index.set(key, lines);
  targets.set(tree, index);
  return lines;
}

export function inlineValues(state: EditorState, line: number, variables: readonly DebugVariable[],
  history: readonly DebugInlineRow[] = []) {
  const rows = new Map<number, DebugVariable[]>();
  if (line < 1 || line > state.doc.lines) return rows;
  const byName = new Map(variables.filter(v => !v.group && v.nextReference == null).map(v => [v.name, v]));
  // History is chronological. Only the latest write can own a change highlight.
  for (let i = history.length - 1; i >= 0; i--) {
    const row = history[i];
    if (row.line < 1 || row.line > state.doc.lines || !row.variables.length) continue;
    rows.set(state.doc.line(row.line).to, row.variables.map(value => {
      const current = byName.get(value.name);
      byName.delete(value.name);
      return current?.previous && current.value === value.value && current.type === value.type
        ? { ...value, previous: current.previous } : value;
    }));
  }
  return rows;
}

function preview(value: string) {
  const text = Array.from(value.slice(0, 80).replace(/\r\n?|\n/g, "↵").replace(/\t/g, " ") || '""');
  return text.length > 36 ? text.slice(0, 35).join("") + "…" : text.join("");
}

class InlineValues extends WidgetType {
  constructor(readonly values: DebugVariable[]) { super(); }

  matches(values: DebugVariable[]) {
    return this.values.length === values.length && this.values.every((v, i) => {
      const old = values[i];
      return i >= 3 || (v.name === old.name && v.value === old.value && v.type === old.type &&
        !!v.previous === !!old.previous);
    });
  }

  toDOM(view: EditorView) {
    const dom = view.dom.ownerDocument.createElement("span");
    dom.className = "debug-inline";
    this.updateDOM(dom);
    return dom;
  }

  updateDOM(dom: HTMLElement) {
    const doc = dom.ownerDocument;
    const count = Math.min(3, this.values.length);
    for (let i = 0; i < count; i++) {
      const variable = this.values[i];
      let item = dom.children[i];
      if (!item) {
        item = doc.createElement("span");
        item.append(doc.createTextNode(""), doc.createElement("span"));
        dom.append(item);
      }
      const label = preview(variable.name) + " = ";
      if (item.firstChild!.nodeValue !== label) item.firstChild!.nodeValue = label;
      item.classList.toggle("debug-inline__changed", !!variable.previous);
      const value = item.lastElementChild as HTMLElement;
      const kind = valueKind(variable.type, variable.value);
      if (value.dataset.kind !== kind) {
        if (kind) value.dataset.kind = kind;
        else delete value.dataset.kind;
      }
      const text = preview(variable.value);
      if (value.textContent !== text) value.textContent = text;
    }
    if (this.values.length > count) {
      const more = dom.children[count] ?? dom.appendChild(doc.createElement("span"));
      const text = "+" + (this.values.length - count);
      if (more.textContent !== text) more.textContent = text;
    }
    while (dom.childElementCount > Math.min(4, this.values.length)) dom.lastElementChild!.remove();
    return true;
  }
}

type Snapshot = {
  line: number;
  variables: readonly DebugVariable[];
  history?: readonly DebugInlineRow[];
};
export const setInlineValues = StateEffect.define<Snapshot | undefined>();

function patchRows(current: DecorationSet, rows: Map<number, DebugVariable[]>) {
  const remove = new Set<number>();
  for (const cursor = current.iter(); cursor.value; cursor.next()) {
    const values = rows.get(cursor.from);
    const widget = cursor.value.spec.widget as InlineValues;
    if (values && widget.matches(values)) rows.delete(cursor.from);
    else remove.add(cursor.from);
  }
  if (!remove.size && !rows.size) return current;
  return current.update({
    sort: true,
    filter: pos => !remove.has(pos),
    add: Array.from(rows, ([pos, values]) =>
      Decoration.widget({ widget: new InlineValues(values), side: 1 }).range(pos)),
  });
}

export const debugInlineValues = ViewPlugin.define(() => {
  let snapshot: Snapshot | undefined;
  return {
    decorations: Decoration.none,
    update(update: ViewUpdate) {
      const previous = snapshot;
      for (const effect of update.transactions.flatMap(tr => tr.effects)) {
        if (effect.is(setInlineValues)) snapshot = effect.value;
      }
      if (previous === snapshot && syntaxTree(update.startState) === syntaxTree(update.state)) return;
      this.decorations = snapshot ? patchRows(this.decorations,
        inlineValues(update.state, snapshot.line, snapshot.variables, snapshot.history)) : Decoration.none;
    },
  };
}, { decorations: plugin => plugin.decorations });
