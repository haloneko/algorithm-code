import { useContext, useEffect, useMemo, useState } from "react";
import { locale, t, type MessageKey } from "../../../i18n";
import { Icon } from "../../../shared/Icon";
import { RetryButton } from "../../../shared/ui/RetryButton";
import { Select } from "../../../shared/ui/Select";
import type { WorkspaceViewProps } from "../../../workspace/views";
import { canLoadDebugVariables, debugVariableScope, isDebugActive, ProblemDebugContext,
  type DebugVariable, type LocalDebug } from "../localDebug";
import { GraphCanvas } from "./GraphCanvas";
import { GraphDataError, loadGraph, type GraphData, type GraphFormat } from "./graphData";
import { graphFormats, graphWorkspaceTarget, isSessionGraph, type GraphTarget } from "./graphTarget";
import "./variable-graph.css";

// References expire on every step. Resolve the selected local, global or nested
// member again by its path, independently of which tree branches are expanded.
async function resolveVariable(target: GraphTarget, variables: readonly DebugVariable[] | undefined,
  globalsReference: number | undefined, loadChildren: LocalDebug["loadVariableChildren"], signal: AbortSignal) {
  let items = target.global ? (globalsReference == null ? undefined : await loadChildren(globalsReference)) : variables;
  for (const [index, { name, occurrence }] of target.path.entries()) {
    signal.throwIfAborted();
    const row = items?.filter((item) => item.name === name)[occurrence];
    if (!row || index === target.path.length - 1) return row;
    if (row.reference == null) return;
    items = await loadChildren(row.reference);
  }
}

interface Result {
  revision: number;
  target: GraphTarget;
  format: GraphFormat;
  data?: GraphData;
  error?: MessageKey;
}

function useGraph(target: GraphTarget, format: GraphFormat, debug?: LocalDebug) {
  const { variableRevision: revision, variables, globalsReference, loadVariableChildren: loadChildren } = debug ?? {};
  const [result, setResult] = useState<Result>();
  const current = result?.target === target && result.format === format ? result : undefined;
  const pending = revision !== undefined && current?.revision !== revision;
  useEffect(() => {
    if (!pending || revision === undefined || !loadChildren) return;
    const controller = new AbortController();
    const { signal } = controller;
    const request = { target, format, revision };
    queueMicrotask(async () => {
      if (signal.aborted) return;
      try {
        const variable = await resolveVariable(target, variables, globalsReference, loadChildren, signal);
        if (signal.aborted) return;
        if (!variable) {
          setResult({ ...request, error: "debugGraphMissing" });
          return;
        }
        const data = await loadGraph(variable, format, loadChildren, signal);
        if (!signal.aborted) setResult({ ...request, data });
      } catch (error) {
        if (signal.aborted) return;
        const code = error instanceof GraphDataError ? error.code : "failed";
        const message = code === "invalid" ? graphFormats.find((item) => item.value === format)!.invalid
          : code === "truncated" ? "debugGraphTruncated" : code === "empty" ? "debugGraphEmpty" : "problemDebugVariableLoadFailed";
        setResult({ ...request, error: message });
      }
    });
    return () => controller.abort();
  }, [target, format, revision, variables, globalsReference, pending, loadChildren]);
  return { data: current?.data, pending, error: current?.error, retry: () => setResult(undefined) };
}

export default function VariableGraph(props: WorkspaceViewProps) {
  const { params, title, visible, open } = props;
  const target = useMemo(() => JSON.parse(params.variable) as GraphTarget, [params.variable]);
  const format = params.format as GraphFormat;
  const state = useContext(ProblemDebugContext)?.state;
  const session = state && isDebugActive(state) && isSessionGraph(props, state.sessionId) ? state : undefined;
  const sameScope = session && debugVariableScope(session, target.global) === params.scope;
  const waiting = session && !canLoadDebugVariables(session);
  const available = sameScope && !waiting;
  const { data, pending, error, retry } = useGraph(target, format, visible && available ? session : undefined);
  const message = !session ? (data ? undefined : "problemDebugFinished")
    : waiting ? "debugGraphWaiting" : !sameScope ? "debugGraphMissing"
    : pending ? "problemDebugInspecting" : error;

  return (
    <section className="variable-graph workbench-page" aria-label={title}>
      <header>
        <span>{t(target.global ? "problemDebugVariableGlobals" : "problemDebugVariableLocals")}</span>
        <Icon name="chevronRight" size={12} />
        <h3 title={title}>{title}</h3>
        {!session && data && <span role="status">{t("debugGraphSnapshot")}</span>}
        <Select<GraphFormat> className="ui-select--quiet" value={format} disabled={!available}
          onValueChange={(value) => open(graphWorkspaceTarget(params.scope, target, value))}
          aria-label={t("debugGraphInterpret")} options={graphFormats.map(({ value, label }) => ({ value, label: t(label) }))} />
        {session && <button type="button" className="ui-icon-button" title={t("problemDebugShowSource")}
          aria-label={t("problemDebugShowSource")} onClick={session.reveal}>
          <Icon name="editor" size={14} />
        </button>}
      </header>
      <div className="variable-graph__body" aria-busy={pending || waiting}>
        {data && <GraphCanvas key={locale + data.nodes.join(",")} graph={data} />}
        {message && <div className="variable-graph__message" role="status">
          <Icon name={pending || waiting ? "pending" : "warning"} size={24} />
          <p>{t(message)}</p>
          {message === "problemDebugVariableLoadFailed" && <RetryButton onRetry={retry} />}
        </div>}
      </div>
    </section>
  );
}
