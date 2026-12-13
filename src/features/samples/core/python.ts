import { pythonLanguage } from "@codemirror/lang-python";
import { EditorState, type ChangeSpec } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import {
  annotation, definition, functionSymbol, hasDecorator, parameters, pythonStatements, textOf,
} from "../../../shared/editor/analysis/python/symbols";
import { pythonCompletionCatalog } from "../../../shared/editor/completion/catalog";
import { qualified, type CoreEntry, type CoreParameter } from "./entry";

const { common, other } = pythonCompletionCatalog.modules;
const standardImports = Object.fromEntries(Object.entries({ ...common, ...other }).map(([module, symbols]) =>
  [module, symbols.map(([name]) => name)]));

// Use the same module names as editor completion, plus common judge helpers.
const coreImports: Record<string, string[]> = {
  ...standardImports,
  collections: [...standardImports.collections, "OrderedDict", "ChainMap"],
  itertools: [...standardImports.itertools, "pairwise", "cycle", "zip_longest", "starmap", "tee"],
  functools: [...standardImports.functools, "partial", "cached_property"],
  math: [...standardImports.math, "pi", "log", "log10", "exp", "hypot", "dist", "isclose", "isinf", "degrees", "atan2"],
  heapq: [...standardImports.heapq, "merge"],
  typing: ["Any", "Callable", "DefaultDict", "Deque", "Dict", "FrozenSet", "Generator", "List", "Literal",
    "NamedTuple", "Optional", "Set", "Tuple", "Type", "TypeVar", "Union"],
  string: ["ascii_letters", "ascii_lowercase", "ascii_uppercase", "digits"],
  re: [],
  copy: ["deepcopy"],
  statistics: ["mean", "median"],
};

export const pythonImports = JSON.stringify(coreImports);
export const pythonBuiltins: ReadonlySet<string> = new Set(Object.entries(coreImports)
  .flatMap(([module, members]) => module.includes(".") ? members : [module, ...members]));

interface Candidate {
  entry: CoreEntry;
  fn: SyntaxNode;
  receiver?: string;
  positional: number;
}

function analyze(source: string) {
  const state = EditorState.create({ doc: source });
  const root = pythonLanguage.parser.parse(state.doc.toString()).topNode;
  const found = new Map<string, Candidate>();
  function collect(scope: SyntaxNode, owner?: string) {
    for (const statement of pythonStatements(scope)) {
      const fn = definition(statement);
      const id = fn.getChild("VariableName");
      const body = fn.getChild("Body");
      if (!id || !body) continue;
      const name = textOf(state, id);
      if (!owner && fn.name === "ClassDefinition") collect(body, name);
      if (fn.name !== "FunctionDefinition" || (owner && name.startsWith("__"))) continue;
      const signature = functionSymbol(state, fn, !!owner).signature;
      if (!signature || !signature.params.getChild(")")) continue;
      const first = Array.from(pythonStatements(body)).find((node) =>
        node.name !== ":" && node.name !== "Comment" && node.firstChild?.name !== "String" && !node.type.isError);
      if (!first) continue;

      const params: CoreParameter[] = [];
      // Lezer leaves the positional-only separator between two direct tokens.
      const list = signature.params;
      const slash = list.getChildren(",").find((comma) =>
        state.sliceDoc(comma.to, comma.nextSibling?.from).trim() === "/")?.from ?? -1;
      const star = list.getChild("*")?.from ?? Infinity;
      let positional = 0;
      const ids = Array.from(parameters(fn));
      const receiver = signature.bound ? ids.shift() : undefined;
      for (const param of ids) {
        if (param.prevSibling?.name === "*" || param.prevSibling?.name === "**") continue;
        const hint = annotation(state, param.nextSibling)?.detail?.replace(/\s*\n\s*/g, " ");
        const next = param.nextSibling?.name === "TypeDef" ? param.nextSibling.nextSibling : param.nextSibling;
        const optional = next?.name === "AssignOp" && param.from > slash;
        if (!optional && param.from < star) positional++;
        params.push({ name: textOf(state, param), type: hint, ...(optional && { optional: true }) });
      }
      const line = state.doc.lineAt(first.from).number;
      const entry = { name, owner, parameters: params, called: false, line };
      found.set(qualified(name, owner), { entry, fn, positional, receiver: receiver && textOf(state, receiver) });
    }
  }
  collect(root);
  return { state, root, found };
}

function callName(state: EditorState, call: SyntaxNode, caller?: Candidate) {
  const callee = call.firstChild;
  if (callee?.name === "VariableName") return textOf(state, callee);
  const member = callee?.getChild("PropertyName");
  const object = callee?.firstChild;
  if (!member || !object) return;
  const target = object.name === "CallExpression" ? object.firstChild : object;
  if (target?.name !== "VariableName") return;
  const receiver = textOf(state, target);
  return qualified(textOf(state, member), receiver === caller?.receiver ? caller.entry.owner : receiver);
}

export function pythonEntries(source: string): CoreEntry[] {
  const { state, found } = analyze(source);
  for (const candidate of found.values()) {
    const { entry, fn } = candidate;
    fn.getChild("Body")!.cursor().iterate((node) => {
      if (node.name !== "CallExpression") return;
      const name = callName(state, node.node, candidate);
      const called = name && found.get(name)?.entry;
      if (called && called !== entry) called.called = true;
    });
  }
  return Array.from(found.values(), ({ entry }) => entry);
}

// Ignore old sample drivers without shifting source lines or rewriting annotations.
function draft(state: EditorState, root: SyntaxNode, entry: CoreEntry) {
  const changes: ChangeSpec[] = [];
  for (const statement of pythonStatements(root)) {
    const item = definition(statement);
    if (item.name === "FunctionDefinition" || item.name === "ClassDefinition") continue;
    let skip = item.name === "ExpressionStatement" && item.firstChild?.name === "CallExpression"
      || item.name === "IfStatement" && textOf(state, item).split(":")[0].includes("__name__");
    item.cursor().iterate((node) => {
      if (skip) return false;
      if (node.name === "CallExpression") {
        const name = callName(state, node.node);
        if (name === "input" || name === qualified(entry.name, entry.owner)) skip = true;
      }
    });
    if (skip) {
      const lines = "\n".repeat(textOf(state, statement).split("\n").length - 1);
      changes.push({ from: statement.from, to: statement.to, insert: "pass" + lines });
    }
  }
  return state.changes(changes).apply(state.doc).toString();
}

export function pythonSource(source: string, entry: CoreEntry, marker: string): string {
  const { state, root, found } = analyze(source);
  const { fn, positional } = found.get(qualified(entry.name, entry.owner))!;
  const instance = entry.owner && !hasDecorator(state, fn, "staticmethod") && !hasDecorator(state, fn, "classmethod");
  const target = qualified(entry.name, instance ? `${entry.owner}()` : entry.owner);
  const keywords = entry.parameters.slice(positional).map(({ name }) => name);
  // An empty object represents an omitted default. JSON null is a real None argument.
  const args = keywords.length
    ? `*__args__[:${positional}], **{k:v for k,v in zip(${JSON.stringify(keywords)}, __args__[${positional}:]) if v != {}}`
    : "*__args__";
  const call = `${target}(${args})`;
  const result = fn.getChild("async") ? `__import__("asyncio").run(${call})` : call;
  return `${draft(state, root, entry)}
import json as __json__, sys as __sys__
__args__ = __json__.load(__sys__.stdin)
__result__ = ${result}
__value__ = __json__.dumps(__result__, ensure_ascii=False, separators=(',', ':'))
__sys__.stdout.write(${JSON.stringify("\n" + marker)} + __value__)
`;
}
