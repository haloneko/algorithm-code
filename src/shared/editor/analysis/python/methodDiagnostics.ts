import { ensureSyntaxTree } from "@codemirror/language";
import type { Diagnostic } from "@codemirror/lint";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { fallbackLocale, t, type Locale } from "../../../../i18n";
import { pythonCompletionCatalog } from "../../completion/catalog";
import { pythonStatements, textOf, type PythonType } from "./symbols";
import { containerResult, indexedValue, lengthValue, literalValue, updateContainer } from "./containers";

// Only use types whose completion list covers all public methods. A partial
// completion list (e.g. bytes) cannot prove that a method is missing.
const methods = new Map<string, ReadonlySet<string>>();
for (const name of ["list", "tuple", "dict", "set", "str"] as const) {
  methods.set(name, new Set(pythonCompletionCatalog.methods[name]));
}

function placeholderList(state: EditorState, node: SyntaxNode) {
  if (node.name === "BinaryExpression" && node.firstChild?.nextSibling?.name === "ArithOp" &&
      textOf(state, node.firstChild.nextSibling) === "*" && node.lastChild) {
    node = node.firstChild.name === "ArrayExpression" ? node.firstChild : node.lastChild;
  }
  if (node.name === "ArrayComprehensionExpression") return node.firstChild?.nextSibling?.name === "None";
  if (node.name !== "ArrayExpression") return false;
  const elements = node.getChildren("Expression");
  return elements.length > 0 && elements.every(element => element.name === "None");
}

export function analyzePythonMethods(state: EditorState, locale: Locale = fallbackLocale) {
  const results: Diagnostic[] = [];
  const listValues = new Map<number, number>();
  const listWrites = new Map<number, number>();
  const analysis = { diagnostics: results, listValues, listWrites };
  if (state.doc.length > 256 * 1024) return analysis;
  const tree = ensureSyntaxTree(state, state.doc.length, 8);
  if (!tree) return analysis;

  // Carry only list origins into control-flow bodies, never into a new function or class.
  const origins = new Map<number, { placeholders: Set<string>; annotated: Set<string> }>();
  function checkBlock(block: SyntaxNode) {
    const bindings = new Map<string, PythonType>();
    const inherited = origins.get(block.from);
    const annotated = new Set(inherited?.annotated);
    const placeholders = new Set(inherited?.placeholders);
    const inferredLists = new Set<string>();
    for (const param of block.parent?.getChild("ParamList")?.getChildren("VariableName") ?? []) {
      if (param.nextSibling?.name === "TypeDef") annotated.add(textOf(state, param));
    }
    function typeOf(value: SyntaxNode): PythonType | undefined {
      if (value.name === "VariableName") return bindings.get(textOf(state, value));
      if (value.name === "MemberExpression" && value.firstChild && value.lastChild?.name === "]") {
        const receiver = typeOf(value.firstChild);
        return receiver && indexedValue(value, receiver, typeOf);
      }
      if (value.name === "CallExpression" && value.firstChild && textOf(state, value.firstChild) === "len" &&
          !bindings.has("len")) return lengthValue(value, typeOf);
      if (value.name === "CallExpression") return containerResult(state, value, typeOf);
      return literalValue(state, value, typeOf);
    }

    for (const statement of pythonStatements(block)) {
      if (results.length >= 64) return;
      if (statement.name === "Comment" || statement.name === ":") continue;
      // Keep inference local to straight-line code. Branches, loops and nested
      // definitions can rebind names or introduce new scopes.
      if (!["AssignStatement", "UpdateStatement", "DeleteStatement", "ExpressionStatement", "ReturnStatement", "AssertStatement"].includes(statement.name)) {
        if (["ForStatement", "WhileStatement", "IfStatement", "TryStatement", "WithStatement"].includes(statement.name)) {
          const names = new Set(placeholders);
          if (statement.name === "ForStatement") {
            for (let part = statement.firstChild; part && part.name !== "in"; part = part.nextSibling) {
              if (part.name === "VariableName") names.delete(textOf(state, part));
            }
          }
          for (const body of statement.getChildren("Body")) {
            origins.set(body.from, { placeholders: names, annotated: new Set(annotated) });
          }
        }
        bindings.clear();
        continue;
      }
      statement.cursor().iterate((ref) => {
        if (ref.name === "LambdaExpression") return false;
        // A generator passed directly to a function has no comprehension node.
        if (ref.name.includes("Comprehension") || (ref.name === "ArgList" && ref.node.getChild("for"))) {
          if (textOf(state, ref.node).includes(":=")) bindings.clear();
          return false;
        }
        if (ref.name === "NamedExpression") bindings.clear();
        if (ref.name !== "CallExpression" || results.length >= 64) return;
        const call = ref.node;
        const member = call.firstChild;
        if (member?.name !== "MemberExpression" || !call.getChild("ArgList")?.getChild(")")) return;
        const property = member.getChild("PropertyName");
        if (!property || !member.firstChild) return;
        const type = typeOf(member.firstChild)?.typeName;
        const available = type && methods.get(type);
        if (!available) return;
        const name = textOf(state, property);
        // An unannotated list may grow heterogeneous. Only relax the value
        // argument itself, never an insert index or an expression inside it.
        if (type === "list" && (name === "append" || name === "insert") &&
            member.firstChild.name === "VariableName" && inferredLists.has(textOf(state, member.firstChild))) {
          const args = call.getChild("ArgList")?.getChildren("Expression");
          if (args?.length === (name === "append" ? 1 : 2)) {
            const value = args[args.length - 1];
            listValues.set(value.from, value.to);
          }
        }
        if (name.startsWith("_") || available.has(name)) return;
        results.push({
          from: property.from, to: property.to, severity: "error", source: "Python · AttributeError",
          message: t("pyMissingMethod", { arg1: type, arg2: name }, locale),
        });
      });

      const updated = updateContainer(state, statement, typeOf);
      if (statement.name === "DeleteStatement") {
        const deleted = statement.getChild("del")?.nextSibling;
        if (deleted?.name === "VariableName") {
          bindings.delete(textOf(state, deleted));
          placeholders.delete(textOf(state, deleted));
        }
        continue;
      }
      if (statement.name !== "AssignStatement" && statement.name !== "UpdateStatement") continue;
      const target = statement.firstChild;
      if (statement.name === "UpdateStatement") {
        if (target?.name === "VariableName") {
          const name = textOf(state, target);
          if (updated) bindings.set(name, updated);
          else bindings.delete(name);
        }
        continue;
      }
      const op = statement.getChild("AssignOp");
      const value = op?.nextSibling;
      if (target?.name === "VariableName" && target.nextSibling?.name === "TypeDef") {
        const name = textOf(state, target);
        annotated.add(name);
        placeholders.delete(name);
        inferredLists.delete(name);
        if (!op) continue;
      }
      if (target?.name === "MemberExpression" && target.nextSibling?.name === "AssignOp") {
        if (target.firstChild?.name === "VariableName" && target.lastChild?.name === "]" &&
            !target.getChild(":") && !target.getChild(",") && placeholders.has(textOf(state, target.firstChild))) {
          listWrites.set(target.from, target.to);
        }
        if (!value?.nextSibling) continue;
      }
      if (target?.name !== "VariableName" || !value || value.nextSibling || statement.getChild(",")) {
        for (let part = target; part && part.name !== "AssignOp"; part = part.nextSibling) {
          if (part.name === "VariableName") placeholders.delete(textOf(state, part));
        }
        bindings.clear();
        continue;
      }
      const type = updated ?? typeOf(value);
      const name = textOf(state, target);
      if (!annotated.has(name) && (placeholderList(state, value) ||
          (value.name === "VariableName" && placeholders.has(textOf(state, value))))) {
        placeholders.add(name);
      } else {
        placeholders.delete(name);
      }
      if (!annotated.has(name) && (value.name === "ArrayExpression" || value.name === "ArrayComprehensionExpression" ||
          (value.name === "VariableName" && inferredLists.has(textOf(state, value))))) {
        inferredLists.add(name);
      } else {
        inferredLists.delete(name);
      }
      if (type?.typeName) bindings.set(name, type);
      else bindings.delete(name);
    }
  }

  tree.iterate({ enter(node) {
    if (results.length >= 64) return false;
    if (node.type.isTop || node.name === "Body") checkBlock(node.node);
  } });
  return analysis;
}
