import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Completion, CompletionContext, CompletionResult, CompletionSource } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { diagnosticOptions } from "../../diagnosticOptions";
import { cppCompletionCatalog } from "../../completion/catalog";
import type { CallSignature } from "../signatureHelp";
import { cppCallAnchor } from "./calls";

interface Point { line: number; character: number }
interface Item {
  label: string;
  filterText?: string;
  insertText?: string;
  detail?: string;
  kind?: number;
  sortText?: string;
  textEdit?: { newText: string; range: { start: Point; end: Point } };
}

interface Signatures {
  activeSignature?: number;
  activeParameter?: number;
  signatures: {
    label: string;
    parameters?: { label: string | [number, number] }[];
    activeParameter?: number;
  }[];
}

const kinds: Record<number, string> = {
  2: "method", 3: "function", 4: "function", 5: "property", 6: "variable", 7: "class",
  8: "interface", 9: "namespace", 10: "property", 13: "enum", 14: "keyword", 20: "constant",
  21: "constant", 22: "type", 24: "operator", 25: "type",
};

export function canUseClangd(state: EditorState) {
  return isTauri() && state.doc.length <= 256 * 1024;
}

async function request<T>(state: EditorState, pos: number, kind: "completion" | "signatureHelp") {
  const prefix = state.field(diagnosticOptions, false)?.environment?.cppPrefix ?? "";
  const line = state.doc.lineAt(pos);
  const position = {
    line: line.number - 1 + (prefix.match(/\n/g)?.length ?? 0),
    character: pos - line.from + (line.number === 1 ? prefix.length - prefix.lastIndexOf("\n") - 1 : 0),
  };
  const reply = await invoke<{ result: T | null } | null>("cpp_assist", {
    source: prefix + state.doc.toString(), position, kind,
  }).catch(() => null);
  return { reply, position };
}

function completionItem(item: Item, index: number, position: Point, from: number, to: number, pos: number): Completion {
  const text = item.textEdit?.newText ?? item.insertText ?? item.label.trim();
  const label = item.filterText ?? text;
  const range = item.textEdit?.range;
  const option: Completion = {
    label, displayLabel: item.label.trim() === label ? undefined : item.label.trim(),
    detail: item.detail, type: kinds[item.kind ?? 0] ?? "text",
    boost: Math.max(0, 30 - index), apply: text,
  };
  if (range && range.start.line === position.line && range.end.line === position.line) {
    const start = pos + range.start.character - position.character;
    const end = pos + range.end.character - position.character;
    if (start !== from || end > to) {
      option.apply = (view, _, startPos, endPos) => {
        const left = startPos + start - from;
        const right = endPos + Math.max(0, end - to);
        if (left < 0 || right > view.state.doc.length || left > right) return;
        view.dispatch({ changes: { from: left, to: right, insert: text },
          selection: { anchor: left + text.length }, userEvent: "input.complete" });
      };
    }
  }
  return option;
}

async function nativeCompletion(context: CompletionContext, fallback: CompletionSource) {
  const { state, pos } = context;
  const { reply, position } = await request<Item[] | { items: Item[] }>(state, pos, "completion");
  if (context.aborted) return null;
  if (!reply) return fallback(context);
  const items = Array.isArray(reply.result) ? reply.result : reply.result?.items;
  if (!items?.length) return null;
  const from = context.matchBefore(/[\p{ID_Continue}]+/u)?.from ?? pos;
  const to = pos + (/^[\p{ID_Continue}]*/u.exec(state.sliceDoc(pos, state.doc.lineAt(pos).to))?.[0].length ?? 0);
  // Preserve the contest ranking for common operations without adding local candidates.
  const labels = new Set(items.filter(i => i.kind === 2).map(i => i.filterText ?? i.insertText));
  const catalog = cppCompletionCatalog.methods;
  const common = labels.has("substr") ? catalog.string : labels.has("push_front") ? catalog.deque
    : labels.has("push_back") ? catalog.vector : labels.has("top") ? catalog.stack
    : labels.has("push") && labels.has("front") ? catalog.queue : undefined;
  const rank = (item: Item) => {
    const index = common?.all.indexOf(item.filterText ?? item.insertText ?? "") ?? -1;
    return index < 0 ? Infinity : index;
  };
  items.sort((a, b) => rank(a) - rank(b) || (a.sortText ?? a.label).localeCompare(b.sortText ?? b.label));
  return { from, to, options: items.map((item, i) => completionItem(item, i, position, from, to, pos)) };
}

export function clangdCompletions(...builtin: CompletionSource[]): CompletionSource {
  const fallback = async (context: CompletionContext): Promise<CompletionResult | null> => {
    const results = (await Promise.all(builtin.map(source => source(context)))).filter(r => r !== null);
    if (!results.length) return null;
    return { ...results[0], options: results.flatMap(r => r.options) };
  };
  return context => {
    const { state, pos } = context;
    if (!canUseClangd(state) || /^\s*#/.test(state.doc.lineAt(pos).text)) return fallback(context);
    if (!context.explicit && !context.matchBefore(/(?:[\p{ID_Start}_]\p{ID_Continue}*|\.|->|::)$/u)) return null;
    const node = syntaxTree(state).resolveInner(pos, -1);
    if (["LineComment", "BlockComment", "String", "RawString", "CharLiteral"].includes(node.name)) return null;
    return nativeCompletion(context, fallback);
  };
}

// undefined means transport failure. A successful empty result must dismiss the tooltip.
export async function clangdSignature(state: EditorState, pos: number): Promise<CallSignature | null | undefined> {
  const anchor = cppCallAnchor(state, pos);
  if (anchor === undefined) return null;
  const { reply } = await request<Signatures>(state, pos, "signatureHelp");
  if (!reply) return undefined;
  const help = reply.result;
  const signature = help?.signatures[help.activeSignature ?? 0];
  if (!signature) return null;
  const label = signature.label;
  const params = (signature.parameters ?? []).map(({ label: part }) => ({
    text: typeof part === "string" ? part : label.slice(part[0], part[1]),
  }));
  const active = params[signature.activeParameter ?? help?.activeParameter ?? 0];
  const close = label.lastIndexOf(")");
  const result = label.slice(close + 1).trim().replace(/^->\s*/, "");
  return { anchor, name: label.split("(")[0].trim(), params, active, result };
}
