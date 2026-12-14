import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { cppStdVisible } from "../../completion/imports";
import { cppCompletionCatalog } from "../../completion/catalog";
import { cppNameIsVariable, cppReceiverType } from "../../completion/variables";
import { cppFunctions, type CppFunction } from "./functions";

const standard = new Map(Object.entries({
  sort: "first, last, comp = less", stable_sort: "first, last, comp = less",
  lower_bound: "first, last, value, comp = less", upper_bound: "first, last, value, comp = less",
  binary_search: "first, last, value, comp = less", nth_element: "first, nth, last, comp = less",
  reverse: "first, last", rotate: "first, middle, last", fill: "first, last, value",
  next_permutation: "first, last, comp = less", unique: "first, last, pred = equal_to",
  max: "a, b, comp = less", min: "a, b, comp = less", clamp: "value, lo, hi, comp = less",
  accumulate: "first, last, init, op = plus", iota: "first, last, value", partial_sum: "first, last, output, op = plus",
  swap: "a, b", gcd: "m, n", lcm: "m, n", make_pair: "first, second", make_tuple: "args...",
  move: "value", to_string: "value", sqrt: "x", ceil: "x", floor: "x", hypot: "x, y",
}));
const members = new Map(Object.entries({
  push_back: "value", push_front: "value", push: "value", emplace_back: "args...", emplace: "args...",
  at: "index", resize: "count, value = T()", reserve: "capacity", assign: "count, value",
  count: "key", lower_bound: "key", upper_bound: "key", find: "key",
  substr: "pos = 0, count = npos", append: "str", insert: "value", erase: "pos", fill: "value", swap: "other",
  replace: "pos, count, str",
}));

function memberSignature(type: string, name: string) {
  const catalog = cppCompletionCatalog.methods;
  if (!Object.hasOwn(catalog, type)) return;
  if (!catalog[type as keyof typeof catalog].all.includes(name)) return;
  if (name === "insert" && (type === "vector" || type === "deque")) return "pos, value";
  if (name === "find" && type === "string") return "str, pos = 0";
  if (name === "at" && type.endsWith("map")) return "key";
  return members.get(name) ?? "";
}

function argumentList(node: SyntaxNode, pos: number) {
  for (let n: SyntaxNode | null = node; n; n = n.parent) {
    if (n.name === "LineComment" || n.name === "BlockComment") return;
    if (n.from >= pos || pos > (n.getChild(")")?.from ?? n.to)) continue;
    if (n.name === "ArgumentList" && n.parent?.name === "CallExpression") return n;
    // An unfinished function body may be parsed as top-level declarators.
    if (n.name === "ParameterList" && n.parent?.parent?.name === "Program" &&
        n.parent.prevSibling?.name === "{" && !n.getChild(")")) return n;
  }
}

function selectOverload(functions: Iterable<CppFunction>, count: number) {
  let best: CppFunction | undefined;
  for (const fn of functions) {
    if (fn.params.length === count) return fn;
    if (!best || (best.params.length < count ? fn.params.length > best.params.length
      : fn.params.length >= count && fn.params.length < best.params.length)) best = fn;
  }
  return best;
}

export function cppCallAnchor(state: EditorState, pos: number) {
  const args = argumentList(syntaxTree(state).resolveInner(pos, -1), pos);
  if (args) return Math.max(args.from, state.doc.lineAt(pos).from);
}

export function cppCallAt(state: EditorState, pos: number) {
  const node = syntaxTree(state).resolveInner(pos, -1);
  const args = argumentList(node, pos);
  let callee = args?.parent?.firstChild;
  if (callee?.name === "TemplateFunction") callee = callee.firstChild;
  if (!args || !callee) return;
  const text = (n: SyntaxNode) => state.sliceDoc(n.from, n.to);
  let owner: string | undefined;
  let library: string | undefined;
  let label = callee;
  if (callee.name === "FieldExpression") {
    const receiver = callee.firstChild;
    if (!receiver || callee.lastChild?.name !== "FieldIdentifier") return;
    const type = cppReceiverType(state, node, receiver);
    if (!type) return;
    label = callee.lastChild;
    owner = type.name;
    if (type.standard) library = memberSignature(type.standard, text(label));
  } else if (callee.name === "ScopedIdentifier") {
    if (!callee.firstChild || !callee.lastChild) return;
    owner = text(callee.firstChild);
    label = callee.lastChild;
  } else if (callee.name !== "Identifier") return;
  const name = text(label);
  const commas = args.getChildren(",");
  const index = commas.filter(comma => comma.to <= pos).length;
  const count = args.firstChild?.nextSibling?.name === ")" ? 0 : commas.length + 1;
  if (!owner && cppNameIsVariable(state, node, args.from, name)) return;
  const fn = owner === "std" ? undefined : selectOverload(cppFunctions(state, node, args.from, name, owner), count);
  if (!fn && standard.has(name) && (owner === "std" || (!owner && cppStdVisible(state, args.from, name)))) {
    library = standard.get(name);
  }
  const params = fn?.params ?? (library === "" ? [] : library?.split(", ").map(text => ({ text })));
  if (!params) return;
  const last = params.at(-1);
  const active = params[index] ?? (last?.text.includes("...") ? last : undefined);
  return { name, params, active, result: fn?.result, anchor: Math.max(label.from, state.doc.lineAt(pos).from) };
}
