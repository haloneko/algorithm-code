import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import type { CodeLanguage } from "../../codeLanguages";
import { cppCompletionCatalog, pythonCompletionCatalog } from "../completion/catalog";
import { pythonImportBindings } from "./python/symbols";

interface Scope {
  parent?: Scope;
  kind: string;
  names: Map<string, Binding>;
  directives: Map<string, string>;
  outerRange?: { from: number; to: number };
}

interface Binding {
  scope: Scope;
  start: number;
  blocked: boolean;
  parameters?: Scope;
}

interface Reference {
  from: number;
  to: number;
  name: string;
  scope: Scope;
  declaration: boolean;
  keywordCall?: string;
}

interface Index {
  byStart: Map<number, Binding>;
  groups: Map<Binding, Reference[]>;
  references: Reference[];
}

const cppScopes = new Set(["FunctionDefinition", "LambdaExpression", "CompoundStatement", "ForStatement",
  "ForRangeLoop", "IfStatement", "WhileStatement", "SwitchStatement", "CatchClause", "FieldDeclarationList"]);
const pythonScopes = new Set(["FunctionDefinition", "ClassDefinition", "LambdaExpression"]);
const cppKeywords = new Set([...cppCompletionCatalog.keywords, "and_eq", "bitand", "bitor", "compl", "not_eq",
  "or_eq", "xor_eq", "char8_t", "char16_t", "char32_t", "wchar_t", "const_cast", "static_assert", "dynamic_cast",
  "reinterpret_cast", "thread_local", "co_await", "co_return", "co_yield", "constinit", "consteval", "concept", "requires"]);
const pythonKeywords = new Set([...pythonCompletionCatalog.keywords, "__debug__"]);

function lookup(scope: Scope | undefined, name: string, pos: number): Binding | undefined {
  for (let current = scope; current; current = current.parent) {
    const binding = current.names.get(name);
    if (binding && binding.start <= pos) return binding;
  }
}

function declare(scope: Scope, name: string, start: number, blocked = false) {
  const existing = scope.names.get(name);
  if (existing) {
    existing.blocked ||= blocked;
    return existing;
  }
  const binding: Binding = { scope, start, blocked };
  scope.names.set(name, binding);
  return binding;
}

function pythonTarget(node: SyntaxNode) {
  let target = node;
  while (target.parent && ["TupleExpression", "ArrayExpression", "ParenthesizedExpression", "StarredExpression"].includes(target.parent.name)) {
    target = target.parent;
  }
  const parent = target.parent;
  if (!parent) return false;
  if (parent.name === "AssignStatement") {
    for (let next = target.nextSibling; next; next = next.nextSibling) if (next.name === "AssignOp") return true;
  }
  if (parent.name === "ForStatement" || parent.name === "ArgList" || parent.name.includes("Comprehension")) {
    let before = target.prevSibling;
    while (before?.name === ",") before = before.prevSibling?.prevSibling ?? null;
    return before?.name === "for";
  }
  return parent.name === "ParamList" && target.prevSibling?.name !== "AssignOp" ||
    target.prevSibling?.name === "as" || target.nextSibling?.name === "UpdateOp" ||
    parent.name === "NamedExpression" && target.nextSibling?.name === "AssignOp";
}

function cppTarget(node: SyntaxNode) {
  let target = node;
  while (target.parent && ["InitDeclarator", "ArrayDeclarator", "PointerDeclarator", "ReferenceDeclarator",
    "ParenthesizedDeclarator", "StructuredBindingDeclarator"].includes(target.parent.name)) {
    const parent = target.parent;
    if (parent.name !== "StructuredBindingDeclarator" && parent.firstChild?.from !== target.from) return false;
    target = parent;
  }
  const parent = target.parent;
  if (parent?.name === "ForRangeLoop") return parent.getChild(")")?.prevSibling?.from !== target.from;
  return parent && ["Declaration", "ParameterDeclaration", "OptionalParameterDeclaration"].includes(parent.name);
}

function buildIndex(state: EditorState, tree: Tree, language: CodeLanguage): Index {
  const python = language === "python";
  const root: Scope = { kind: "root", names: new Map(), directives: new Map() };
  const stack = [root];
  const references: Reference[] = [];
  const text = (n: SyntaxNode) => state.sliceDoc(n.from, n.to);
  function opensScope(n: SyntaxNode) {
    if (python) return pythonScopes.has(n.name) || n.name.includes("Comprehension") ||
      n.name === "ArgList" && !!n.getChild("for");
    if (n.name === "ParameterList") {
      let owner = n.parent?.parent;
      while (owner?.name === "ReferenceDeclarator" || owner?.name === "PointerDeclarator") owner = owner.parent;
      return owner?.name === "Declaration" || owner?.name === "FieldDeclaration";
    }
    return cppScopes.has(n.name);
  }

  tree.iterate({
    enter(ref) {
      const node = ref.node;
      let scope = stack[stack.length - 1];
      if (opensScope(node)) {
        const inner: Scope = { parent: scope, kind: node.name, names: new Map(), directives: new Map() };
        if (python && pythonScopes.has(node.name)) {
          const id = node.name !== "LambdaExpression" && node.getChild("VariableName");
          if (id) {
            const binding = declare(scope, text(id), 0, true);
            if (node.name === "FunctionDefinition") binding.parameters = inner;
          }
          const body = node.getChild("Body") ?? node.getChild(":");
          if (body) inner.outerRange = { from: node.from, to: body.from };
          if (scope.kind === "ClassDefinition" && node.name !== "ClassDefinition") inner.parent = scope.parent;
        } else if (python) {
          const iterable = node.getChild("in")?.nextSibling;
          if (iterable) inner.outerRange = iterable;
        }
        if (node.name === "ForRangeLoop") {
          // The range expression is evaluated before the new loop binding exists.
          inner.outerRange = node.getChild(")")?.prevSibling ?? undefined;
        }
        stack.push(inner);
        return;
      }
      if (python && node.name === "ImportStatement") {
        const imported = pythonImportBindings(state, node);
        for (const [, alias] of imported?.names ?? []) declare(scope, alias.split(".")[0], 0, true);
        return false;
      }
      if (!python && node.name === "PreprocDirective") return false;
      if (!python && node.name === "FieldIdentifier" && scope.kind === "FieldDeclarationList") {
        declare(scope, text(node), 0, true);
      }
      if (node.name !== (python ? "VariableName" : "Identifier")) return;
      const parent = node.parent;
      if (!parent) return;
      const name = text(node);
      let declaration = false;
      let keywordCall: string | undefined;
      if (python) {
        if (parent.name === "FunctionDefinition" || parent.name === "ClassDefinition") return;
        if (parent.name === "ScopeStatement") scope.directives.set(name, parent.firstChild!.name);
        if (parent.name === "ArgList" && node.nextSibling?.name === "AssignOp") {
          const callee = parent.parent?.firstChild;
          if (callee?.name !== "VariableName") return;
          keywordCall = text(callee);
        }
        declaration = pythonTarget(node);
        if (scope.outerRange && scope.outerRange.from <= node.from && node.to <= scope.outerRange.to &&
            !(parent.name === "ParamList" && declaration)) scope = stack[stack.length - 2];
        if (declaration && !scope.directives.has(name)) declare(scope, name, 0, scope.kind === "ClassDefinition");
      } else {
        if (parent.name === "FunctionDeclarator") {
          declare(scope.kind === "FunctionDefinition" ? scope.parent! : scope, name, node.from, true);
          return;
        }
        if (parent.name === "ScopedIdentifier") {
          if (parent.firstChild?.name !== "::") return;
          scope = root;
        }
        if (parent.name === "NamespaceDefinition" || parent.name === "UsingDeclaration") return;
        declaration = !!cppTarget(node);
        if (declaration) {
          declare(scope, name, node.from);
        } else if (scope.outerRange && node.from >= scope.outerRange.from && node.to <= scope.outerRange.to) {
          scope = scope.parent!;
        }
      }
      references.push({ from: node.from, to: node.to, name, scope, declaration, keywordCall });
    },
    leave(ref) {
      if (opensScope(ref.node)) stack.pop();
    },
  });

  const byStart = new Map<number, Binding>();
  const groups = new Map<Binding, Reference[]>();
  for (const ref of references) {
    const directive = ref.scope.directives.get(ref.name);
    if (directive === "global") ref.scope = root;
    if (directive === "nonlocal") ref.scope = ref.scope.parent ?? root;
    if (ref.keywordCall) {
      const fn = lookup(ref.scope, ref.keywordCall, ref.from);
      if (!fn?.parameters?.names.has(ref.name)) continue;
      ref.scope = fn.parameters;
    }
    const binding = lookup(ref.scope, ref.name, ref.from);
    if (!binding || binding.blocked) continue;
    byStart.set(ref.from, binding);
    if (!groups.has(binding)) groups.set(binding, []);
    groups.get(binding)!.push(ref);
  }
  return { byStart, groups, references };
}

const cache = new WeakMap<Tree, Index>();

export function variableAt(state: EditorState, language: CodeLanguage) {
  if (state.selection.ranges.length !== 1) return;
  const { from, to } = state.selection.main;
  const tree = ensureSyntaxTree(state, state.doc.length, 12);
  if (!tree) return;
  const identifier = language === "python" ? "VariableName" : "Identifier";
  let node = tree.resolveInner(from, 1);
  if (node.name !== identifier) node = tree.resolveInner(from, -1);
  if (node.name !== identifier || to > node.to || (from !== to && (node.from !== from || node.to !== to))) return;
  let index = cache.get(tree);
  if (!index) {
    index = buildIndex(state, tree, language);
    cache.set(tree, index);
  }
  const binding = index.byStart.get(node.from);
  if (!binding) return;
  const ranges = index.groups.get(binding)!;
  const name = ranges[0].name;
  return {
    name, ranges,
    validate(next: string) {
      if (next === name) return;
      const keywords = language === "python" ? pythonKeywords : cppKeywords;
      if (!/^[\p{ID_Start}_]\p{ID_Continue}*$/u.test(next) || keywords.has(next)) return "editorRenameInvalid";
      if (binding.scope.names.has(next) || ranges.some(ref => lookup(ref.scope, next, ref.from))) return "editorRenameConflict";
      // A rename must not capture an existing use of an outer or unresolved name.
      for (const ref of index.references) {
        if (ref.name !== next || ref.from < binding.start) continue;
        for (let scope: Scope | undefined = ref.scope; scope; scope = scope.parent) {
          if (scope === binding.scope) return "editorRenameConflict";
          if (scope.names.has(next)) break;
        }
      }
    },
  };
}
