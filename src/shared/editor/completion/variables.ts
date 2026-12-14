import { CompletionContext, type Completion, type CompletionSource } from "@codemirror/autocomplete";
import { localCompletionSource } from "@codemirror/lang-python";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { NodeType, Tree } from "@lezer/common";
import { cppLanguage } from "../syntaxHighlighting";
import { cppFunctions } from "../analysis/cpp/functions";
import { cppFacts } from "../analysis/cpp/constants";
import { pythonAnalysis } from "../analysis/python";
import { pythonCallAt } from "../analysis/python/calls";
import { completionWeights, cppCompletionCatalog, pythonCompletionCatalog, variableNames } from "./catalog";
import { cppStdVisible, pythonModuleMembers } from "./imports";

type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

const priority = completionWeights.variables;
const cppMethods = new Map<string, { read: readonly string[]; all: readonly string[] }>(Object.entries(cppCompletionCatalog.methods));
const pythonMethods = new Map<string, readonly string[]>(Object.entries(pythonCompletionCatalog.methods));
const validIdentifier = /^\p{ID_Continue}*$/u;
const cppDeclarators = new Set([
  "Identifier", "InitDeclarator", "PointerDeclarator", "ReferenceDeclarator", "ArrayDeclarator",
  "ParenthesizedDeclarator", "StructuredBindingDeclarator", "FunctionDeclarator",
]);
const cppDeclarationNodes = new Set(["Declaration", "ParameterDeclaration"]);
const cppNonCode = new Set(["LineComment", "BlockComment", "String", "RawString", "CharLiteral", "SystemLibString", "PreprocDirective"]);
const cppExcluded = new Set([
  ...cppNonCode,
  "FieldExpression", "ScopedIdentifier", "ScopedTypeIdentifier", "ScopedNamespaceIdentifier",
]);
const cppScopeNodes = new Set([
  "Program", "CompoundStatement", "Declaration", "ParameterList", "FunctionDefinition", "InitDeclarator", "LambdaExpression", "CatchClause",
  "ForStatement", "ForRangeLoop", "IfStatement", "SwitchStatement", "WhileStatement",
]);
const pythonExcluded = new Set(["Comment", "String", "FormatString", "ImportStatement", "PropertyName"]);
const pythonNonIterableTypes = new Set(["int", "float", "bool", "complex", "None"]);
const pythonLoopNames = pythonCompletionCatalog.loopNames.map((label, index) => ({
  label, type: "variable", boost: priority.rankedBonus - index,
}));
const pythonIterableFunctions = pythonCompletionCatalog.iterableFunctions.map((label, index) => ({
  label, type: "function", boost: priority.rankedBonus - index,
}));
const pythonInKeyword = { label: "in", type: "keyword", apply: "in " };

function bindingBoost(scopeDistance: number, order: number) {
  return Math.max(priority.outerBinding,
    priority.nearestBinding - priority.scopePenalty * scopeDistance - Math.min(order, priority.maxOrderPenalty));
}

function addPresetNames(options: Map<string, Completion>, naming: boolean) {
  const base = naming ? priority.declarationName : priority.referenceName;
  for (const [index, label] of variableNames.common.entries()) {
    if (!options.has(label)) options.set(label, { label, type: "variable", boost: base + Math.max(1, priority.rankedBonus - index) });
  }
  for (const label of variableNames.other) {
    if (!options.has(label)) options.set(label, { label, type: "variable", boost: base });
  }
}

function identifierRange(context: CompletionContext) {
  const word = context.matchBefore(/[\p{ID_Start}_]\p{ID_Continue}*/u);
  const line = context.state.doc.lineAt(context.pos);
  const from = word?.from ?? context.pos;
  const tail = /^\p{ID_Continue}*/u.exec(context.state.sliceDoc(context.pos, line.to))?.[0] ?? "";
  return { word, from, to: context.pos + tail.length, before: context.state.sliceDoc(line.from, from) };
}

function memberReceiver(state: EditorState, node: SyntaxNode, from: number) {
  for (let current: SyntaxNode | null = node; current; current = current.parent) {
    if (current.name !== "FieldExpression") continue;
    const receiver = current.firstChild;
    return receiver && receiver.to < from && /^\s*\.\s*$/.test(state.sliceDoc(receiver.to, from))
      ? receiver : null;
  }
  return null;
}

function cppMemberType(state: EditorState, node: SyntaxNode, from: number, before: string) {
  if (!inContext(node, cppNonCode)) return;
  const receiver = memberReceiver(state, node, from);
  const type = receiver && cppReceiverType(state, node, receiver);
  if (type) return type;

  // A missing semicolon above can turn d[0][1] into an array declarator.
  // Recover the expression locally, retaining document offsets and lexical scope.
  if (before.length > 2048 || !/\]\s*\.\s*$/.test(before)) return;
  const line = cppLanguage.parser.parse(before);
  const tree = new Tree(NodeType.none, [line], [from - before.length], from);
  const local = memberReceiver(state, tree.resolveInner(from, -1), from);
  if (local) return cppReceiverType(state, node, local);
}

function methodCompletions(from: number, to: number, detail: string, methods: readonly string[]) {
  return {
    from, to, validFor: validIdentifier,
    options: methods.map((label, index) => ({ label, detail, type: "method", boost: Math.max(1, priority.rankedBonus - index) })),
  };
}

function inContext(node: SyntaxNode, excluded: ReadonlySet<string>, expressionBoundary?: string) {
  for (let current: SyntaxNode | null = node; current; current = current.parent) {
    if (excluded.has(current.name)) return false;
    if (current.name === expressionBoundary) return true;
  }
  return true;
}

function* children(node: SyntaxNode) {
  for (let child = node.firstChild; child; child = child.nextSibling) yield child;
}

function* cppDeclaratorNames(node: SyntaxNode): Generator<SyntaxNode> {
  if (node.name === "Identifier") {
    yield node;
  } else if (node.name === "StructuredBindingDeclarator") {
    yield* node.getChildren("Identifier");
  } else if (node.name !== "FunctionDeclarator") {
    const inner = [...children(node)].find((child) => cppDeclarators.has(child.name));
    if (inner) yield* cppDeclaratorNames(inner);
  }
}

function* cppDeclarationNames(node: SyntaxNode): Generator<SyntaxNode> {
  for (const child of children(node)) {
    if (cppDeclarators.has(child.name)) yield* cppDeclaratorNames(child);
  }
}

function* cppScopeBindings(scope: SyntaxNode, from: number): Generator<SyntaxNode> {
  switch (scope.name) {
    case "Program":
    case "CompoundStatement":
    case "ParameterList":
      for (let statement = scope.childBefore(from); statement; statement = statement.prevSibling) {
        if (statement.to <= from && cppDeclarationNodes.has(statement.name)) {
          yield* [...cppDeclarationNames(statement)].reverse();
        }
      }
      return;
    case "Declaration":
      yield* [...cppDeclarationNames(scope)].reverse();
      return;
    case "FunctionDefinition":
    case "InitDeclarator":
    case "LambdaExpression":
    case "CatchClause": {
      const declarator = scope.getChild("FunctionDeclarator") ?? scope.getChild("AbstractFunctionDeclarator");
      const parameters = declarator?.getChild("ParameterList") ?? scope.getChild("ParameterList");
      if (parameters && parameters.to <= from) {
        for (const parameter of parameters.getChildren("ParameterDeclaration").reverse()) yield* cppDeclarationNames(parameter);
      }
      return;
    }
    case "ForRangeLoop": {
      const end = scope.getChild(")");
      const variable = [...children(scope)].find((child) => cppDeclarators.has(child.name));
      if (variable && end && end.to <= from) yield* cppDeclaratorNames(variable);
      return;
    }
    default: {
      const declaration = scope.getChild("Declaration") ?? scope.getChild("ConditionClause")?.getChild("Declaration");
      if (declaration) yield* cppDeclarationNames(declaration);
    }
  }
}

function cppNamingPosition(node: SyntaxNode, from: number, pos: number) {
  for (let current: SyntaxNode | null = node; current; current = current.parent) {
    if (cppDeclarationNodes.has(current.name) || current.name === "FunctionDefinition") {
      if ([...cppDeclarationNames(current)].some((name) => name.from <= from && name.to >= pos)) return true;
      return from === pos && current.lastChild?.type.isError === true && current.lastChild.from === pos;
    }
    if (current.name === "CompoundStatement" || current.name === "ExpressionStatement") return false;
  }
  return false;
}

function* cppVisibleBindings(state: EditorState, node: SyntaxNode, from: number) {
  const seen = new Set<string>();
  let scopeDistance = 0;
  for (let scope: SyntaxNode | null = node; scope; scope = scope.parent) {
    if (!cppScopeNodes.has(scope.name)) continue;
    let order = 0;
    for (const binding of cppScopeBindings(scope, from)) {
      if (binding.from >= from) continue;
      const label = state.sliceDoc(binding.from, binding.to);
      if (seen.has(label)) continue;
      seen.add(label);
      yield { binding, label, boost: bindingBoost(scopeDistance, order++) };
    }
    scopeDistance++;
  }
}

function declaredType(node: SyntaxNode) {
  return [...children(node)].find(child => child.name.endsWith("Type") || child.name.endsWith("TypeIdentifier"));
}

function tupleGetter(state: EditorState, node: SyntaxNode) {
  const fn = node.firstChild;
  return node.name === "TemplateFunction" && fn && /^(std::)?get$/.test(state.sliceDoc(fn.from, fn.to));
}

function* cppFields(state: EditorState, node: SyntaxNode, owner: string) {
  const text = (part: SyntaxNode) => state.sliceDoc(part.from, part.to);
  for (let scope: SyntaxNode | null = node; scope; scope = scope.parent) {
    if (scope.name !== "Program" && scope.name !== "CompoundStatement" && scope.name !== "FieldDeclarationList") continue;
    for (let part = scope.childBefore(node.from); part; part = part.prevSibling) {
      if (part.name !== "StructSpecifier" && part.name !== "ClassSpecifier") continue;
      const id = part.getChild("TypeIdentifier");
      const body = part.getChild("FieldDeclarationList");
      if (!id || text(id) !== owner || !body) continue;
      const inside = body.from <= node.from && node.to <= body.to;
      let visible = part.name === "StructSpecifier";
      for (const field of children(body)) {
        if (field.name === "AccessSpecifier") visible = text(field).startsWith("public");
        if (field.name !== "FieldDeclaration" || (!visible && !inside)) continue;
        for (const declarator of children(field)) {
          let name = declarator;
          while (name.name === "ArrayDeclarator" && name.firstChild) name = name.firstChild;
          if (name.name === "FieldIdentifier") yield { binding: name, label: text(name) };
        }
      }
      return;
    }
  }
}

function cppBindingType(state: EditorState, binding: SyntaxNode, indices = 0, depth = 0, tupleIndex?: number, ownerReadonly = false): CppReceiver | undefined {
  let declaration = binding.parent;
  let dimensions = 0;
  let init: SyntaxNode | null = null;
  let reference = false;
  while (declaration && cppDeclarators.has(declaration.name)) {
    if (declaration.name === "ArrayDeclarator") dimensions++;
    else if (declaration.name === "ReferenceDeclarator") reference = true;
    else if (declaration.name === "InitDeclarator") init = declaration.lastChild;
    else if (declaration.name !== "ParenthesizedDeclarator") return;
    declaration = declaration.parent;
  }
  if (!declaration || (!cppDeclarationNodes.has(declaration.name) && declaration.name !== "ForRangeLoop" && declaration.name !== "FieldDeclaration")) return;
  let readonly = ownerReadonly || declaration.getChild("const") !== null;
  if (indices < dimensions) return;
  indices -= dimensions;
  let type = declaredType(declaration);
  if (!type && init && declaration.getChild("auto") && depth < 12) {
    type = init.name === "CallExpression" ? init.getChild("TemplateFunction") ?? undefined
      : init.name === "CompoundLiteralExpression" ? declaredType(init) : undefined;
    if (!type || tupleGetter(state, type)) {
      const inferred = cppReceiverType(state, binding, init, indices, depth + 1, tupleIndex);
      if (!inferred) return;
      readonly ||= reference && inferred.readonly;
      return { ...inferred, readonly, detail: (readonly ? "const " : "") + inferred.detail.replace(/^const /, "") };
    }
  }
  return cppDeclaredType(state, type, readonly, indices, tupleIndex);
}

function cppDeclaredType(state: EditorState, type: SyntaxNode | undefined, readonly: boolean, indices: number, tupleIndex?: number): CppReceiver | undefined {
  while (type) {
    const qualifier = type.getChild("TemplateArgumentList") ? type.firstChild : type;
    if (!qualifier) return;
    const name = state.sliceDoc(qualifier.from, qualifier.to).replace(/\s+/g, "");
    if (tupleIndex !== undefined) {
      const base = name.replace(/^std::/, "");
      if (!["tuple", "pair", "array"].includes(base) ||
          (!name.startsWith("std::") && !cppStdVisible(state, type.from, base))) return;
      const item = type.getChild("TemplateArgumentList")?.getChildren("TypeDescriptor")[base === "array" ? 0 : tupleIndex];
      if (!item || item.getChild("AbstractPointerDeclarator")) return;
      readonly ||= !!item.getChild("const");
      type = declaredType(item);
      tupleIndex = undefined;
      continue;
    }
    const standard = cppStandardType(state, type, name);
    if (!indices) return {
      name, standard, readonly, detail: (readonly ? "const " : "") + state.sliceDoc(type.from, type.to),
      pair: standard === "pair" ? type.getChild("TemplateArgumentList")?.getChildren("TypeDescriptor") : undefined,
    };
    const map = standard === "map" || standard === "unordered_map";
    if (map && readonly) return;
    if (!map && standard !== "vector" && standard !== "array" && standard !== "deque") return;
    const item = type.getChild("TemplateArgumentList")?.getChildren("TypeDescriptor")[map ? 1 : 0];
    if (!item || item.getChild("AbstractPointerDeclarator")) return;
    readonly ||= !!item.getChild("const");
    type = declaredType(item);
    indices--;
  }
}

function cppStandardType(state: EditorState, binding: SyntaxNode, name: string) {
  if (name.startsWith("std::")) return name.slice(5);
  return (name === "pair" || cppMethods.has(name)) && cppStdVisible(state, binding.from, name) ? name : undefined;
}

function isLambda(binding: SyntaxNode) {
  return !!binding.parent?.getChild("LambdaExpression");
}

export function cppNameIsVariable(state: EditorState, node: SyntaxNode, from: number, name: string) {
  for (const { binding, label } of cppVisibleBindings(state, node, from)) {
    if (label === name) return !isLambda(binding);
  }
  return false;
}

interface CppReceiver { name: string; standard?: string; readonly: boolean; detail: string; pair?: SyntaxNode[] }

const pairFields = ["first", "second"];

function cppFieldType(state: EditorState, node: SyntaxNode, owner: CppReceiver, name: string,
  indices: number, depth: number, tupleIndex?: number) {
  if (owner.pair) {
    const item = owner.pair[pairFields.indexOf(name)];
    if (!item || item.getChild("AbstractPointerDeclarator")) return;
    return cppDeclaredType(state, declaredType(item), owner.readonly || !!item.getChild("const"), indices, tupleIndex);
  }
  if (owner.standard) return;
  for (const { binding, label } of cppFields(state, node, owner.name)) {
    if (label === name) return cppBindingType(state, binding, indices, depth, tupleIndex, owner.readonly);
  }
}

export function cppReceiverType(state: EditorState, node: SyntaxNode, receiver: SyntaxNode, indices = 0, depth = 0, tupleIndex?: number): CppReceiver | undefined {
  const text = (part: SyntaxNode) => state.sliceDoc(part.from, part.to);
  while (receiver.firstChild) {
    const inner = receiver.firstChild;
    if (receiver.name === "SubscriptExpression") {
      indices++;
      receiver = inner;
    } else if (receiver.name === "FieldExpression" && receiver.lastChild?.name === "FieldIdentifier") {
      const field = receiver.lastChild;
      const separator = state.sliceDoc(inner.to, field.from);
      if (depth >= 12 || separator.trim() !== ".") return;
      const owner = cppReceiverType(state, node, inner, 0, depth + 1);
      const type = owner && cppFieldType(state, node, owner, text(field), indices, depth, tupleIndex);
      if (type || !/\.\s*\n/.test(separator)) return type;
      // A dangling dot can make the parser consume the next line's variable as a field.
      receiver = field;
      break;
    } else if (receiver.name === "CallExpression" && inner.name === "FieldExpression" &&
        inner.firstChild && inner.lastChild && ["front", "back", "at"].includes(text(inner.lastChild))) {
      indices++;
      receiver = inner.firstChild;
    } else if (receiver.name === "CallExpression" && tupleGetter(state, inner)) {
      const index = inner.getChild("TemplateArgumentList")?.firstChild?.nextSibling;
      const arg = receiver.getChild("ArgumentList")?.firstChild?.nextSibling;
      if (!arg || !index || tupleIndex !== undefined) return;
      tupleIndex = cppFacts(state, node, receiver.from).number(index);
      if (tupleIndex === undefined || tupleIndex < 0) return;
      receiver = arg;
    } else return;
  }
  if (receiver.name !== "Identifier" && receiver.name !== "FieldIdentifier") return;
  const name = state.sliceDoc(receiver.from, receiver.to);
  for (const { binding, label } of cppVisibleBindings(state, node, receiver.from)) {
    if (label !== name) continue;
    return cppBindingType(state, binding, indices, depth, tupleIndex);
  }
}

function functionOptions(state: EditorState, node: SyntaxNode, from: number, owner?: string) {
  const options = new Map<string, Completion>();
  for (const fn of cppFunctions(state, node, from, undefined, owner)) {
    const detail = "(" + fn.params.map(p => p.text).join(", ") + ")" + (fn.result ? " -> " + fn.result : "");
    const previous = options.get(fn.name);
    if (!previous) {
      options.set(fn.name, { label: fn.name, type: "function", detail, boost: priority.nearestBinding });
    } else if (previous.detail !== detail) {
      previous.info = (previous.info ?? previous.detail) + "\n" + detail;
    }
  }
  return options;
}

export const cppVariableCompletions: CompletionSource = (context) => {
  const { state, pos } = context;
  const tree = ensureSyntaxTree(state, pos, 8);
  if (!tree) return null;
  const node = tree.resolveInner(pos, -1);
  const { word, from, to, before } = identifierRange(context);
  if (/\.\s*$/.test(before)) {
    const type = cppMemberType(state, node, from, before);
    if (!type) return null;
    if (type.pair) {
      const options = pairFields.map((label, index) => {
        const item = type.pair?.[index];
        return { label, type: "property", detail: item && state.sliceDoc(item.from, item.to), boost: priority.rankedBonus - index };
      });
      return { from, to, options, validFor: validIdentifier };
    }
    const methods = type.standard && cppMethods.get(type.standard);
    if (methods) return methodCompletions(from, to, type.detail, type.readonly ? methods.read : methods.all);
    const options = functionOptions(state, node, from, type.name);
    for (const { binding, label } of cppFields(state, node, type.name)) {
      const detail = cppBindingType(state, binding)?.detail;
      options.set(label, { label, type: "property", detail, boost: priority.nearestBinding });
    }
    return options.size ? { from, to, options: [...options.values()], validFor: validIdentifier } : null;
  }
  const owner = /\b(\w+)\s*::\s*$/.exec(before)?.[1];
  if (owner && owner !== "std" && inContext(node, cppNonCode)) {
    const options = functionOptions(state, node, from, owner);
    return options.size ? { from, to, options: [...options.values()], validFor: validIdentifier } : null;
  }
  if (!inContext(node, cppExcluded) || /(?:\.|->|::)\s*$/.test(before)) return null;
  const naming = cppNamingPosition(node, from, pos);
  if (!word && !naming && !context.explicit) return null;

  const options = new Map<string, Completion>();
  const { facts } = cppFacts(state, node, from);
  for (const { binding, label, boost } of cppVisibleBindings(state, node, from)) {
    if (isLambda(binding)) continue;
    const fact = facts.get(label);
    const type = cppBindingType(state, binding)?.detail;
    const detail = fact?.items ? [type, "size = " + fact.items.length].filter(Boolean).join(" · ")
      : fact?.value !== undefined ? (type ?? "auto") + " = " + fact.value : type;
    options.set(label, { label, type: "variable", boost, detail });
  }
  if (!naming) {
    for (const [name, fn] of functionOptions(state, node, from)) {
      if (!options.has(name)) options.set(name, fn);
    }
  }
  addPresetNames(options, naming);
  return { from, to, options: [...options.values()], validFor: validIdentifier };
};

function pythonNamingPosition(node: SyntaxNode, from: number, before: string) {
  const parent = node.parent;
  if (parent?.name === "AssignStatement") {
    const boundary = parent.getChild("TypeDef") ?? parent.getChild("AssignOp");
    return boundary !== null && from < boundary.from;
  }
  if (parent?.name === "ForStatement") {
    const boundary = parent.getChild("in");
    return boundary !== null && from < boundary.from;
  }
  return parent?.name === "ParamList" || (parent?.name === "ExpressionStatement" && before.trim() === "");
}

function pythonForIterableOptions(context: CompletionContext, loop: SyntaxNode, inKeyword: SyntaxNode) {
  const { state, pos } = context;
  const locals = localCompletionSource(new CompletionContext(state, pos, true))?.options ?? [];
  const localNames = new Set(locals.map(({ label }) => label));
  const types = pythonAnalysis(context)?.bindings;
  const targets = new Set(loop.getChildren("VariableName")
    .filter((target) => target.to <= inKeyword.from)
    .map(({ from, to }) => state.sliceDoc(from, to)));

  const options = new Map<string, Completion>();
  for (const [index, option] of locals.entries()) {
    if (option.type !== "variable" || options.has(option.label)) continue;
    const type = types?.get(option.label);
    if ((targets.has(option.label) && !type) || pythonNonIterableTypes.has(type?.typeName ?? "")) continue;
    options.set(option.label, { ...option, detail: type?.detail ?? option.detail, boost: bindingBoost(0, index) });
  }
  for (const option of pythonIterableFunctions) {
    if (!localNames.has(option.label) || (targets.has(option.label) && !types?.has(option.label))) {
      options.set(option.label, option);
    }
  }
  return [...options.values()];
}

export function pythonForCompletion(context: CompletionContext) {
  const { state, pos } = context;
  const line = state.doc.lineAt(pos);
  const head = /^[\t ]*(?:async[\t ]+)?for(?=[\t ])/.exec(state.sliceDoc(line.from, pos));
  if (!head) return null;

  const tree = ensureSyntaxTree(state, pos, 8);
  if (!tree || !inContext(tree.resolveInner(pos, -1), pythonExcluded, "FormatReplacement")) return null;

  const keywordEnd = line.from + head[0].length;
  // A partially typed "in" can be parsed as a separate expression.
  const keyword = tree.resolveInner(keywordEnd, -1);
  const loop = keyword.parent;
  if (keyword.name !== "for" || loop?.name !== "ForStatement") return null;

  const { word, from, to } = identifierRange(context);
  const inKeyword = loop.getChild("in");
  let options: readonly Completion[];
  if (inKeyword && pos > inKeyword.to) {
    if (!/^[\t ]+$/.test(state.sliceDoc(inKeyword.to, from))) return null;
    options = pythonForIterableOptions(context, loop, inKeyword);
  } else {
    const before = state.sliceDoc(keywordEnd, from);
    if (/^[\t ]+$|[,(][\t ]*$/.test(before)) options = pythonLoopNames;
    else if (/[\t ]$/.test(before)) options = "in".startsWith(word?.text ?? "") ? [pythonInKeyword] : [];
    else return null;
  }
  return { from, to, options, validFor: validIdentifier };
}

function pythonLocalOptions(context: CompletionContext, skipName?: string) {
  const options = new Map<string, Completion>();
  const locals = localCompletionSource(context)?.options ?? [];
  const types = pythonAnalysis(context)?.bindings;
  // The Python language package returns names from inner scopes first.
  for (const [order, option] of locals.entries()) {
    if (option.type === "variable" && option.label === skipName) continue;
    if (options.has(option.label)) continue;
    const type = types?.get(option.label);
    const size = type?.items?.length ?? type?.values?.size;
    let detail = type?.detail ?? option.detail;
    if (size !== undefined) detail = type?.typeName + " · len = " + size;
    else if (typeof type?.constant === "number") detail = "int = " + type.constant;
    options.set(option.label, { ...option, detail, boost: bindingBoost(0, order) });
  }
  return options;
}

export function pythonArgumentCompletion(context: CompletionContext) {
  const { word, from, to } = identifierRange(context);
  if (!word && !context.explicit) return null;
  const call = pythonCallAt(context.state, context.pos);
  if (!call || context.state.sliceDoc(call.argumentFrom, from).trim()) return null;
  const prefix = word?.text ?? "";
  const matching = call.keywords.filter((param) => param.name?.startsWith(prefix));
  if (!matching.length) return null;
  const options = [...pythonLocalOptions(context).values()].filter((option) => option.label.startsWith(prefix));
  for (const param of matching) {
    options.push({ label: param.name + "=", detail: param.detail, type: "property",
      boost: param === call.active ? priority.outerBinding : priority.rankedBonus });
  }
  return { from, to, options };
}

export const pythonVariableCompletions: CompletionSource = (context) => {
  const { state, pos } = context;
  const tree = ensureSyntaxTree(state, pos, 8);
  if (!tree) return null;
  const node = tree.resolveInner(pos, -1);
  const { word, from, to, before } = identifierRange(context);
  const prefix = before.trimEnd();
  if (prefix.endsWith(".")) {
    const dot = tree.resolveInner(state.doc.lineAt(pos).from + prefix.length, -1);
    const receiver = dot.name === "." && dot.parent?.name === "MemberExpression" ? dot.parent.firstChild : null;
    if (!receiver) return null;
    const analysis = pythonAnalysis(context);
    const type = analysis?.resolve(receiver);
    if (type?.importPath) {
      const options = pythonModuleMembers(type.importPath);
      return options ? { from, to, options, validFor: validIdentifier } : null;
    }
    if (!analysis || !type?.typeName) return null;
    const members = analysis.membersOf(type);
    if (members) {
      const options: Completion[] = [];
      for (const [label, member] of members) {
        if (type.kind === "class" && member.instanceOnly) continue;
        options.push({ label, type: member.kind, detail: member.detail ?? type.typeName,
          boost: label.startsWith("_") ? 0 : priority.rankedBonus });
      }
      return { from, to, options, validFor: validIdentifier };
    }
    const methods = pythonMethods.get(type.typeName);
    return methods ? methodCompletions(from, to, type.detail ?? type.typeName, methods) : null;
  }
  if (!inContext(node, pythonExcluded, "FormatReplacement")) return null;
  if (!word && !context.explicit) return null;

  const naming = pythonNamingPosition(node, from, before);
  const options = pythonLocalOptions(context, naming ? word?.text : undefined);
  addPresetNames(options, naming);
  return { from, to, options: [...options.values()], validFor: validIdentifier };
};
