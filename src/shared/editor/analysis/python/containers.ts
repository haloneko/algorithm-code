import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { arithmetic, integerExpression } from "../constants";
import { literalType, textOf, type PythonType } from "./symbols";

type Resolve = (node: SyntaxNode) => PythonType | undefined;

function integer(constant: number): PythonType {
  return { typeName: "int", detail: "int", constant };
}

function argsOf(call: SyntaxNode) {
  const args = call.getChild("ArgList");
  return args?.getChild(")") && !args.getChild("*") && !args.getChild("AssignOp")
    ? args.getChildren("Expression") : undefined;
}

export function lengthValue(call: SyntaxNode, resolve: Resolve) {
  const args = argsOf(call);
  if (args?.length !== 1) return;
  const target = resolve(args[0]);
  const size = target?.items?.length ?? target?.values?.size;
  if (size !== undefined) return integer(size);
}

export function containerResult(state: EditorState, call: SyntaxNode, resolve: Resolve, receiver?: PythonType): PythonType | undefined {
  const member = call.firstChild;
  if (member?.name !== "MemberExpression" || !member.firstChild || member.lastChild?.name !== "PropertyName") return;
  const method = textOf(state, member.lastChild);
  if (!["get", "copy", "pop", "setdefault"].includes(method)) return;
  const target = receiver ?? resolve(member.firstChild);
  const args = argsOf(call);
  if (!target || !args) return;
  if (method === "copy" && !args.length) {
    if (target.items) return { ...target, items: target.items.slice() };
    if (target.values) return { ...target, values: new Map(target.values) };
    if (["list", "dict", "set", "Counter", "defaultdict", "deque"].includes(target.typeName ?? "")) return { ...target };
  }
  const key = args.length ? resolve(args[0])?.constant : undefined;
  if (target.values && key !== undefined && method !== "copy") {
    return target.values.has(key) ? target.values.get(key) : args[1] && resolve(args[1]);
  }
  if (method === "pop" && target.items) {
    if (!args.length) return target.items.at(-1);
    if (typeof key === "number") return target.items.at(key);
  }
  if (method === "pop" && target.typeName === "list") return target.elementType;
}

// For a dynamic index only keep information shared by every possible element.
function common(items: (PythonType | undefined)[], depth = 0): PythonType | undefined {
  const first = items[0];
  if (!first?.typeName || items.some(item => item?.typeName !== first.typeName)) return;
  if (items.length === 1) return first;
  const elementType = depth < 8 && first.elementType
    ? common(items.map(item => item?.elementType), depth + 1) : undefined;
  return { typeName: first.typeName, detail: first.typeName, elementType };
}

export function literalValue(state: EditorState, node: SyntaxNode, resolve: Resolve): PythonType | undefined {
  if (["Number", "UnaryExpression", "BinaryExpression", "ParenthesizedExpression"].includes(node.name)) {
    const n = integerExpression(state, node, "python", part => resolve(part)?.constant);
    if (n !== undefined) return integer(n);
  }
  const typeName = literalType(state, node);
  if (!typeName) return;
  const type: PythonType = { typeName, detail: typeName };
  if (node.name === "String" && typeName === "str") {
    const text = textOf(state, node);
    if (/^(['"])[^\\]*\1$/.test(text)) type.constant = text.slice(1, -1);
  }
  if (node.name === "ArrayComprehensionExpression" && node.firstChild?.nextSibling) {
    type.elementType = resolve(node.firstChild.nextSibling);
  }
  if (!["ArrayExpression", "TupleExpression", "DictionaryExpression"].includes(node.name)) return type;
  const items: (PythonType | undefined)[] = [];
  const values = new Map<string | number, PythonType | undefined>();
  for (let part = node.firstChild?.nextSibling; part && part.nextSibling; part = part.nextSibling) {
    if (part.name === "," || part.name === "Comment") continue;
    if (!part.type.is("Expression")) return type;
    if (typeName === "dict") {
      const key = resolve(part)?.constant;
      const value = part.nextSibling.nextSibling;
      if (key === undefined || !value) return type;
      values.set(key, resolve(value));
      part = value;
    } else {
      items.push(resolve(part));
    }
  }
  if (typeName === "dict") {
    type.values = values;
    type.elementType = common([...values.values()]);
  } else {
    type.items = items;
    type.elementType = common(items);
  }
  return type;
}

export function indexedValue(node: SyntaxNode, receiver: PythonType, resolve: Resolve) {
  const index = node.getChild("[")?.nextSibling;
  if (!index || !receiver.typeName || !["list", "tuple", "dict", "defaultdict", "str"].includes(receiver.typeName)) return;
  if (node.getChild(":")) {
    if (receiver.typeName === "dict" || receiver.typeName === "defaultdict") return;
    const slice: PythonType = { typeName: receiver.typeName, detail: receiver.detail, elementType: receiver.elementType };
    const colon = node.getChild(":")!;
    if (receiver.items && node.getChildren(":").length === 1 && colon.nextSibling) {
      const start = index.name === ":" ? 0 : resolve(index)?.constant;
      const end = colon.nextSibling.name === "]" ? receiver.items.length : resolve(colon.nextSibling)?.constant;
      if (typeof start === "number" && typeof end === "number") updateItems(slice, receiver.items.slice(start, end));
    }
    return slice;
  }
  if (index.nextSibling?.name !== "]") return;
  if (receiver.typeName === "str") return { typeName: "str", detail: "str" };
  const key = resolve(index)?.constant;
  if (key !== undefined) {
    if (receiver.values) return receiver.values.get(key);
    if (receiver.items) return typeof key === "number" ? receiver.items.at(key) : undefined;
  }
  return receiver.elementType;
}

const maxSlots = 4096;
type Item = PythonType | undefined;

export function forgetContents(target: PythonType) {
  target.items = target.values = target.elementType = undefined;
}

function updateItems(target: PythonType, items: Item[]) {
  target.items = items;
  target.elementType = common(items);
}

function modifyList(target: PythonType, items: Item[], method: string, args: Item[]): Item {
  const index = args[0]?.constant;
  let result: Item;
  switch (method) {
    case "append":
      if (args.length !== 1 || items.length >= maxSlots) break;
      items.push(args[0]);
      target.elementType = items.length === 1 ? args[0] : common([target.elementType, args[0]]);
      return;
    case "extend": {
      const extra = args[0]?.items;
      if (!extra || items.length + extra.length > maxSlots) break;
      updateItems(target, items.concat(extra));
      return;
    }
    case "insert":
      if (typeof index !== "number" || items.length >= maxSlots) break;
      items.splice(index, 0, args[1]);
      updateItems(target, items);
      return;
    case "pop":
    case "del": {
      const at = args.length ? index : -1;
      if (typeof at !== "number" || at >= items.length || at < -items.length) break;
      [result] = items.splice(at, 1);
      updateItems(target, items);
      return result;
    }
    case "set":
      if (typeof index !== "number" || index >= items.length || index < -items.length) break;
      items[index < 0 ? items.length + index : index] = args[1];
      updateItems(target, items);
      return;
    case "clear": updateItems(target, []); return;
    case "reverse": items.reverse(); return;
    case "remove": {
      if (index === undefined) break;
      const at = items.findIndex(item => item?.constant === index);
      if (at < 0 || items.slice(0, at).some(item => item?.constant === undefined)) break;
      items.splice(at, 1);
      updateItems(target, items);
      return;
    }
    case "sort":
      if (items.every(item => typeof item?.constant === "number")) {
        items.sort((a, b) => Number(a?.constant) - Number(b?.constant));
        return;
      }
      break;
    default: return;
  }
  forgetContents(target);
}

function modifyDict(target: PythonType, values: NonNullable<PythonType["values"]>, method: string, args: Item[]): Item {
  const key = args[0]?.constant;
  let result: Item;
  if (method === "clear") values.clear();
  else if (method === "update" && args[0]?.values) {
    for (const [k, v] of args[0].values) values.set(k, v);
  } else if (key !== undefined && (method === "pop" || method === "del")) {
    result = values.has(key) ? values.get(key) : args[1];
    values.delete(key);
  } else if (key !== undefined && (method === "set" || method === "setdefault")) {
    if (method === "set" || !values.has(key)) values.set(key, args[1]);
    result = values.get(key);
  } else {
    if (["set", "del", "pop", "popitem", "setdefault", "update"].includes(method)) forgetContents(target);
    return;
  }
  target.elementType = common([...values.values()]);
  return result;
}

// Apply effects only when a completed statement is visited, never when
// looking up a receiver for completion or signature help.
export function updateContainer(state: EditorState, statement: SyntaxNode, resolve: Resolve): Item {
  const expression = statement.name === "DeleteStatement" ? statement.getChild("del")?.nextSibling : statement.firstChild;
  if (!expression) return;
  const rhs = statement.getChild("AssignOp")?.nextSibling;
  if (statement.name === "UpdateStatement" && expression.name === "VariableName") {
    const op = statement.getChild("UpdateOp");
    if (!op?.nextSibling) return;
    const target = resolve(expression);
    const value = resolve(op.nextSibling);
    const operation = textOf(state, op).slice(0, -1);
    if (target?.items && target.typeName === "list" && operation === "+") {
      modifyList(target, target.items, "extend", [value]);
      return target;
    }
    const n = arithmetic(target?.constant, operation, value?.constant, "python");
    if (n !== undefined) return integer(n);
    return;
  }
  const action = expression.name === "VariableName" ? rhs : expression;
  const call = action?.name === "CallExpression" ? action : null;
  if (call?.firstChild?.name === "VariableName") {
    if (!["len", "print", "sorted", "tuple", "list", "dict", "set", "min", "max", "sum"].includes(textOf(state, call.firstChild))) {
      for (const arg of argsOf(call) ?? []) {
        if (arg.name !== "VariableName") continue;
        const value = resolve(arg);
        if (value?.typeName === "list" || value?.typeName === "dict") forgetContents(value);
      }
    }
    return;
  }
  const member = call ? call.firstChild : expression;
  if (member?.name !== "MemberExpression" || !member.firstChild) return;
  const target = resolve(member.firstChild);
  if (!target) return;
  let method: string;
  let args: Item[];
  if (call && member.lastChild?.name === "PropertyName") {
    method = textOf(state, member.lastChild);
    if (method === "clear") {
      if (target.typeName === "list") target.items = [];
      if (target.typeName === "dict") target.values = new Map();
    }
    if (!target.items && !target.values) return;
    const parts = argsOf(call);
    if (!parts) { forgetContents(target); return; }
    args = parts.map(resolve);
  } else if (member.lastChild?.name === "]" && ["AssignStatement", "DeleteStatement", "UpdateStatement"].includes(statement.name)) {
    const index = member.getChild("[")?.nextSibling;
    if (index?.nextSibling?.name !== "]" || statement.getChild(",")) { forgetContents(target); return; }
    method = statement.name === "DeleteStatement" ? "del" : "set";
    let value = rhs && !rhs.nextSibling ? resolve(rhs) : undefined;
    const op = statement.getChild("UpdateOp");
    if (op?.nextSibling) {
      const n = arithmetic(resolve(member)?.constant, textOf(state, op).slice(0, -1), resolve(op.nextSibling)?.constant, "python");
      value = n === undefined ? undefined : integer(n);
    }
    args = [resolve(index), value];
  } else return;
  if (target.items && target.typeName === "list") return modifyList(target, target.items, method, args);
  if (target.values) return modifyDict(target, target.values, method, args);
}
