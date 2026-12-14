import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { literalType, textOf, type PythonType } from "./symbols";

type Resolve = (node: SyntaxNode) => PythonType | undefined;

function constantKey(state: EditorState, node: SyntaxNode) {
  const text = textOf(state, node);
  if (/^[+-]?\d+$/.test(text)) return String(Number(text));
  if (node.name === "String" && /^(['"])[^\\]*\1$/.test(text)) return ":" + text.slice(1, -1);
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
  const typeName = literalType(state, node);
  if (!typeName) return;
  const type: PythonType = { typeName, detail: typeName };
  if (node.name === "ArrayComprehensionExpression" && node.firstChild?.nextSibling) {
    type.elementType = resolve(node.firstChild.nextSibling);
  }
  if (!["ArrayExpression", "TupleExpression", "DictionaryExpression"].includes(node.name)) return type;
  const items: (PythonType | undefined)[] = [];
  const values = new Map<string, PythonType | undefined>();
  for (let part = node.firstChild?.nextSibling; part && part.nextSibling; part = part.nextSibling) {
    if (part.name === "," || part.name === "Comment") continue;
    if (!part.type.is("Expression")) return type;
    if (typeName === "dict") {
      const key = constantKey(state, part);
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

export function indexedValue(state: EditorState, node: SyntaxNode, receiver: PythonType) {
  const index = node.getChild("[")?.nextSibling;
  if (!index || !receiver.typeName || !["list", "tuple", "dict", "str"].includes(receiver.typeName)) return;
  if (node.getChild(":")) {
    if (receiver.typeName !== "dict") return { typeName: receiver.typeName, detail: receiver.detail, elementType: receiver.elementType };
    return;
  }
  if (index.nextSibling?.name !== "]") return;
  if (receiver.typeName === "str") return receiver;
  const key = constantKey(state, index);
  if (key !== undefined) {
    if (receiver.values) return receiver.values.get(key);
    if (receiver.items) return key.startsWith(":") ? undefined : receiver.items.at(Number(key));
  }
  return receiver.elementType;
}

// Keep literal slots in sync for straight-line edits. If an operation can
// reorder or replace unknown slots, stop using the original positions.
export function updateContainer(state: EditorState, statement: SyntaxNode, resolve: Resolve) {
  const expression = statement.firstChild;
  if (!expression) return;
  const rhs = statement.name === "AssignStatement" ? statement.getChild("AssignOp")?.nextSibling : null;
  const action = expression.name === "VariableName" ? rhs : expression;
  const call = action?.name === "CallExpression" ? action : null;
  const member = call ? call.firstChild : expression;
  if (member?.name !== "MemberExpression" || !member.firstChild) return;
  const target = resolve(member.firstChild);
  if (!target || (!target.items && !target.values)) return;
  if (call && member.lastChild?.name === "PropertyName") {
    const method = textOf(state, member.lastChild);
    if (method === "append" && target.items && target.typeName === "list") {
      const arg = call.getChild("ArgList")?.getChild("Expression");
      const value = arg ? resolve(arg) : undefined;
      target.items.push(value);
      target.elementType = target.items.length === 1 ? value : common([target.elementType, value]);
      return;
    }
    if (!["clear", "extend", "insert", "pop", "popitem", "remove", "reverse", "sort", "update", "setdefault"].includes(method)) return;
  } else if (member.lastChild?.name === "]" && statement.name === "AssignStatement") {
    const index = member.getChild("[")?.nextSibling;
    const key = index?.nextSibling?.name === "]" ? constantKey(state, index) : undefined;
    if (key !== undefined && rhs && !rhs.nextSibling) {
      if (target.values) {
        target.values.set(key, resolve(rhs));
        target.elementType = common([...target.values.values()]);
        return;
      }
      if (target.items) {
        const i = Number(key);
        const slot = i < 0 ? target.items.length + i : i;
        if (slot >= 0 && slot < target.items.length) {
          target.items[slot] = resolve(rhs);
          target.elementType = common(target.items);
          return;
        }
      }
    }
  } else if (statement.name !== "DeleteStatement" && statement.name !== "UpdateStatement") return;
  target.items = target.values = target.elementType = undefined;
}
