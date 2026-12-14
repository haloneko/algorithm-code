import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { arithmetic, integerExpression } from "../constants";

type Slot = number | undefined;
interface Fact { value?: number; items?: Slot[] }

// Bound work for large source files and very large vector constructors.
const maxSlots = 4096;
function parts(list: SyntaxNode | null) {
  const args: SyntaxNode[] = [];
  for (let n = list?.firstChild?.nextSibling; n && n.nextSibling; n = n.nextSibling) {
    if (n.name !== "," && !n.name.endsWith("Comment")) args.push(n);
  }
  return args;
}

export function cppFacts(state: EditorState, node: SyntaxNode, pos: number) {
  const facts = new Map<string, Fact>();
  const text = (n: SyntaxNode) => state.sliceDoc(n.from, n.to);
  const name = (n: SyntaxNode) => text(n).replace(/\s/g, "").replace(/^std::/, "");

  function number(n: SyntaxNode | null | undefined): Slot {
    if (!n) return;
    return integerExpression(state, n, "cpp", part => {
      if (part.name === "Identifier" || part.name === "TypeIdentifier") return facts.get(text(part))?.value;
      if (part.name === "TypeDescriptor" && part.firstChild?.name === "TypeIdentifier") return number(part.firstChild);
      if (part.name === "SubscriptExpression" && part.firstChild) {
        const key = number(part.getChild("[")?.nextSibling);
        if (key !== undefined) return facts.get(text(part.firstChild))?.items?.[key];
      }
      if (part.name !== "CallExpression") return;
      const member = part.firstChild;
      if (member?.name !== "FieldExpression" || !member.firstChild || !member.lastChild) return;
      const items = facts.get(text(member.firstChild))?.items;
      if (!items) return;
      switch (text(member.lastChild)) {
        case "size": return items.length;
        case "front": return items[0];
        case "back": return items.at(-1);
        case "at": {
          const i = number(parts(part.getChild("ArgumentList"))[0]);
          return i === undefined ? undefined : items[i];
        }
      }
    });
  }

  // Lezer can parse vector<int> a{1,2,3}; as a function with a comma expression.
  function bracedSequence(statement: SyntaxNode) {
    const type = statement.getChild("TemplateType")?.firstChild;
    const id = statement.getChild("Identifier");
    const body = statement.getChild("CompoundStatement");
    if (!type || !id || !body || !["vector", "deque"].includes(name(type))) return;
    if (body.getChildren("ExpressionStatement").length !== 1 || body.lastChild?.name !== "}") return;
    let expr = body.getChild("ExpressionStatement")?.firstChild;
    const items: Slot[] = [];
    while (expr?.name === "CommaExpression" && items.length < maxSlots) {
      items.push(number(expr.firstChild));
      expr = expr.lastChild;
    }
    if (expr && items.length < maxSlots) facts.set(text(id), { items: [...items, number(expr)] });
  }

  function declare(statement: SyntaxNode) {
    if (statement.getChild("FunctionDeclarator")) return;
    const scalar = statement.getChild("PrimitiveType");
    for (let child = statement.firstChild; child; child = child.nextSibling) {
      let init = child.name === "InitDeclarator" ? child.lastChild : null;
      const target = init ? child.firstChild : child;
      if (!target) continue;
      let template = statement.getChild("TemplateType");
      if (statement.getChild("auto") && init) {
        const constructor = init.getChild("TemplateType") ?? init.getChild("TemplateFunction");
        if (constructor && constructor.firstChild && ["array", "vector", "deque"].includes(name(constructor.firstChild))) {
          template = constructor;
          init = init.lastChild;
        }
      }
      const container = template?.firstChild && name(template.firstChild);
      const id = target.name === "Identifier" ? target : target.getChild("Identifier");
      if (!id) continue;
      const label = text(id);
      const source = init?.name === "Identifier" ? facts.get(text(init)) : undefined;
      const fact: Fact = {};
      facts.set(label, fact);
      if (source && target.name === "ReferenceDeclarator") {
        facts.set(label, source);
      } else if (source?.items) {
        fact.items = source.items.slice();
      } else if (target.name === "ArrayDeclarator" || container === "vector" || container === "deque" || container === "array") {
        const extent = target.name === "ArrayDeclarator" ? target.getChild("[")?.nextSibling
          : container === "array" && template ? parts(template.getChild("TemplateArgumentList"))[1] : null;
        const fixed = extent && extent.name !== "]" ? number(extent) : undefined;
        if (extent && extent.name !== "]" && (fixed === undefined || fixed < 0 || fixed > maxSlots)) continue;
        if (init?.name === "InitializerList") {
          const values = parts(init);
          if (values.length <= maxSlots) {
            fact.items = values.map(number);
            if (fixed !== undefined && fixed > values.length) {
              fact.items.length = fixed;
              fact.items.fill(undefined, values.length);
            }
          }
        } else if (init?.name === "ArgumentList") {
          const args = parts(init);
          const size = number(args[0]);
          if (size !== undefined && size >= 0 && size <= maxSlots) fact.items = Array(size).fill(number(args[1]));
        } else if (!init && fixed !== undefined) fact.items = Array(fixed).fill(undefined);
        else if (!init && (container === "vector" || container === "deque")) fact.items = [];
      } else if (target.name === "Identifier" && (statement.getChild("auto") || (scalar && /^(int|long|short)$/.test(text(scalar))))) {
        fact.value = number(init);
      }
    }
  }

  function iterator(expr: SyntaxNode, label: string, size: number): Slot {
    const start = expr.name === "BinaryExpression" ? expr.firstChild : expr;
    if (!start) return;
    const base = name(start);
    if (base !== label + ".begin()" && base !== label + ".end()") return;
    const offset = base.endsWith(".end()") ? size : 0;
    if (start === expr) return offset;
    if (start.nextSibling) return arithmetic(offset, text(start.nextSibling), number(expr.lastChild), "cpp");
  }

  function call(expr: SyntaxNode) {
    const fn = expr.firstChild;
    if (!fn) return;
    const args = parts(expr.getChild("ArgumentList"));
    if (fn.name === "FieldExpression" && fn.firstChild && fn.lastChild) {
      const label = text(fn.firstChild);
      const fact = facts.get(label);
      const items = fact?.items;
      if (!fact || !items) return;
      const method = text(fn.lastChild);
      switch (method) {
        case "push_back": case "emplace_back": items.push(number(args[0])); break;
        case "push_front": case "emplace_front": items.unshift(number(args[0])); break;
        case "pop_back": items.pop(); break;
        case "pop_front": items.shift(); break;
        case "clear": items.length = 0; break;
        case "insert": case "erase": {
          const at = args[0] && iterator(args[0], label, items.length);
          if (at === undefined || at < 0 || at > items.length) { fact.items = undefined; return; }
          if (method === "insert" && args.length === 2 && args[1].name !== "InitializerList") items.splice(at, 0, number(args[1]));
          else if (method === "erase" && args.length === 1) items.splice(at, 1);
          else if (method === "erase" && args.length === 2) {
            const end = iterator(args[1], label, items.length);
            if (end !== undefined && end >= at && end <= items.length) items.splice(at, end - at);
            else fact.items = undefined;
          }
          else fact.items = undefined;
          break;
        }
        case "resize": case "assign": {
          const size = number(args[0]);
          if (size === undefined || size < 0 || size > maxSlots) { fact.items = undefined; return; }
          const start = method === "assign" ? 0 : items.length;
          const fill = number(args[1]);
          items.length = size;
          items.fill(fill, start);
          break;
        }
        case "reserve": case "size": case "empty": case "front": case "back": case "at": return;
        default: fact.items = undefined;
      }
      if (items.length > maxSlots) fact.items = undefined;
      return;
    }
    const algorithm = name(fn);
    if (algorithm === "swap" && args.length === 2) {
      const [a, b] = args;
      if (a.name === "Identifier" && b.name === "Identifier") {
        const left = facts.get(text(a)), right = facts.get(text(b));
        if (left && right) {
          [left.value, right.value] = [right.value, left.value];
          [left.items, right.items] = [right.items, left.items];
          return;
        }
      }
      if (a.name === "SubscriptExpression" && b.name === "SubscriptExpression" && a.firstChild && b.firstChild) {
        const left = facts.get(text(a.firstChild))?.items, right = facts.get(text(b.firstChild))?.items;
        const i = number(a.getChild("[")?.nextSibling), j = number(b.getChild("[")?.nextSibling);
        if (left && right && i !== undefined && j !== undefined && i >= 0 && j >= 0 && i < left.length && j < right.length) {
          [left[i], right[j]] = [right[j], left[i]];
          return;
        }
      }
    }
    if ((algorithm === "reverse" || algorithm === "sort") && args.length === 2) {
      const label = name(args[0]).match(/^(\w+)\.begin\(\)$/)?.[1];
      const items = label && facts.get(label)?.items;
      if (items && name(args[1]) === label + ".end()") {
        if (algorithm === "reverse") items.reverse();
        else if (items.every(i => i !== undefined)) items.sort((a, b) => a - b);
        else items.fill(undefined);
        return;
      }
    }
    // A call may pass a tracked argument by non-const reference.
    for (const arg of args) invalidate(arg);
  }

  function invalidate(root: SyntaxNode) {
    root.cursor().iterate(ref => {
      if (ref.name !== "Identifier") return;
      const fact = facts.get(text(ref.node));
      if (fact) { fact.value = undefined; fact.items = undefined; }
    });
  }

  function expression(expr: SyntaxNode) {
    if (expr.name === "CallExpression") return call(expr);
    if (expr.name !== "AssignmentExpression" && expr.name !== "UpdateExpression") return invalidate(expr);
    const op = expr.getChild("UpdateOp");
    const target = expr.firstChild?.name === "UpdateOp" ? expr.lastChild : expr.firstChild;
    if (!target) return;
    const indexed = target.name === "SubscriptExpression" && target.firstChild;
    const fact = facts.get(text(indexed || target));
    if (!fact) return;
    const key = indexed ? number(target.getChild("[")?.nextSibling) : undefined;
    const previous = key === undefined ? fact.value : fact.items?.[key];
    const rhs = expr.name === "UpdateExpression" ? 1 : number(expr.lastChild);
    const value = op ? arithmetic(previous, text(op).slice(0, -1), rhs, "cpp") : rhs;
    if (indexed) {
      if (!fact.items) return;
      if (key === undefined) fact.items.fill(undefined);
      else if (key >= 0 && key < fact.items.length) fact.items[key] = value;
    } else if (expr.lastChild?.name === "InitializerList") {
      const values = parts(expr.lastChild);
      fact.items = values.length <= maxSlots ? values.map(number) : undefined;
    } else if (expr.lastChild?.name === "Identifier" && !op) {
      const source = facts.get(text(expr.lastChild));
      fact.items = source?.items?.slice();
      fact.value = source?.value;
    } else {
      fact.value = value;
      fact.items = undefined;
    }
  }

  const scopes: SyntaxNode[] = [];
  for (let p: SyntaxNode | null = node; p; p = p.parent) {
    if (p.name === "CompoundStatement" || p.name === "Program" || p.name === "FunctionDefinition") scopes.push(p);
  }
  if (state.doc.length <= 256 * 1024) for (const scope of scopes.reverse()) {
    if (scope.name === "FunctionDefinition") {
      const params = scope.getChild("FunctionDeclarator")?.getChild("ParameterList");
      if (params) invalidate(params);
      continue;
    }
    for (let stmt = scope.firstChild; stmt && stmt.to <= pos; stmt = stmt.nextSibling) {
      if (stmt.name === "Declaration") declare(stmt);
      else if (stmt.name === "FunctionDefinition") bracedSequence(stmt);
      else if (stmt.name === "ExpressionStatement" && stmt.firstChild) expression(stmt.firstChild);
      else if (stmt.name.endsWith("Statement")) invalidate(stmt);
    }
  }
  return { facts, number };
}
