import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

export interface PythonType {
  typeName?: string;
  elementType?: PythonType;
  items?: (PythonType | undefined)[];
  values?: Map<string | number, PythonType | undefined>;
  constant?: string | number;
  detail?: string;
}

export interface PythonSymbol extends PythonType {
  kind: "variable" | "function" | "class" | "method" | "property" | "namespace";
  signature?: { params: SyntaxNode; bound: boolean; result?: string };
  returns?: PythonType;
  importPath?: string;
  instanceOnly?: boolean;
}

export function textOf(state: EditorState, node: SyntaxNode) {
  return state.sliceDoc(node.from, node.to);
}

function pythonImportedNames(state: EditorState, keyword: SyntaxNode) {
  const names = new Map<string, string>();
  for (let token = keyword.nextSibling; token;) {
    if (token.name === "*") names.set("*", "*");
    if (token.name !== "VariableName") {
      token = token.nextSibling;
      continue;
    }

    let end = token;
    while (end.nextSibling?.name === "." && end.nextSibling.nextSibling?.name === "VariableName") {
      end = end.nextSibling.nextSibling;
    }
    const name = state.sliceDoc(token.from, end.to);
    const alias = end.nextSibling?.name === "as" ? end.nextSibling.nextSibling : null;
    if (alias?.name === "VariableName") end = alias;
    names.set(name, alias?.name === "VariableName" ? textOf(state, alias) : name);
    token = end.nextSibling;
  }
  return names;
}

export function* pythonStatements(root: SyntaxNode) {
  for (let node = root.firstChild; node; node = node.nextSibling) {
    if (node.name !== "StatementGroup") {
      yield node;
      continue;
    }
    for (let statement = node.firstChild; statement; statement = statement.nextSibling) {
      if (statement.name !== ";") yield statement;
    }
  }
}

export function pythonImportBindings(state: EditorState, statement: SyntaxNode) {
  if (statement.name !== "ImportStatement") return undefined;
  const head = statement.firstChild;
  const keyword = statement.getChild("import");
  if (!head || !keyword) return undefined;
  const module = head.name === "from" ? state.sliceDoc(head.to, keyword.from).trim() : undefined;
  return { module, names: pythonImportedNames(state, keyword) };
}

export function definition(statement: SyntaxNode) {
  return statement.name === "DecoratedStatement" ? statement.lastChild ?? statement : statement;
}

export function hasDecorator(state: EditorState, fn: SyntaxNode, name: string) {
  return fn.parent?.name === "DecoratedStatement" && fn.parent.getChildren("Decorator")
    .some((decorator) => decorator.getChildren("VariableName").some((id) => textOf(state, id) === name));
}

export function annotation(state: EditorState, node: SyntaxNode | null): PythonType | undefined {
  if (node?.name !== "TypeDef") return;
  const expression = node.getChild(":")?.nextSibling ?? node.firstChild;
  if (!expression || expression.type.isError) return;
  return annotationType(state, expression);
}

function annotationType(state: EditorState, expression: SyntaxNode): PythonType {
  const detail = textOf(state, expression);
  const base = expression.name === "MemberExpression" && expression.lastChild?.name === "]"
    ? expression.firstChild : expression;
  const typeName = base?.name === "VariableName" ? textOf(state, base)
    : base?.name === "String" ? textOf(state, base).slice(1, -1) : undefined;
  const result: PythonType = { typeName, detail };
  const item = expression.getChild("[")?.nextSibling;
  if (!item || item.name === "]") return result;
  if (typeName === "list" || typeName === "set") result.elementType = annotationType(state, item);
  if (typeName === "dict" && item.nextSibling?.nextSibling) {
    result.elementType = annotationType(state, item.nextSibling.nextSibling);
  }
  if (typeName === "tuple") {
    result.items = expression.getChildren("Expression").slice(1).map(part => annotationType(state, part));
  }
  return result;
}

export function* parameters(fn: SyntaxNode) {
  const params = fn.getChild("ParamList");
  for (const id of params?.getChildren("VariableName") ?? []) {
    if (id.prevSibling?.name !== "AssignOp") yield id;
  }
}

export function functionSymbol(state: EditorState, fn: SyntaxNode, method: boolean): PythonSymbol {
  const returns = annotation(state, fn.getChild("TypeDef"));
  if (method && hasDecorator(state, fn, "property")) return { kind: "property", ...returns };
  const params = fn.getChild("ParamList");
  const bound = method && !hasDecorator(state, fn, "staticmethod");
  let detail = params ? textOf(state, params) : "";
  if (params && bound) {
    const comma = params.getChild(",");
    detail = comma ? "(" + state.sliceDoc(comma.to, params.to).trimStart() : "()";
  }
  if (returns) detail += " -> " + returns.detail;
  const signature = params ? { params, bound, result: returns?.detail } : undefined;
  return { kind: method ? "method" : "function", detail: detail.replace(/\s*\n\s*/g, " "), returns, signature };
}

const literalTypes = new Map([
  ["ArrayExpression", "list"], ["ArrayComprehensionExpression", "list"],
  ["DictionaryExpression", "dict"], ["DictionaryComprehensionExpression", "dict"],
  ["SetExpression", "set"], ["SetComprehensionExpression", "set"],
  ["TupleExpression", "tuple"], ["FormatString", "str"], ["Boolean", "bool"], ["None", "None"],
]);

export function literalType(state: EditorState, node: SyntaxNode) {
  if (node.name === "String") return /^(?:br?|rb)["']/i.test(textOf(state, node)) ? "bytes" : "str";
  if (node.name === "Number") {
    const value = textOf(state, node);
    if (/j$/i.test(value)) return "complex";
    return !/^0x/i.test(value) && /[.e]/i.test(value) ? "float" : "int";
  }
  return literalTypes.get(node.name);
}
