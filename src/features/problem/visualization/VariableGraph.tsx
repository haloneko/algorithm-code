import { useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { locale, t, type MessageKey } from "../../../i18n";
import { Icon } from "../../../shared/Icon";
import { RetryButton } from "../../../shared/ui/RetryButton";
import { Select } from "../../../shared/ui/Select";
import type { WorkspaceViewProps } from "../../../workspace/views";
import { canLoadDebugVariables, debugVariableScope, isDebugActive, ProblemDebugContext,
  type DebugVariable, type LocalDebug } from "../localDebug";
import { useDelayedBusy } from "../useDelayedBusy";
import { GraphCanvas } from "./GraphCanvas";
import { GraphDataError, loadGraph, sameGraph, type GraphData, type GraphEdgeMode, type GraphFormat } from "./graphData";
import { activePointers, defaultGraphOptions, graphColors, pointerVariables, type PointerVariable } from "./graphOptions";
import { GraphSettings } from "./GraphSettings";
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
  mode: GraphEdgeMode;
  data?: GraphData;
  values?: PointerVariable[];
  globalsRead?: boolean;
  globalsFailed?: boolean;
  error?: MessageKey;
}

// Publish the graph and its arrows together. While rows are loading, the canvas
// keeps the previous complete stop, including the starting positions of the arrows.
function useGraph(target: GraphTarget, format: GraphFormat, mode: GraphEdgeMode,
  debug: LocalDebug | undefined, readGlobals: boolean) {
  const { variableRevision: revision, variables, globalsReference, loadVariableChildren: loadChildren } = debug ?? {};
  const scope = debug && debugVariableScope(debug);
  const globalScope = debug && debugVariableScope(debug, true);
  const [result, setResult] = useState<Result>();
  const current = result?.target === target ? result : undefined;
  const previous = current?.data;
  const cached = current && current.revision === revision && current.format === format && current.mode === mode ? current : undefined;
  const needGlobals = readGlobals && globalsReference != null;
  const pending = revision !== undefined && (!cached || !!(cached.data && needGlobals && !cached.globalsRead));
  useEffect(() => {
    if (!pending || revision === undefined || !loadChildren || !scope || !globalScope) return;
    const controller = new AbortController();
    const { signal } = controller;
    const request = { target, format, mode, revision };
    queueMicrotask(async () => {
      if (signal.aborted) return;
      try {
        let data = cached?.data;
        if (!data) {
          const variable = await resolveVariable(target, variables, globalsReference, loadChildren, signal);
          if (signal.aborted) return;
          if (!variable) {
            setResult({ ...request, error: "debugGraphMissing" });
            return;
          }
          data = await loadGraph(variable, format, loadChildren, signal, mode);
          if (previous && sameGraph(previous, data)) data = previous;
        }
        if (signal.aborted) return;
        const values = pointerVariables(variables ?? [], scope, false);
        let globalsFailed = false;
        if (needGlobals) {
          try {
            const globals = await loadChildren(globalsReference);
            values.push(...pointerVariables(globals, globalScope, true));
          } catch {
            globalsFailed = true;
          }
        }
        if (!signal.aborted) setResult({ ...request, data, values, globalsRead: needGlobals, globalsFailed });
      } catch (error) {
        if (signal.aborted) return;
        const code = error instanceof GraphDataError ? error.code : "failed";
        const message = code === "invalid" ? graphFormats.find((item) => item.value === format)!.invalid
          : code === "truncated" ? "debugGraphTruncated" : code === "empty" ? "debugGraphEmpty" : "problemDebugVariableLoadFailed";
        setResult({ ...request, error: message });
      }
    });
    return () => controller.abort();
  }, [target, format, mode, revision, variables, globalsReference, pending, loadChildren, cached, previous, scope, globalScope, needGlobals]);
  return { ...current, pending, retry: () => setResult(undefined) };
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
  const debug = visible && available ? session : undefined;
  const [options, setOptions] = useState(defaultGraphOptions);
  const [showSettings, setShowSettings] = useState(false);
  const settingsId = useId();
  const settingsButton = useRef<HTMLButtonElement>(null);
  const mode = options.modes[format] ?? "distance";
  const readGlobals = showSettings || options.pointers.some((p) => p.global);
  const { data, values, globalsFailed, pending, error, retry } = useGraph(target, format, mode, debug, readGlobals);
  const pointers = useMemo(() => options.pointers.length && data && values
    ? activePointers(options.pointers, values, data.nodes) : undefined, [options.pointers, values, data]);
  const colors = useMemo(() => graphColors(data, options.colors), [data, options.colors]);
  const busy = !!waiting || pending;
  const showBusy = useDelayedBusy(visible && busy);
  const message = !session ? (data ? undefined : "problemDebugFinished")
    : busy ? showBusy ? (waiting ? "debugGraphWaiting" : "problemDebugInspecting") : undefined
    : !sameScope ? "debugGraphMissing" : error;

  function closeSettings() {
    setShowSettings(false);
    settingsButton.current?.focus();
  }

  return (
    <section className="variable-graph workbench-page" aria-label={title}
      onKeyDown={(event) => {
        if (showSettings && event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          closeSettings();
        }
      }}>
      <header>
        <span>{t(target.global ? "problemDebugVariableGlobals" : "problemDebugVariableLocals")}</span>
        <Icon name="chevronRight" size={12} />
        <h3 title={title}>{title}</h3>
        {!session && data && <span className="graph-snapshot" role="status">{t("debugGraphSnapshot")}</span>}
        <Select<GraphFormat> className="ui-select--quiet" value={format} disabled={!available}
          onValueChange={(value) => open(graphWorkspaceTarget(params.scope, target, value))}
          aria-label={t("debugGraphInterpret")} options={graphFormats.map(({ value, label }) => ({ value, label: t(label) }))} />
        <button type="button" className="ui-icon-button graph-settings-toggle" ref={settingsButton}
          title={t("debugGraphSettings")} aria-label={t("debugGraphSettings")} aria-expanded={showSettings}
          aria-controls={showSettings ? settingsId : undefined} onClick={() => setShowSettings(!showSettings)}>
          <Icon name="settings" size={15} /><span>{t("debugGraphSettings")}</span>
        </button>
        {session && <button type="button" className="ui-icon-button" title={t("problemDebugShowSource")}
          aria-label={t("problemDebugShowSource")} onClick={session.reveal}>
          <Icon name="editor" size={14} />
        </button>}
      </header>
      <div className="graph-stage">
        <div className="variable-graph__body" aria-busy={busy}>
          {data && <GraphCanvas key={locale + data.nodes.join(",")} graph={data}
            colors={colors} pointers={pointers} spacing={options.spacing} />}
          {message && <div className={busy && data ? "graph-refresh" : "variable-graph__message"} role="status">
            <Icon name={busy ? "pending" : "warning"} size={busy && data ? 14 : 24} />
            <p>{t(message)}</p>
            {message === "problemDebugVariableLoadFailed" && <RetryButton onRetry={retry} />}
            {message === graphFormats.find((item) => item.value === format)?.invalid && !showSettings &&
              <button type="button" className="ui-field" onClick={() => setShowSettings(true)}>{t("debugGraphSettings")}</button>}
          </div>}
        </div>
        {showSettings && <GraphSettings id={settingsId} options={options} onChange={setOptions}
          format={format} available={!!available} colors={colors} nodes={data?.nodes ?? []}
          variables={values ?? []} globalsFailed={globalsFailed} onClose={closeSettings} />}
      </div>
    </section>
  );
}
