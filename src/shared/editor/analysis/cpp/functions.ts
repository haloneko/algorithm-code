import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

export interface CppFunction {
  name: string;
  params: { text: string }[];
  result?: string;
}

function compact(state: EditorState, node: SyntaxNode) {
  return state.sliceDoc(node.from, node.to).replace(/\s*\n\s*/g, " ").trim();
}

function readFunction(state: EditorState, declaration: SyntaxNode, pos: number, filter?: string): CppFunction | undefined {
  const init = declaration.getChild("InitDeclarator");
  const lambda = init?.getChild("LambdaExpression");
  let declarator = lambda?.getChild("AbstractFunctionDeclarator") ?? declaration.getChild("FunctionDeclarator");
  if (!declarator) {
    const wrapper = declaration.getChild("ReferenceDeclarator") ?? declaration.getChild("PointerDeclarator");
    declarator = wrapper?.getChild("FunctionDeclarator") ?? null;
  }
  const id = lambda ? init?.getChild("Identifier") : declarator?.firstChild;
  const list = declarator?.getChild("ParameterList");
  if (!id || !list || !["Identifier", "FieldIdentifier"].includes(id.name) || !list.getChild(")")) return;
  if (list.to > pos && declaration.parent?.name !== "FieldDeclarationList") return;
  const name = compact(state, id);
  if (filter && filter !== name) return;
  const params = [];
  for (let param = list.firstChild; param; param = param.nextSibling) {
    if (param.name.endsWith("ParameterDeclaration") || param.name === "...") {
      const text = compact(state, param);
      if (text !== "void") params.push({ text });
    }
  }
  const trailing = declarator?.getChild("TrailingReturnType");
  const result = trailing ? compact(state, trailing).replace(/^->\s*/, "")
    : lambda ? undefined : state.sliceDoc(declaration.from, id.from).trim().replace(/\s+/g, " ");
  return { name, params, result };
}

function* declarations(state: EditorState, scope: SyntaxNode, pos: number, filter?: string, owner?: string): Generator<CppFunction> {
  for (let child = scope.firstChild; child; child = child.nextSibling) {
    if (child.from >= pos && scope.name !== "FieldDeclarationList") break;
    const node = child.name === "TemplateDeclaration" ? child.lastChild : child;
    if (!node) continue;
    if (owner) {
      if (!["ClassSpecifier", "StructSpecifier", "NamespaceDefinition"].includes(node.name)) continue;
      const id = node.getChild("TypeIdentifier") ?? node.getChild("Identifier");
      const body = node.getChild("FieldDeclarationList") ?? node.getChild("CompoundStatement");
      if (id && body && compact(state, id) === owner) yield* declarations(state, body, pos, filter);
    } else if (["Declaration", "FieldDeclaration", "FunctionDefinition"].includes(node.name)) {
      const fn = readFunction(state, node, pos, filter);
      if (fn) yield fn;
    }
  }
}

// Use lexical ancestors, not a whole-file search: local lambdas and methods
// from an unrelated class must not appear as global functions.
export function* cppFunctions(state: EditorState, node: SyntaxNode, pos: number, filter?: string, owner?: string) {
  for (let scope: SyntaxNode | null = node; scope; scope = scope.parent) {
    if (scope.name !== "Program" && scope.name !== "CompoundStatement" && scope.name !== "FieldDeclarationList") continue;
    yield* declarations(state, scope, pos, filter, owner);
  }
}
