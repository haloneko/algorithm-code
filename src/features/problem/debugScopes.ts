import type { DebugFrame, DebugVariable, LocalDebug } from "./localDebug";
import { readVariablePages } from "./variablePages";

type Stack = Pick<LocalDebug, "language" | "sessionId" | "frames" | "selectedFrame">;

// Both debuggers number frames from the top. The caller chain stays the same
// while stepping into a child, and distinguishes recursive calls to the same function.
function frameScope({ sessionId, language, frames = [] }: Stack, index: number) {
  // The Python driver runs the script with the same mapping for locals and globals.
  if (language === "python" && frames[index]?.name === "<module>") return `${sessionId}:global`;
  return `${sessionId}:${JSON.stringify(frames.slice(index).map((frame) => frame.name))}`;
}

export function debugVariableScope(session: Stack, global = false) {
  if (global) return `${session.sessionId}:global`;
  const index = session.frames?.findIndex(({ id }) => id === session.selectedFrame) ?? -1;
  return frameScope(session, index < 0 ? 0 : index);
}

type ScopeReader = Stack & Pick<LocalDebug, "variables" | "globalsReference" | "loadFrameVariables" | "loadVariableChildren">;

export type BindingRange = "fixed" | "visible" | "global";
export interface ScopeBinding {
  range: BindingRange;
  scope: string;
  rawName: string;
}
export type ResolveScope = (binding: ScopeBinding) => string;

// Only inspect additional frames holding a binding. The selected frame and
// globals are available through the active pause even with the variable tree closed.
export async function readVariableScopes(session: ScopeReader, primary: ScopeBinding, bindings: readonly ScopeBinding[],
  signal: AbortSignal, includeGlobals = false) {
  const { loadVariableChildren: load, globalsReference, frames = [] } = session;
  const current = debugVariableScope(session);
  const global = debugVariableScope(session, true);
  const selected = session.selectedFrame ?? frames[0]?.id;
  const sources = new Map<string, { rows: readonly DebugVariable[]; frame?: DebugFrame }>();
  const rows = await readVariablePages(session.variables ?? [], load, signal);
  sources.set(current, { rows });
  // Resolve shadowing before filtering by type. A non-integer local still
  // hides a global integer, and unrelated caller frames are never a fallback.
  const localNames = new Set(rows.map((row) => row.name));
  const resolveScope: ResolveScope = ({ range, scope, rawName }) => {
    if (range === "fixed") return scope;
    return range === "visible" && localNames.has(rawName) ? current : global;
  };
  const primaryScope = resolveScope(primary);
  const scopes = new Set([primaryScope, ...bindings.map(resolveScope)]);
  if (includeGlobals) scopes.add(global);
  for (const [index, frame] of frames.entries()) {
    if (frame.id === selected) continue;
    const scope = frameScope(session, index);
    if (scope === global || !scopes.has(scope)) continue;
    signal.throwIfAborted();
    const first = await session.loadFrameVariables(frame.id);
    sources.set(scope, { rows: await readVariablePages(first, load, signal), frame });
  }
  let globalsFailed = false;
  if (global !== current && scopes.has(global) && globalsReference != null) {
    try {
      signal.throwIfAborted();
      sources.set(global, { rows: await readVariablePages(await load(globalsReference), load, signal) });
    } catch (error) {
      if (primaryScope === global || signal.aborted) throw error;
      globalsFailed = true;
    }
  }
  return { sources, primaryScope, resolveScope, globalsFailed };
}
