import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

type Language = "cpp" | "python";

function checked(n: number, language: Language) {
  if (!Number.isSafeInteger(n)) return;
  if (language === "cpp" && (n < -2147483648 || n > 2147483647)) return;
  return n;
}

export function arithmetic(left: unknown, op: string, right: unknown, language: Language) {
  if (typeof left !== "number" || typeof right !== "number") return;
  switch (op) {
    case "+": return checked(left + right, language);
    case "-": return checked(left - right, language);
    case "*": return checked(left * right, language);
    case "/": return language === "cpp" && right ? checked(Math.trunc(left / right), language) : undefined;
    case "//": return right ? checked(Math.floor(left / right), language) : undefined;
    case "%": {
      if (!right) return;
      const rem = left % right;
      return language === "python" && rem && Math.sign(rem) !== Math.sign(right) ? rem + right : rem;
    }
    case "**": return right >= 0 && right <= 53 ? checked(left ** right, language) : undefined;
    case "<<": case ">>":
      if (right < 0 || right >= 31 || left < 0) return;
      return checked(op === "<<" ? left * 2 ** right : Math.floor(left / 2 ** right), language);
    case "&": case "|": case "^":
      if ((left | 0) !== left || (right | 0) !== right) return;
      return op === "&" ? left & right : op === "|" ? left | right : left ^ right;
  }
}

// Let the language parser determine precedence. Never evaluate source text as JS.
export function integerExpression(state: EditorState, node: SyntaxNode, language: Language,
  lookup: (node: SyntaxNode) => unknown, depth = 0): number | undefined {
  if (depth > 32) return;
  const read = (child: SyntaxNode) => integerExpression(state, child, language, lookup, depth + 1);
  const first = node.firstChild, last = node.lastChild;
  switch (node.name) {
    case "Number": {
      let raw = state.sliceDoc(node.from, node.to);
      if (language === "cpp") {
        raw = raw.replace(/'/g, "").replace(/[lL]+$/, "");
        if (/^0[0-7]+$/.test(raw)) raw = "0o" + raw;
      } else raw = raw.replace(/_/g, "");
      if (/^(?:\d+|0x[\da-f]+|0b[01]+|0o[0-7]+)$/i.test(raw)) return checked(Number(raw), language);
      return;
    }
    case "ParenthesizedExpression":
      return first?.nextSibling && last?.name === ")" ? read(first.nextSibling) : undefined;
    case "UnaryExpression": {
      if (!first || !last || first.to > last.from) return;
      const op = state.sliceDoc(first.from, first.to);
      if (op === "+" || op === "-") return arithmetic(0, op, read(last), language);
      return;
    }
    case "BinaryExpression":
      if (!first || !last || first.to >= last.from) return;
      return arithmetic(read(first), state.sliceDoc(first.to, last.from).trim(), read(last), language);
    default: {
      const value = lookup(node);
      return typeof value === "number" ? checked(value, language) : undefined;
    }
  }
}
