import { ifNotIn, insertCompletionText, pickedCompletion, type Completion, type CompletionContext, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { pythonAnalysis } from "../analysis/python";
import { pythonImportBindings, pythonStatements } from "../analysis/python/symbols";
import { diagnosticOptions } from "../diagnosticOptions";
import { completionWeights, cppCompletionCatalog, pythonCompletionCatalog } from "./catalog";

type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];
type ImportEdit = { from: number; insert: string };

const { library: cppLibrary, umbrellaHeader, headers, directives } = cppCompletionCatalog;
const cppHeaders = [...new Set([...headers.common, ...Object.keys(cppLibrary), ...headers.other])];
const cppSymbols = Object.entries(cppLibrary).flatMap(([header, names]) => names.map(([label, type]) => ({ label, type, header })));
const cppLiteralNodes = ["LineComment", "BlockComment", "String", "RawString", "CharLiteral"];
const cppExcluded = [...cppLiteralNodes, "PreprocDirective"];

const { common: commonModules, other: otherModules } = pythonCompletionCatalog.modules;
const pythonLibrary = new Map(Object.entries({ ...commonModules, ...otherModules }));
const pythonMembers = new Map(Object.entries(pythonCompletionCatalog.members));
const pythonModuleNames = [...pythonLibrary.keys()].map((label) => [label, "namespace"] as const);
const commonModuleNames = Object.keys(commonModules);
const pythonExcluded = ["Comment", "String", "FormatString"];

function contestBoost(rank: number) {
  return rank < 0 ? 0 : Math.max(1, completionWeights.imports.rankedBonus - rank);
}

function ancestor(node: SyntaxNode, name: string): SyntaxNode | null {
  for (let current: SyntaxNode | null = node; current; current = current.parent) {
    if (current.name === name) return current;
  }
  return null;
}

const cppDirectiveOptions: Completion[] = [...directives.withArgument, ...directives.standalone].map((label, index) => ({
  label,
  displayLabel: `#${label}`,
  type: "keyword",
  apply: index < directives.withArgument.length ? `${label} ` : label,
  boost: contestBoost(index),
}));

export function cppDirectiveCompletions({ state, pos }: CompletionContext): CompletionResult | null {
  const line = state.doc.lineAt(pos);
  const prefix = /^[\t ]*#[\t ]*([A-Za-z_]*)$/.exec(state.sliceDoc(line.from, pos));
  if (!prefix) return null;

  const node = ensureSyntaxTree(state, pos, 8)?.resolveInner(pos, -1);
  if (!node || cppLiteralNodes.some((name) => ancestor(node, name))) return null;
  const directive = ancestor(node, "PreprocDirective");
  if (directive && directive.from < line.from) return null;

  const tail = /^[A-Za-z_]*/.exec(state.sliceDoc(pos, line.to))?.[0] ?? "";
  return {
    from: pos - prefix[1].length,
    to: pos + tail.length,
    options: cppDirectiveOptions,
    validFor: /^[A-Za-z_]*$/,
    getMatch: (_option, matched) => matched?.map((offset) => offset + 1) ?? [],
  };
}

function nextLine(state: EditorState, node: SyntaxNode) {
  const lastCharacter = Math.max(node.from, node.to - 1);
  return Math.min(state.doc.lineAt(lastCharacter).to + 1, state.doc.length);
}

function withImport(
  option: Omit<Completion, "apply">,
  resolve: (state: EditorState, from: number) => { text: string; importEdit?: ImportEdit },
): Completion {
  return {
    ...option,
    apply(view, completion, from, to) {
      const { state } = view;
      const { text, importEdit } = resolve(state, from);
      const insertion = { ...insertCompletionText(state, text, from, to), annotations: pickedCompletion.of(completion) };
      // Combining both edits in one transaction keeps completion and undo atomic.
      if (importEdit) view.dispatch({ changes: importEdit }, insertion);
      else view.dispatch(insertion);
    },
  };
}

function cppHeaderCompletion(context: CompletionContext, directive: SyntaxNode) {
  const keyword = directive.getChild("#include");
  if (!keyword || context.pos < keyword.to) return null;
  const { state, pos } = context;
  const line = state.doc.lineAt(pos);
  if (keyword.to < line.from) return null;

  const match = /^[\t ]*([<"]?)([\w./+-]*)$/.exec(state.sliceDoc(keyword.to, pos));
  if (!match) return null;
  const [, opener, prefix] = match;
  const tail = /^[\w./+-]*/.exec(state.sliceDoc(pos, line.to))?.[0] ?? "";
  const to = pos + tail.length;
  const closer = opener === '"' ? '"' : ">";
  const hasCloser = state.sliceDoc(to, to + 1) === closer;

  return {
    from: pos - prefix.length,
    to,
    validFor: opener ? /^[\w./+-]*$/ : undefined,
    options: cppHeaders.map((label) => ({
      label,
      type: "header",
      boost: contestBoost(headers.common.indexOf(label)),
      apply: opener ? label + (hasCloser ? "" : closer) : `${keyword.to === pos - prefix.length ? " " : ""}<${label}>`,
    })),
  };
}

function cppImportEdit(state: EditorState, from: number, header: string): ImportEdit | undefined {
  let at = 0;
  let depth = 0;
  let preamble = true;
  for (let node = syntaxTree(state).topNode.firstChild; node && node.to <= from; node = node.nextSibling) {
    if (node.name === "LineComment" || node.name === "BlockComment") {
      if (preamble && depth === 0 && nextLine(state, node) <= from) at = nextLine(state, node);
      continue;
    }
    if (node.name !== "PreprocDirective") {
      preamble = false;
      continue;
    }

    const directive = node.firstChild?.name;
    if (directive === "#if" || directive === "#ifdef" || directive === "#ifndef") depth++;
    if (directive === "#endif") depth = Math.max(0, depth - 1);
    if (depth !== 0) continue;

    const included = node.getChild("SystemLibString");
    if (included) {
      const name = state.sliceDoc(included.from + 1, included.to - 1);
      if (name === header || name === umbrellaHeader) return undefined;
    }
    if (preamble && nextLine(state, node) <= from) at = nextLine(state, node);
  }
  return { from: at, insert: `#include <${header}>\n` };
}

function cppPrefix(state: EditorState) {
  return state.field(diagnosticOptions, false)?.environment?.cppPrefix ?? "";
}

export function cppStdVisible(state: EditorState, from: number, label: string) {
  if (/^using namespace std;$/m.test(cppPrefix(state))) return true;
  const tree = ensureSyntaxTree(state, from, 8) ?? syntaxTree(state);
  // Only declarations preceding the cursor in this block or an enclosing
  // block can affect lookup. Never descend into completed sibling functions.
  for (let scope: SyntaxNode | null = tree.resolveInner(from, 1); scope; scope = scope.parent) {
    if (scope.name !== "Program" && scope.name !== "CompoundStatement") continue;
    if (scope.parent?.name === "NamespaceDefinition" && scope.parent.parent?.name === "Program") {
      const id = scope.parent.getChild("Identifier");
      if (id && state.sliceDoc(id.from, id.to) === "std") return true;
    }
    for (const using of scope.getChildren("UsingDeclaration")) {
      if (using.to > from) break;
      if (state.sliceDoc(using.to - 1, using.to) !== ";") continue;
      const namespace = using.getChild("namespace");
      for (let target = using.firstChild; target; target = target.nextSibling) {
        if (target.name !== "Identifier" && target.name !== "ScopedIdentifier") continue;
        const imported = state.sliceDoc(target.from, target.to)
          .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "").replace(/\s/g, "").replace(/^::/, "");
        if (imported === (namespace ? "std" : "std::" + label)) return true;
      }
    }
  }
  return false;
}

const cppSymbolCompletion = ifNotIn(cppExcluded, (context) => {
  const { state, pos } = context;
  const word = context.matchBefore(/[\w]+/);
  const from = word?.from ?? pos;
  const line = state.doc.lineAt(from);
  const before = state.sliceDoc(line.from, from);
  if (/(?:\.|->)\s*$/.test(before)) return null;
  const qualifier = /(?:\b[A-Za-z_]\w*\s*::\s*)+$|::\s*$/.exec(before)?.[0].replace(/\s/g, "");
  if (qualifier && qualifier !== "std::") return null;
  if (!qualifier && !word && !context.explicit) return null;

  const tail = /^\w*/.exec(state.sliceDoc(pos, line.to))?.[0] ?? "";
  return {
    from,
    to: pos + tail.length,
    validFor: /^\w*$/,
    options: cppSymbols.map(({ label, type, header }) => withImport({
      label, type, detail: `std · <${header}>`, boost: contestBoost(cppCompletionCatalog.commonSymbols.indexOf(label)),
    }, (currentState, at) => {
      const visible = qualifier || cppStdVisible(currentState, at, label);
      return {
        text: visible ? label : `std::${label}`,
        importEdit: cppPrefix(currentState).includes(`#include <${header}>`) ? undefined : cppImportEdit(currentState, at, header),
      };
    })),
  };
});

export const cppImportCompletions: CompletionSource = (context) => {
  const tree = ensureSyntaxTree(context.state, context.pos, 8);
  if (!tree) return null;
  const directive = ancestor(tree.resolveInner(context.pos, -1), "PreprocDirective");
  return directive ? cppHeaderCompletion(context, directive) : cppSymbolCompletion(context);
};

function pythonImportCompletion(context: CompletionContext, statement: SyntaxNode) {
  const { state, pos } = context;
  const head = statement.firstChild;
  if (!head) return null;
  const keyword = statement.getChild("import");
  const fromImport = head.name === "from" && keyword && keyword.to <= pos;
  let start = fromImport ? keyword.to : head.to;
  if (pos <= start) return null;
  const module = fromImport ? state.sliceDoc(head.to, keyword.from).trim() : undefined;
  const names = module === undefined ? pythonModuleNames : pythonLibrary.get(module);
  if (!names) return null;

  for (let node = statement.firstChild; node && node.to <= pos; node = node.nextSibling) {
    if (node.from >= start && (node.name === "," || node.name === "(" || node.name === "Comment")) start = node.to;
  }
  const match = /^\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\.?|)$/.exec(state.sliceDoc(start, pos));
  if (!match) return null;
  const prefixStart = pos - match[1].length;
  const line = state.doc.lineAt(pos);
  const tail = (fromImport ? /^\w*/ : /^[\w.]*/).exec(state.sliceDoc(pos, line.to))?.[0] ?? "";

  return {
    from: prefixStart,
    to: pos + tail.length,
    validFor: fromImport ? /^\w*$/ : /^[\w.]*$/,
    options: names.map(([label, type], index) => ({
      label, type, detail: module,
      boost: completionWeights.imports.pythonImportStatement + contestBoost(module === undefined ? commonModuleNames.indexOf(label) : index),
    })),
  };
}

export function pythonModuleMembers(path: string) {
  const names = pythonLibrary.get(path) ?? pythonMembers.get(path);
  return names?.map(([label, type], index) => ({ label, type, detail: path, boost: contestBoost(index) }));
}

function isPythonDocstring(statement: SyntaxNode) {
  if (statement.name !== "ExpressionStatement") return false;
  let expression = statement.firstChild;
  while (expression?.name === "ParenthesizedExpression") {
    expression = expression.getChild("String") ?? expression.getChild("ContinuedString") ?? expression.getChild("ParenthesizedExpression");
  }
  return expression?.name === "String" || expression?.name === "ContinuedString";
}

function pythonImportEdit(state: EditorState, from: number, module: string, name: string) {
  let at = 0;
  let inline = false;
  let firstStatement = true;
  let preamble = true;
  let moduleBinding: string | undefined;

  for (const node of pythonStatements(syntaxTree(state).topNode)) {
    if (node.to > from) break;
    const isComment = node.name === "Comment";
    const isDocstring = firstStatement && isPythonDocstring(node);
    if (preamble && (isComment || isDocstring || node.name === "ImportStatement")) {
      const end = nextLine(state, node);
      inline = end > from;
      at = inline ? node.to : end;
    } else {
      preamble = false;
    }
    if (!isComment) firstStatement = false;
    const imported = pythonImportBindings(state, node);
    if (!imported) continue;
    if (imported.module !== undefined) {
      if (imported.module !== module) continue;
      const binding = imported.names.get(name) ?? (imported.names.has("*") ? name : undefined);
      if (binding) return { text: binding };
    } else {
      moduleBinding = imported.names.get(module) ?? moduleBinding;
    }
  }
  if (moduleBinding) return { text: `${moduleBinding}.${name}` };
  const statement = `from ${module} import ${name}`;
  return { text: name, importEdit: { from: at, insert: inline ? `; ${statement}` : `${statement}\n` } };
}

const pythonSymbols = [...pythonLibrary].flatMap(([module, names]) => names.map(([label, type]) =>
  withImport({ label, type, detail: module,
    boost: contestBoost(pythonCompletionCatalog.commonSymbols.indexOf(label)) + completionWeights.imports.pythonAutoImport },
    (state, at) => pythonImportEdit(state, at, module, label))));

const pythonCodeCompletion = ifNotIn([...pythonExcluded, "PropertyName"], (context) => {
  const word = context.matchBefore(/[A-Za-z_]\w*/);
  if (!word) return null;
  const line = context.state.doc.lineAt(context.pos);
  if (/\.\s*$/.test(context.state.sliceDoc(line.from, word.from))) return null;
  const tail = /^\w*/.exec(context.state.sliceDoc(context.pos, line.to))?.[0] ?? "";
  const bindings = pythonAnalysis(context)?.bindings;
  const options = pythonSymbols.filter(({ label }) => !bindings?.has(label));
  return { from: word.from, to: context.pos + tail.length, validFor: /^\w*$/, options };
});

export const pythonImportCompletions: CompletionSource = ifNotIn(pythonExcluded, (context) => {
  const tree = ensureSyntaxTree(context.state, context.pos, 8);
  if (!tree) return null;
  const node = tree.resolveInner(context.pos, -1);
  const statement = ancestor(node, "ImportStatement");
  if (statement) return pythonImportCompletion(context, statement);
  return pythonCodeCompletion(context);
});
