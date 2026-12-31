import { Channel, invoke } from "@tauri-apps/api/core";
import { createContext, useCallback, useEffect, useRef, useState } from "react";
import { debugTimeoutMessages, type DebugTimeoutPhase } from "../../shared/debugDiagnostics";
import type { CodeLanguage } from "../../shared/codeLanguages";
import { InlineSteps } from "./inlineSteps";

export type DebugAction = "continue" | "stepOver" | "stepInto" | "stepOut";
type ResumeAction = DebugAction | { runToLine: number };

// Both drivers replace their breakpoint set before each resume. Never persist the cursor target.
export function resumeRequest(sessionId: number, action: ResumeAction, breakpoints: readonly number[]) {
  if (typeof action === "string") return { sessionId, action, breakpoints };
  const line = action.runToLine;
  return { sessionId, action: "continue" as const,
    breakpoints: breakpoints.includes(line) ? breakpoints : [...breakpoints, line].sort((a, b) => a - b) };
}

export interface DebugFrame {
  id: number;
  name: string;
  line: number;
}

export interface DebugVariable {
  name: string;
  value: string;
  type: string;
  length?: number;
  reference?: number;
  attributesReference?: number;
  nextReference?: number;
  group?: "special" | "function" | "class";
  previous?: { value: string; type: string; length?: number };
}

export interface DebugInlineRow {
  line: number;
  variables: readonly DebugVariable[];
}

interface DebugFrameVariables {
  variables: readonly DebugVariable[];
  globalsReference?: number;
  inlineValues?: readonly DebugInlineRow[];
}

interface DebugOutput {
  sessionId: number;
  stdout: string;
  stderr: string;
}

interface DebugSnapshot extends DebugFrameVariables, DebugOutput {
  status: "paused" | "finished";
  reason: string;
  exception?: string;
  line: number | null;
  frames: DebugFrame[];
}

interface DebugSession {
  // Samples and visualizations follow a launch across fresh backend sessions.
  launchId: number;
  sessionId: number;
  problemId: string;
  watchPath?: string;
  language: CodeLanguage;
  status: "starting" | "running" | "paused" | "finished" | "failed";
  revealKey: number;
  sourceRevealKey?: number;
  variableRevision: number;
  reason?: string;
  exception?: string;
  line?: number | null;
  frames?: readonly DebugFrame[];
  variables?: readonly DebugVariable[];
  inlineValues?: readonly DebugInlineRow[];
  globalsReference?: number;
  selectedFrame?: number;
  error?: string;
  errorDetail?: string;
  errorPhase?: DebugTimeoutPhase;
  stdout?: string;
  stderr?: string;
  resultMarker?: string;
  sourceLines?: number;
  waitingForInput?: boolean;
  resuming?: boolean;
  inspecting?: boolean;
  readingVariables?: boolean;
  stopping?: boolean;
}

type VariableRequestKey = number | `frame:${number}` | `watch:${string}`;

interface VariableRequests {
  sessionId: number;
  revision: number;
  tail: Promise<void>;
  pending: Map<VariableRequestKey, Promise<readonly DebugVariable[]>>;
  resolved: Map<VariableRequestKey, readonly DebugVariable[]>;
  cachedRows: number;
  idleTimer?: number;
}

// Reuse recent pages without retaining every cell of a large matrix at a stop.
const maxCachedRows = 32_768;

export interface LocalDebug extends DebugSession {
  action(action: ResumeAction | "restart" | "stop"): void;
  sendInput(text: string | null): Promise<void>;
  selectFrame(id: number): void;
  reveal(): void;
  loadVariableChildren(reference: number): Promise<readonly DebugVariable[]>;
  loadFrameVariables(frameId: number): Promise<readonly DebugVariable[]>;
  watchExpressions(frameId: number, expressions: readonly string[]): Promise<readonly DebugVariable[]>;
}

type DebugSource = {
  language: CodeLanguage;
  source: string;
  sourcePath?: string;
  breakpoints: readonly number[];
  readBreakpoints(): readonly number[];
  assignmentTargets(line: number): ReadonlyMap<number, readonly string[]>;
  readSource(): string;
};

export interface DebugSample {
  stdin: string;
  source: string;
  pythonImports?: string;
  entryLine?: number;
  marker?: string;
}

export type DebugSampleRefresh = (source: string) => DebugSample | undefined;

interface DebugWorkspace {
  state?: LocalDebug;
  start(problemId: string, draft: DebugSource, sample?: DebugSample, refreshSample?: DebugSampleRefresh): number | undefined;
  release(problemId: string): void;
}

export interface ProblemDebugLaunch {
  start?: (sample?: DebugSample, refreshSample?: DebugSampleRefresh) => number | undefined;
  disabled?: boolean;
  message?: string;
}

export const ProblemDebugContext = createContext<(DebugWorkspace & {
  activeProblemId?: string;
  launch?: ProblemDebugLaunch;
  registerLaunch(problemId: string, launch: ProblemDebugLaunch): () => void;
}) | null>(null);

export function isDebugActive(session?: DebugSession) {
  return session !== undefined && session.status !== "finished" && session.status !== "failed";
}

export function canLoadDebugVariables(session: DebugSession) {
  return session.status === "paused" && !session.inspecting && !session.stopping;
}

export function isExceptionStop(session: Pick<DebugSession, "status" | "reason">) {
  return session.status === "paused" && (session.reason === "exception" || session.reason === "signal");
}

export function debugSourceTarget(problemId: string) {
  return { id: "file-editor", params: { document: problemId.slice("file-editor:".length) } };
}

function debugError(error: unknown): Pick<DebugSession, "error" | "errorDetail" | "errorPhase"> {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return {
      error: error.code,
      errorDetail: "message" in error && typeof error.message === "string" ? error.message : undefined,
      errorPhase: "phase" in error && typeof error.phase === "string" && Object.hasOwn(debugTimeoutMessages, error.phase)
        ? error.phase as DebugTimeoutPhase : undefined,
    };
  }
  return { error: "debug_failed", errorDetail: typeof error === "string" ? error : undefined, errorPhase: undefined };
}

let nextSessionId = Date.now();

export function useLocalDebug(onStart: () => void, onReveal: (problemId: string, pausedSessionId?: number) => void): DebugWorkspace {
  const active = useRef<DebugSession | undefined>(undefined);
  const launch = useRef<{ draft: DebugSource; sample?: DebugSample; refreshSample?: DebugSampleRefresh; steps?: InlineSteps }>(undefined);
  const variableRequests = useRef<VariableRequests | undefined>(undefined);
  const [session, setSession] = useState<DebugSession>();

  const replace = useCallback((next?: DebugSession) => {
    active.current = next;
    if (next?.status !== "paused" || next.variableRevision !== variableRequests.current?.revision) {
      variableRequests.current = undefined;
    }
    if (!isDebugActive(next)) launch.current = undefined;
    setSession(next);
  }, []);

  const release = useCallback((problemId: string) => {
    const current = active.current;
    if (!current || current.problemId !== problemId) return;
    replace();
    if (isDebugActive(current)) void invoke("debug_stop", { sessionId: current.sessionId }).catch(() => {});
  }, [replace]);

  useEffect(() => () => {
    const current = active.current;
    active.current = undefined;
    if (current && isDebugActive(current)) void invoke("debug_stop", { sessionId: current.sessionId }).catch(() => {});
  }, []);

  function complete(sessionId: number, snapshot: DebugSnapshot, action?: ResumeAction) {
    const current = active.current;
    if (!current || current.sessionId !== sessionId) {
      if (snapshot.status === "paused") void invoke("debug_stop", { sessionId }).catch(() => {});
      return;
    }
    if (current.stopping) return;
    const paused = snapshot.status === "paused";
    // An appended sample driver is outside the editable document. Stepping
    // out of the last user frame should finish the call instead of revealing it.
    const lines = current.sourceLines;
    const frames = lines ? snapshot.frames.filter((frame) => frame.line <= lines) : snapshot.frames;
    const fault = isExceptionStop(snapshot);
    const outsideSource = lines !== undefined && snapshot.line !== null && snapshot.line > lines;
    if (paused && outsideSource && !fault) {
      void runCommand(sessionId, () => step(sessionId, "continue"));
      return;
    }
    replace({
      ...current,
      ...snapshot,
      exception: snapshot.exception,
      frames,
      inlineValues: snapshot.inlineValues ?? (paused ? launch.current?.steps?.pause(
        frames, snapshot.variables, !fault && (action === "stepOver" || action === "stepInto" || action === "stepOut"),
      ) : undefined),
      waitingForInput: false,
      resuming: false,
      line: (outsideSource ? null : snapshot.line) ?? frames[0]?.line ?? null,
      globalsReference: snapshot.globalsReference,
      selectedFrame: frames[0]?.id,
      revealKey: current.revealKey + Number(paused),
      variableRevision: current.variableRevision + Number(paused),
    });
    if (paused) onReveal(current.problemId, fault ? undefined : current.launchId);
  }

  const fail = useCallback((sessionId: number, error: unknown) => {
    const current = active.current;
    if (!current || current.sessionId !== sessionId || current.stopping) return;
    replace({ ...current, ...debugError(error), status: "failed", waitingForInput: false,
      line: null, exception: undefined, frames: [], variables: [], globalsReference: undefined });
    void invoke("debug_stop", { sessionId }).catch(() => {});
  }, [replace]);

  async function runCommand(sessionId: number, command: () => Promise<DebugSnapshot>, action?: ResumeAction) {
    try {
      complete(sessionId, await command(), action);
    } catch (error) {
      fail(sessionId, error);
    }
  }

  function start(problemId: string, draft: DebugSource, sample?: DebugSample, refreshSample?: DebugSampleRefresh) {
    if (isDebugActive(active.current)) return;
    return begin(problemId, draft, sample, undefined, refreshSample);
  }

  function begin(problemId: string, draft: DebugSource, sample?: DebugSample, previous?: DebugSession,
    refreshSample?: DebugSampleRefresh) {
    const sessionId = ++nextSessionId;
    const points = previous ? draft.readBreakpoints() : draft.breakpoints;
    const { language, sourcePath } = draft;
    const source = sample?.source ?? draft.source;
    const lines = sample?.entryLine ? draft.source.split("\n") : undefined;
    // Replacing the editor contents may leave a breakpoint on the trailing blank line.
    const userBreakpoints = lines ? points.filter((line) => lines[line - 1]?.trim()) : points;
    const breakpoints = sample?.entryLine && !userBreakpoints.length ? [sample.entryLine] : userBreakpoints;
    launch.current = { draft, sample, refreshSample, steps: language === "cpp" ? new InlineSteps(draft.assignmentTargets) : undefined };
    replace({
      sessionId, launchId: previous?.launchId ?? sessionId, problemId, language, watchPath: sourcePath, status: "starting",
      revealKey: previous?.revealKey ?? 0, variableRevision: previous?.variableRevision ?? 0,
      resultMarker: sample?.marker, sourceLines: lines?.length,
    });
    if (!previous) onStart();
    // An empty sample is EOF. Only interactive launches request terminal input.
    const onInput = sample ? null : new Channel<DebugOutput>();
    if (onInput) onInput.onmessage = (output) => {
      const current = active.current;
      if (current?.sessionId !== sessionId || output.sessionId !== sessionId || current.stopping
        || (current.status !== "starting" && current.status !== "running")) return;
      replace({ ...current, ...output, status: "running", waitingForInput: true, resuming: false });
    };
    void runCommand(sessionId, () => invoke<DebugSnapshot>("debug_start", {
      request: { sessionId, language, source, sourcePath, stdin: sample?.stdin ?? "", breakpoints, pythonImports: sample?.pythonImports }, onInput,
    }));
    return sessionId;
  }

  async function sendInput(text: string | null) {
    const current = active.current;
    if (!current?.waitingForInput || current.stopping) return;
    const pending = { ...current, waitingForInput: false };
    replace(pending);
    try {
      await invoke("debug_input", { sessionId: current.sessionId, text });
    } catch (error) {
      // A subsequent input request or breakpoint can arrive before the IPC reply.
      if (active.current === pending) replace(current);
      throw error;
    }
  }

  async function stop(current: DebugSession, restart = false) {
    if (current.stopping) return;
    if (!isDebugActive(current)) {
      replace();
      return;
    }
    const { sessionId } = current;
    const original = launch.current;
    let nextDraft: DebugSource | undefined;
    let nextSample = original?.sample;
    try {
      if (restart && original) {
        nextDraft = { ...original.draft, source: original.draft.readSource() };
        if (nextSample && original.refreshSample) {
          const refreshed = original.refreshSample(nextDraft.source);
          if (!refreshed) {
            replace({ ...current, error: "sample_entry_missing", stopping: false });
            return;
          }
          nextSample = refreshed;
        }
      }
    } catch (error) {
      replace({ ...current, error: "invalid_request", errorDetail: error instanceof Error ? error.message : String(error), stopping: false });
      return;
    }
    replace({ ...current, stopping: true });
    try {
      await invoke("debug_stop", { sessionId });
      if (active.current?.sessionId !== sessionId) return;
      if (restart && nextDraft) begin(current.problemId, nextDraft, nextSample, current, original?.refreshSample);
      else replace();
    } catch (error) {
      const pending = active.current;
      if (pending?.sessionId === sessionId) replace({ ...pending, ...debugError(error), stopping: false });
    }
  }

  function step(sessionId: number, action: ResumeAction) {
    return invoke<DebugSnapshot>("debug_step", {
      request: resumeRequest(sessionId, action, launch.current?.draft.readBreakpoints() ?? []),
    });
  }

  function action(action: ResumeAction | "restart" | "stop") {
    const current = active.current;
    if (!current) return;
    if (action === "stop" || action === "restart") {
      void stop(current, action === "restart");
      return;
    }
    if (!canLoadDebugVariables(current) || current.readingVariables) return;
    if (isExceptionStop(current) && action !== "continue") return;
    const { sessionId } = current;
    replace({ ...current, status: "running", resuming: true, line: null, error: undefined, errorDetail: undefined, errorPhase: undefined });
    void runCommand(sessionId, () => step(sessionId, action), action);
  }

  function reveal() {
    const current = active.current;
    if (!current) return;
    const revealKey = current.revealKey + 1;
    replace({ ...current, revealKey, sourceRevealKey: revealKey });
    onReveal(current.problemId);
  }

  async function selectFrame(frameId: number) {
    const current = active.current;
    if (!current || !canLoadDebugVariables(current) || current.readingVariables) return;
    const frame = current.frames?.find(({ id }) => id === frameId);
    if (!frame) return;
    if (current.selectedFrame === frameId) {
      reveal();
      return;
    }
    const { sessionId } = current;
    replace({ ...current, inspecting: true, error: undefined, errorDetail: undefined, errorPhase: undefined });
    try {
      const { variables, globalsReference, inlineValues } = await invoke<DebugFrameVariables>("debug_inspect", { request: { sessionId, frameId } });
      const pending = active.current;
      if (pending?.sessionId !== sessionId || pending.stopping) return;
      const revealKey = pending.revealKey + 1;
      replace({
        ...pending,
        inspecting: false,
        selectedFrame: frameId,
        line: frame.line,
        variables,
        inlineValues: inlineValues ?? launch.current?.steps?.inspect(frameId, variables),
        globalsReference,
        revealKey,
        sourceRevealKey: revealKey,
        variableRevision: pending.variableRevision + 1,
      });
      onReveal(pending.problemId);
    } catch (error) {
      const pending = active.current;
      if (pending?.sessionId !== sessionId || pending.stopping) return;
      const failure = debugError(error);
      if (failure.error === "invalid_request" || failure.error === "debug_busy") {
        replace({ ...pending, ...failure, inspecting: false });
      } else fail(sessionId, error);
    }
  }

  const loadVariables = useCallback((target: { reference: number } | { frameId: number; expressions?: readonly string[] }) => {
    const current = active.current;
    if (!current || !canLoadDebugVariables(current)) {
      return Promise.reject(new Error("Variable data is unavailable at this stop."));
    }
    const { sessionId, variableRevision } = current;
    let queue = variableRequests.current;
    if (queue?.sessionId !== sessionId || queue.revision !== variableRevision) {
      queue = { sessionId, revision: variableRevision, tail: Promise.resolve(), pending: new Map(), resolved: new Map(), cachedRows: 0 };
      variableRequests.current = queue;
    }
    // The variable tree and graph inspect the same immutable snapshot.
    const { pending, resolved } = queue;
    const key: VariableRequestKey = "reference" in target ? target.reference :
      target.expressions ? `watch:${JSON.stringify(target)}` : `frame:${target.frameId}`;
    const cached = resolved.get(key);
    if (cached) return Promise.resolve(cached);
    const existing = pending.get(key);
    if (existing) return existing;

    // The native debugger reads one variable object at a time while the program is paused.
    window.clearTimeout(queue.idleTimer);
    if (!current.readingVariables) replace({ ...current, readingVariables: true });
    const result = queue.tail.then(() => {
      const latest = active.current;
      if (latest?.sessionId !== sessionId || latest.variableRevision !== variableRevision ||
          latest.status !== "paused" || latest.stopping) {
        throw new Error("Variable data is unavailable at this stop.");
      }
      const request = "reference" in target
        ? invoke<DebugVariable[]>("debug_variables", { request: { sessionId, ...target } })
        : target.expressions
          ? invoke<(string | null)[]>("debug_watch", { request: { sessionId, ...target } })
            .then(values => values.flatMap((value, index) => value === null ? [] :
              [{ name: target.expressions![index], value, type: "" }]))
          : invoke<DebugFrameVariables>("debug_inspect", { request: { sessionId, ...target, background: true } })
            .then((scope) => scope.variables);
      return request.catch((error) => {
        const failure = debugError(error);
        if (failure.error !== "invalid_request" && failure.error !== "debug_busy") fail(sessionId, error);
        throw error;
      });
    }).then((children) => {
      resolved.set(key, children);
      queue.cachedRows += children.length + 1;
      while (queue.cachedRows > maxCachedRows) {
        const oldest = resolved.keys().next().value!;
        queue.cachedRows -= resolved.get(oldest)!.length + 1;
        resolved.delete(oldest);
      }
      return children;
    }).finally(() => {
      pending.delete(key);
      if (pending.size === 0) {
        // The graph may immediately request the next page. Avoid toggling all
        // debugger controls and rerendering the tree between consecutive reads.
        queue.idleTimer = window.setTimeout(() => {
          const latest = active.current;
          if (variableRequests.current === queue && latest?.readingVariables) {
            replace({ ...latest, readingVariables: false });
          }
        }, 0);
      }
    });
    pending.set(key, result);
    queue.tail = result.then(() => {}, () => {});
    return result;
  }, [fail, replace]);

  const loadVariableChildren = useCallback((reference: number) => loadVariables({ reference }), [loadVariables]);
  const loadFrameVariables = useCallback((frameId: number) => loadVariables({ frameId }), [loadVariables]);
  const watchExpressions = useCallback((frameId: number, expressions: readonly string[]) =>
    loadVariables({ frameId, expressions }), [loadVariables]);

  return { state: session && { ...session, action, sendInput, selectFrame, reveal, loadVariableChildren, loadFrameVariables, watchExpressions }, start, release };
}
