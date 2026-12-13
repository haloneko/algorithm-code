import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { pythonAnalysis } from "./index";
import { libraryParameters } from "./librarySignatures";
import { annotation, hasDecorator, textOf } from "./symbols";

// Only direct commas separate arguments. Nested calls, defaults and type hints have their own children.
function* segments(list: SyntaxNode) {
  let from = list.from + 1;
  let id: SyntaxNode | undefined;
  let assigned = false;
  for (let child = list.firstChild; child; child = child.nextSibling) {
    if (child.name === "VariableName") id ??= child;
    if (child.name === "AssignOp") assigned = true;
    if (child.name === "," || child.name === ")") {
      yield { from, to: child.from, id, assigned };
      if (child.name === ")") return;
      from = child.to;
      id = undefined;
      assigned = false;
    }
  }
  yield { from, to: list.to, id, assigned };
}

function callParameters(state: EditorState, list: SyntaxNode, bound: boolean) {
  const params = [];
  let keywordOnly = false;
  for (const { from, to, id } of segments(list)) {
    const text = state.sliceDoc(from, to).trim().replace(/\s*\n\s*/g, " ");
    if (!text) continue;
    if (bound) {
      bound = false;
      continue;
    }
    // Lezer leaves the positional-only separator in the source between two commas.
    if (text === "/") {
      if (!params.length) continue;
      for (const param of params) param.keyword = false;
    }
    const name = id && textOf(state, id);
    if (text.startsWith("*")) keywordOnly = true;
    params.push({
      name, text, detail: id && annotation(state, id.nextSibling)?.detail,
      keyword: !!name && !text.startsWith("*"),
      positional: !!name && !keywordOnly,
    });
  }
  return params;
}

function argumentList(state: EditorState, pos: number) {
  const inner = syntaxTree(state).resolveInner(pos, -1);
  // While typing "initial" in an unclosed call, Lezer can temporarily parse "in" as a binary operator.
  if (inner.parent?.name === "BinaryExpression" && inner.prevSibling?.name === "CallExpression") {
    const unfinished = inner.prevSibling.getChild("ArgList");
    if (unfinished?.lastChild?.type.isError && unfinished.to === inner.from) return unfinished;
  }
  for (let node: SyntaxNode | null = inner; node; node = node.parent) {
    if (node.name === "Comment") return;
    if (node.name !== "ArgList" || node.parent?.name !== "CallExpression") continue;
    if (node.from < pos && pos <= (node.getChild(")")?.from ?? node.to)) return node;
  }
}

export function pythonCallAt(state: EditorState, pos: number) {
  const args = argumentList(state, pos);
  const callee = args?.parent?.firstChild;
  if (!args || !callee) return;
  const analysis = pythonAnalysis({ state, pos });
  if (!analysis) return;
  const symbol = analysis.resolve(callee);
  const constructor = symbol?.kind === "class";
  const signature = constructor ? analysis.membersOf(symbol)?.get("__init__")?.signature : symbol?.signature;
  const receiver = callee.name === "MemberExpression" && callee.firstChild ? analysis.resolve(callee.firstChild) : undefined;
  const label = callee.getChild("PropertyName") ?? callee;
  const name = textOf(state, label);
  let params: ReturnType<typeof callParameters> | undefined;
  if (signature) {
    const bound = signature.bound && (receiver?.kind !== "class" || hasDecorator(state, signature.params.parent!, "classmethod"));
    params = callParameters(state, signature.params, bound);
  } else {
    const path = symbol?.importPath ?? (!symbol && callee.name === "VariableName" ? name
      : !symbol && receiver?.typeName && !analysis.membersOf(receiver) ? receiver.typeName + "." + name : undefined);
    if (path) params = libraryParameters(path, !!args.getChild(","));
  }
  if (!params) return;
  const used = new Set<string>();
  const positional = params.filter((param) => param.positional);
  let index = 0;
  let argumentFrom = args.from + 1;
  let currentKey: string | undefined;
  let afterKeyword = false;
  const cursor = Math.min(pos, args.to);
  for (const part of segments(args)) {
    const key = part.assigned && part.id ? textOf(state, part.id) : undefined;
    if (key) used.add(key);
    if (part.to < cursor) {
      if (key) {
        afterKeyword = true;
      } else {
        const name = positional[index++]?.name;
        if (name) used.add(name);
      }
    } else if (part.from <= cursor) {
      argumentFrom = part.from;
      currentKey = key;
    }
  }
  const keywords = params.filter((param) => param.keyword && param.name && !used.has(param.name));
  const next = positional[index] ?? params.find((param) => param.name && /^\*[^*]/.test(param.text));
  const active = currentKey
    ? params.find((param) => param.name === currentKey) ?? params.find((param) => param.text.startsWith("**"))
    : !afterKeyword && next?.name && !used.has(next.name) ? next : keywords[0];
  return {
    name, params, active, result: constructor ? undefined : signature?.result,
    anchor: Math.max(label.from, state.doc.lineAt(pos).from), argumentFrom,
    keywords: currentKey ? [] : keywords,
  };
}
