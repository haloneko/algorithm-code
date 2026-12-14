import type { CompletionContext } from "@codemirror/autocomplete";
import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { pythonCompletionCatalog } from "../../completion/catalog";
import {
  annotation, definition, functionSymbol, hasDecorator, literalType, parameters, pythonImportBindings,
  pythonStatements, textOf, type PythonSymbol,
} from "./symbols";
import { indexedValue, literalValue, updateContainer } from "./containers";

type Bindings = Map<string, PythonSymbol>;

function instance(typeName: string): PythonSymbol {
  return { kind: "variable", typeName, detail: typeName };
}

function enclosingClass(fn: SyntaxNode) {
  const statement = fn.parent?.name === "DecoratedStatement" ? fn.parent : fn;
  const owner = statement.parent?.parent;
  return owner?.name === "ClassDefinition" ? owner : null;
}

class PythonAnalysis {
  readonly bindings: Bindings = new Map();
  private readonly classes = new Map<string, SyntaxNode>();
  private readonly members = new Map<string, Bindings>();
  private readonly state: EditorState;

  constructor(state: EditorState, node: SyntaxNode, pos: number) {
    this.state = state;
    const scopes: SyntaxNode[] = [];
    for (let scope: SyntaxNode | null = node; scope; scope = scope.parent) {
      if (scope.name === "Body" || scope.type.isTop || scope.name === "LambdaExpression") scopes.push(scope);
    }
    // Inner bindings replace outer ones, including when their new type is unknown.
    for (const scope of scopes.reverse()) {
      const owner = scope.parent;
      if (scope.name === "LambdaExpression") {
        this.bindParameters(scope, this.bindings);
        continue;
      }
      if (owner?.name === "FunctionDefinition") this.bindParameters(owner, this.bindings);
      if (owner?.name === "ForStatement") {
        const iterable = owner.getChild("in")?.nextSibling;
        const sequence = iterable && !owner.getChild(",") ? this.resolve(iterable) : undefined;
        const element = sequence?.typeName === "dict" ? undefined : sequence?.elementType;
        for (let target = owner.firstChild; target && target.name !== "in"; target = target.nextSibling) {
          if (target.name === "VariableName") {
            this.bindings.set(textOf(state, target), { ...element, kind: "variable" });
          }
        }
      }
      if (owner?.name === "ClassDefinition" && scope !== scopes.at(-1)) continue;
      for (const statement of pythonStatements(scope)) {
        const item = definition(statement);
        if (item.name === "ClassDefinition" || item.name === "FunctionDefinition") {
          const id = item.getChild("VariableName");
          if (!id) continue;
          const name = textOf(state, id);
          if (item.name === "ClassDefinition") {
            this.classes.set(name, item);
            this.bindings.set(name, { kind: "class", typeName: name });
          } else {
            this.bindings.set(name, this.callable(item, false));
          }
        } else if (item.to < pos) {
          this.bindStatement(item);
        }
      }
    }
  }

  private bindParameters(fn: SyntaxNode, bindings: Bindings) {
    const owner = enclosingClass(fn)?.getChild("VariableName");
    const receiver = owner && !hasDecorator(this.state, fn, "staticmethod") ? textOf(this.state, owner) : undefined;
    let first = true;
    for (const param of parameters(fn)) {
      const name = textOf(this.state, param);
      if (first && receiver) {
        bindings.set(name, hasDecorator(this.state, fn, "classmethod")
          ? { kind: "class", typeName: receiver } : instance(receiver));
      } else {
        bindings.set(name, { kind: "variable", ...annotation(this.state, param.nextSibling) });
      }
      first = false;
    }
  }

  private callable(fn: SyntaxNode, method: boolean, locals?: Bindings): PythonSymbol {
    const symbol = functionSymbol(this.state, fn, method);
    if (symbol.returns || symbol.typeName || fn.getChild("async")) return symbol;

    // Without an annotation, infer only a direct return, never merge uncertain branches.
    const statement = fn.getChild("Body")?.firstChild?.nextSibling;
    if (statement?.name !== "ReturnStatement" || statement.getChild(",")) return symbol;
    const expression = statement.getChild("Expression");
    if (!expression) return symbol;
    if (!locals) {
      locals = new Map();
      this.bindParameters(fn, locals);
    }
    const value = this.resolve(expression, locals);
    if (!value?.typeName || value.kind === "class") return symbol;
    const { typeName, elementType, detail, items, values } = value;
    const returns = { typeName, elementType, detail, items, values };
    return symbol.kind === "property" ? { ...symbol, ...returns } : { ...symbol, returns };
  }

  private bindStatement(item: SyntaxNode) {
    updateContainer(this.state, item, node => this.resolve(node));
    const target = item.firstChild;
    if (item.name === "AssignStatement" && target?.name === "VariableName") {
      this.bindings.set(textOf(this.state, target), this.assignedValue(target));
    } else if ((item.name === "UpdateStatement" || item.name === "DeleteStatement") && target?.name === "VariableName") {
      this.bindings.set(textOf(this.state, target), { kind: "variable" });
    } else if (item.name === "ImportStatement") {
      const imported = pythonImportBindings(this.state, item);
      if (!imported) return;
      for (const [name, alias] of imported.names) {
        const local = alias === name ? name.split(".")[0] : alias;
        const importPath = imported.module === undefined ? (alias === name ? local : name) : imported.module + "." + name;
        this.bindings.set(local, { kind: imported.module === undefined ? "namespace" : "variable", importPath });
      }
    }
  }

  private assignedValue(target: SyntaxNode, locals?: Bindings): PythonSymbol {
    const next = target.nextSibling;
    const hint = annotation(this.state, next);
    if (hint) {
      const rhs = next?.nextSibling?.nextSibling;
      if (hint.typeName && !hint.elementType && !hint.items && rhs && literalType(this.state, rhs) === hint.typeName) {
        const value = this.resolve(rhs, locals);
        if (value) return value;
      }
      return { kind: "variable", ...hint };
    }
    const value = next?.name === "AssignOp" ? next.nextSibling : null;
    if (value && !value.nextSibling) {
      const symbol = this.resolve(value, locals);
      if (symbol) return symbol;
    }
    return { kind: "variable" };
  }

  resolve(node: SyntaxNode, locals?: Bindings): PythonSymbol | undefined {
    if (node.name === "VariableName") {
      const name = textOf(this.state, node);
      return locals?.get(name) ?? this.bindings.get(name);
    }
    const first = node.firstChild;
    if (node.name === "CallExpression" && first) {
      const callee = this.resolve(first, locals);
      if (callee?.kind === "class" && callee.typeName) return instance(callee.typeName);
      if (callee?.returns) return { kind: "variable", ...callee.returns };
      if (!callee && first.name === "VariableName") {
        const name = textOf(this.state, first);
        if (Object.hasOwn(pythonCompletionCatalog.methods, name)) return instance(name);
      }
    }
    if (node.name === "MemberExpression" && first) {
      const receiver = this.resolve(first, locals);
      if (!receiver) return;
      if (node.lastChild?.name === "]") {
        const item = indexedValue(this.state, node, receiver);
        if (item && "kind" in item && item.kind === "variable") return item as PythonSymbol;
        return item && { ...item, kind: "variable" };
      }
      if (node.lastChild?.name !== "PropertyName") return;
      const property = textOf(this.state, node.lastChild);
      if (receiver.importPath) return { kind: "variable", importPath: receiver.importPath + "." + property };
      return this.membersOf(receiver)?.get(property);
    }
    const type = literalValue(this.state, node, item => this.resolve(item, locals));
    return type && { kind: "variable", ...type };
  }

  membersOf(receiver: PythonSymbol): Bindings | undefined {
    const name = receiver.typeName;
    if (!name) return;
    const cls = this.classes.get(name);
    if (!cls) return;
    const cached = this.members.get(name);
    if (cached) return cached;
    // Install the map before walking bases or self references, which may form cycles.
    const result: Bindings = new Map();
    this.members.set(name, result);
    for (const base of cls.getChild("ArgList")?.getChildren("VariableName") ?? []) {
      for (const [label, binding] of this.membersOf(instance(textOf(this.state, base))) ?? []) {
        if (!result.has(label)) result.set(label, binding);
      }
    }
    const body = cls.getChild("Body");
    if (!body) return result;
    for (const statement of pythonStatements(body)) {
      const item = definition(statement);
      if (item.name === "AssignStatement" && item.firstChild?.name === "VariableName") {
        const target = item.firstChild;
        result.set(textOf(this.state, target), { ...this.assignedValue(target), kind: "property" });
      }
      if (item.name !== "FunctionDefinition") continue;
      const id = item.getChild("VariableName");
      if (!id) continue;
      const locals: Bindings = new Map();
      this.bindParameters(item, locals);
      result.set(textOf(this.state, id), this.callable(item, true, locals));
      if (hasDecorator(this.state, item, "staticmethod")) continue;
      const receiverName = locals.keys().next().value;
      const instanceOnly = !hasDecorator(this.state, item, "classmethod");
      item.getChild("Body")?.cursor().iterate((node) => {
        if (node.name === "FunctionDefinition" || node.name === "ClassDefinition") return false;
        if (node.name !== "AssignStatement") return;
        const target = node.node.firstChild;
        const root = target?.firstChild;
        const field = target?.getChild("PropertyName");
        if (target?.name === "MemberExpression" && root?.name === "VariableName" && field &&
            textOf(this.state, root) === receiverName) {
          result.set(textOf(this.state, field), { ...this.assignedValue(target, locals), kind: "property", instanceOnly });
        }
        return false;
      });
    }
    return result;
  }
}

// Completion sources run separately for the same immutable editor state.
const cache = new WeakMap<EditorState, { pos: number; analysis: PythonAnalysis }>();

export function pythonAnalysis({ state, pos }: Pick<CompletionContext, "state" | "pos">) {
  const cached = cache.get(state);
  if (cached?.pos === pos) return cached.analysis;
  const tree = ensureSyntaxTree(state, pos, 8);
  if (!tree) return;
  const analysis = new PythonAnalysis(state, tree.resolveInner(pos, -1), pos);
  cache.set(state, { pos, analysis });
  return analysis;
}
