import { useContext, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { locale, t, type MessageKey } from "../../../i18n";
import { Icon } from "../../../shared/Icon";
import { RetryButton } from "../../../shared/ui/RetryButton";
import { Select } from "../../../shared/ui/Select";
import type { WorkspaceViewProps } from "../../../workspace/views";
import { debugVariableScope, readVariableScopes, type BindingRange, type ResolveScope } from "../debugScopes";
import { canLoadDebugVariables, isDebugActive, ProblemDebugContext,
  type DebugVariable, type LocalDebug } from "../localDebug";
import { useDelayedBusy } from "../useDelayedBusy";
import { readVariablePages } from "../variablePages";
import { GridCanvas } from "./GridCanvas";
import { gridPath, gridStates, readOverlay, type Point } from "./gridModel";
import { ArrayCanvas } from "./ArrayCanvas";
import { GraphCanvas } from "./GraphCanvas";
import { arrayCells, GraphDataError, loadGraph, sameGraph, type GraphData, type GraphEdgeMode, type GraphFormat } from "./graphData";
import { activePointers, bindingName, boundVariable, defaultGraphOptions, graphColors, graphVariables, statePalette, vertexStates,
  type GraphOptions, type PointerVariable, type StateVariable, type VariableBinding, type VertexStates } from "./graphOptions";
import { GraphSettings } from "./GraphSettings";
import { graphFormats, graphWorkspaceTarget, isSessionGraph, type GraphTarget } from "./graphTarget";
import "./variable-graph.css";

// References expire on every step. Resolve the selected local, global or nested
// member again by its path, independently of which tree branches are expanded.
async function resolveVariable(target: GraphTarget, range: BindingRange, variables: readonly DebugVariable[],
  loadChildren: LocalDebug["loadVariableChildren"], signal: AbortSignal) {
  let items = variables;
  for (const [index, { name, occurrence }] of target.path.entries()) {
    signal.throwIfAborted();
    const row = items.filter((item) => item.name === name)[index === 0 && range !== "fixed" ? 0 : occurrence];
    if (!row || index === target.path.length - 1) return row;
    if (row.reference == null) return;
    items = await readVariablePages(await loadChildren(row.reference), loadChildren, signal);
  }
}

interface Result {
  revision: number;
  target: GraphTarget;
  format: GraphFormat;
  mode: GraphEdgeMode;
  graphRange: BindingRange;
  graphGlobal?: boolean;
  resolveScope?: ResolveScope;
  bindingsKey?: string;
  data?: GraphData;
  priorGrid?: string[][];
  priorStates?: VertexStates;
  path?: Point[];
  pathKey?: string;
  pathError?: MessageKey;
  graphReference?: number;
  values?: PointerVariable[];
  lists?: StateVariable[];
  auxiliaryKey?: string;
  auxiliary?: string[];
  auxiliaryError?: MessageKey;
  stateKey?: string;
  states?: VertexStates;
  stateError?: MessageKey;
  globalsRead?: boolean;
  globalsFailed?: boolean;
  error?: MessageKey;
}

async function readAuxiliary(list: StateVariable | undefined, load: LocalDebug["loadVariableChildren"],
  signal: AbortSignal): Promise<Pick<Result, "auxiliary" | "auxiliaryError">> {
  if (!list) return { auxiliaryError: "debugGraphUnavailable" };
  try {
    const rows = list.reference == null ? [] : await readVariablePages(await load(list.reference), load, signal);
    return { auxiliary: arrayCells(rows) };
  } catch (error) {
    return { auxiliaryError: error instanceof GraphDataError ?
      error.code === "truncated" ? "debugGraphTruncated" : "debugArrayInvalid" : "problemDebugVariableLoadFailed" };
  }
}

async function readStates(list: StateVariable | undefined, nodes: readonly number[],
  load: LocalDebug["loadVariableChildren"], signal: AbortSignal): Promise<Pick<Result, "states" | "stateError">> {
  if (!list) return { stateError: "debugGraphUnavailable" };
  try {
    // IDs are sorted. Stop after the last vertex even if vis is preallocated.
    const neededRows = (nodes.at(-1) ?? -1) + 1;
    const rows = list.reference == null ? [] :
      await readVariablePages(await load(list.reference), load, signal, { neededRows });
    const states = vertexStates(nodes, rows);
    return states ? { states } : { stateError: "debugGraphInvalidStates" };
  } catch {
    return { stateError: "problemDebugVariableLoadFailed" };
  }
}

// Publish the graph and its arrows together. While rows are loading, the canvas
// keeps the previous complete stop, including the starting positions of the arrows.
function useGraph(target: GraphTarget, targetScope: string, format: GraphFormat, mode: GraphEdgeMode,
  debug: LocalDebug | undefined, showSettings: boolean, { graphRange, stateList: graphStates, pointers, array, grid }: GraphOptions) {
  // Reading a page toggles the debugger's busy flag. Only a new revision
  // (a step or frame selection) changes the variable snapshot.
  const getPause = useEffectEvent(() => debug);
  const revision = debug?.variableRevision;
  const globalScope = debug && debugVariableScope(debug, true);
  const stateList = format === "grid" ? grid.vis : graphStates;
  const { row, column, path } = grid;
  const pathKey = format === "grid" && path ? JSON.stringify([path.key, path.range]) : undefined;
  const stateKey = stateList && JSON.stringify([stateList.key, stateList.range]);
  const { left, right, auxiliary, length } = array;
  const auxiliaryKey = format === "array" && auxiliary ? JSON.stringify([auxiliary.key, auxiliary.range]) : undefined;
  const bindings = useMemo(() => {
    if (format === "grid") return [row, column, path, stateList].filter((b): b is VariableBinding => !!b);
    const active: VariableBinding[] = [...pointers];
    if (stateList) active.push(stateList);
    if (format === "array") {
      if (left) active.push(left);
      if (right) active.push(right);
      if (auxiliary) active.push(auxiliary);
      if (auxiliary && length) active.push(length);
    }
    return active;
  }, [pointers, stateList, format, left, right, auxiliary, length, row, column, path]);
  const bindingsKey = JSON.stringify([stateKey, pathKey, auxiliaryKey, bindings.map(({ key, range }) => [key, range])]);
  const [result, setResult] = useState<Result>();
  const [progress, setProgress] = useState<{ completed: number; total: number }>();
  const controller = useRef<AbortController>(undefined);
  const current = result?.target === target ? result : undefined;
  const previous = current?.data;
  const cached = current && current.revision === revision && current.format === format && current.mode === mode &&
    current.graphRange === graphRange ? current : undefined;
  const pending = revision !== undefined && (!cached ||
    !!(cached.data && (cached.bindingsKey !== bindingsKey || (showSettings && !cached.globalsRead))));
  useEffect(() => {
    const pause = getPause();
    if (!pending || revision === undefined || !pause) return;
    const { loadVariableChildren: loadChildren } = pause;
    const requestController = new AbortController();
    controller.current = requestController;
    const { signal } = requestController;
    const request = { target, format, mode, revision, graphRange };
    setProgress(undefined);
    let lastReport = -Infinity;
    function report(completed: number, total: number) {
      const now = performance.now();
      if (signal.aborted || now - lastReport < 120) return;
      lastReport = now;
      setProgress({ completed, total });
    }
    queueMicrotask(async () => {
      if (signal.aborted) return;
      try {
        const primary = { range: graphRange, scope: targetScope, rawName: target.path[0].name };
        const { sources, primaryScope, resolveScope, globalsFailed } =
          await readVariableScopes(pause, primary, bindings, signal, showSettings);
        let data = cached?.data;
        let graphReference = cached?.graphReference;
        if (!data) {
          const variable = await resolveVariable(target, graphRange, sources.get(primaryScope)?.rows ?? [], loadChildren, signal);
          if (signal.aborted) return;
          if (!variable) {
            setResult({ ...request, error: "debugGraphMissing" });
            return;
          }
          graphReference = variable.reference;
          data = await loadGraph(variable, format, loadChildren, signal, mode, report);
          if (previous && sameGraph(previous, data)) data = previous;
        }
        if (signal.aborted) return;
        const choices = Array.from(sources, ([key, { rows, frame }]) =>
          graphVariables(rows, key, key === globalScope, graphReference, frame));
        const values = choices.flatMap((source) => source.pointers);
        const lists = choices.flatMap((source) => source.lists);
        // A pointer change at the same stop doesn't require paging through vis again.
        let marks: Pick<Result, "states" | "stateError"> = {};
        let trail: Pick<Result, "path" | "pathError"> = {};
        const cells = data.grid;
        if (stateList) {
          const list = boundVariable(stateList, lists, resolveScope);
          if (cached?.states && cached.stateKey === stateKey) marks = { states: cached.states };
          else if (cells) {
            const overlay = await readOverlay(list, loadChildren, signal, rows => gridStates(cells, rows));
            marks = overlay.value ? { states: overlay.value } : { stateError: overlay.error ?? "debugGridInvalidStates" };
          } else marks = await readStates(list, data.nodes, loadChildren, signal);
        }
        if (signal.aborted) return;
        if (cells && path) {
          if (cached?.path && cached.pathKey === pathKey) trail = { path: cached.path };
          else {
            const overlay = await readOverlay(boundVariable(path, lists, resolveScope), loadChildren, signal,
              rows => gridPath(cells, rows));
            trail = overlay.value ? { path: overlay.value } : { pathError: overlay.error ?? "debugGridInvalidPath" };
          }
        }
        const priorGrid = cells && (cached ? cached.priorGrid : current?.graphRange === graphRange ? previous?.grid : undefined);
        const priorStates = priorGrid && current?.stateKey === stateKey
          ? cached ? cached.priorStates : current?.states : undefined;
        const extra = auxiliaryKey && auxiliary
          ? cached?.auxiliary && cached.auxiliaryKey === auxiliaryKey ? { auxiliary: cached.auxiliary }
            : await readAuxiliary(boundVariable(auxiliary, lists, resolveScope), loadChildren, signal)
          : {};
        if (!signal.aborted) setResult({ ...request, priorGrid, priorStates, pathKey, ...trail, auxiliaryKey, ...extra,
          data, graphReference, values, lists, stateKey, ...marks,
          graphGlobal: primaryScope === globalScope, resolveScope, bindingsKey,
          globalsRead: showSettings || (globalScope !== undefined && sources.has(globalScope)), globalsFailed });
      } catch (error) {
        if (signal.aborted) return;
        const code = error instanceof GraphDataError ? error.code : "failed";
        const message = code === "invalid" ? graphFormats.find((item) => item.value === format)!.invalid
          : code === "truncated" ? "debugGraphTruncated" : code === "empty" ? "debugGraphEmpty" : "problemDebugVariableLoadFailed";
        setResult({ ...request, error: message });
      }
    });
    return () => requestController.abort();
  }, [target, targetScope, format, mode, revision, pending, cached, current, previous, globalScope, graphRange, showSettings,
    stateList, stateKey, bindings, bindingsKey, auxiliaryKey, auxiliary, pathKey, path]);

  function cancel() {
    if (!pending || revision === undefined) return;
    controller.current?.abort();
    setResult({ target, format, mode, revision, graphRange, error: "debugGraphCancelled" });
  }
  return { ...current, path: current?.pathKey === pathKey ? current?.path : undefined,
    pathError: current?.pathKey === pathKey ? current?.pathError : undefined,
    auxiliary: current?.auxiliaryKey === auxiliaryKey ? current?.auxiliary : undefined,
    auxiliaryError: current?.auxiliaryKey === auxiliaryKey ? current?.auxiliaryError : undefined,
    states: current?.stateKey === stateKey ? current?.states : undefined,
    stateError: current?.stateKey === stateKey ? current?.stateError : undefined,
    pending, progress: pending ? progress : undefined,
    cancel: pending && !cached ? cancel : undefined, retry: () => setResult(undefined) };
}

export default function VariableGraph(props: WorkspaceViewProps) {
  const { params, title, visible, open } = props;
  const target = useMemo(() => JSON.parse(params.variable) as GraphTarget, [params.variable]);
  const format = params.format as GraphFormat;
  const state = useContext(ProblemDebugContext)?.state;
  const session = state && isDebugActive(state) && isSessionGraph(props, state.sessionId) ? state : undefined;
  const waiting = session && !canLoadDebugVariables(session);
  const available = session && !waiting;
  const debug = visible && available ? session : undefined;
  const [options, setOptions] = useState(defaultGraphOptions);
  const [showSettings, setShowSettings] = useState(false);
  const settingsId = useId();
  const settingsButton = useRef<HTMLButtonElement>(null);
  const mode = options.modes[format] ?? "distance";
  const { stateList } = options;
  const result = useGraph(target, params.scope, format, mode, debug, showSettings, options);
  const { data, values, lists, states, resolveScope, globalsFailed, pending, progress, cancel, error, retry } = result;
  const stateColors = useMemo(() => statePalette(states, options.stateColors), [states, options.stateColors]);
  const pointers = useMemo(() => options.pointers.length && data && values
    ? activePointers(options.pointers, values, data.nodes, resolveScope) : undefined, [options.pointers, values, data, resolveScope]);
  const colors = useMemo(() => graphColors(data, options.colors), [data, options.colors]);
  const busy = !!waiting || pending;
  const showBusy = useDelayedBusy(visible && busy);
  const message = !session ? (data ? undefined : "problemDebugFinished")
    : busy ? showBusy ? (waiting ? "debugGraphWaiting" : "problemDebugInspecting") : undefined
    : error;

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
        <span>{t((result.graphGlobal ?? target.global) ? "problemDebugVariableGlobals" : "problemDebugVariableLocals")}</span>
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
          {data?.grid && <GridCanvas grid={data.grid} previous={result.priorGrid} options={options.grid}
            priorStates={result.priorStates} stateError={result.stateError}
            variables={values ?? []} resolveScope={resolveScope} path={result.path} pathError={result.pathError}
            states={states} stateColors={stateColors} showStateValues={options.showStateValues} />}
          {data?.cells && <ArrayCanvas cells={data.cells} options={options.array} variables={values ?? []}
            resolveScope={resolveScope} pointers={pointers ?? []} auxiliary={result.auxiliary}
            auxiliaryError={result.auxiliaryError} states={states} stateColors={stateColors}
            showStateValues={options.showStateValues} />}
          {data && !data.grid && !data.cells && <GraphCanvas key={locale + data.nodes.join(",")} graph={data}
            states={states} stateName={stateList && bindingName(stateList)} stateColors={stateColors}
            showStateValues={options.showStateValues}
            colors={colors} pointers={pointers} spacing={options.spacing} />}
          {message && <div className={busy && data ? "graph-refresh" : "variable-graph__message"} role="status">
            <Icon name={busy ? "pending" : "warning"} size={busy && data ? 14 : 24} />
            <p>{progress ? t("debugGraphReading", progress) : t(message)}</p>
            {cancel && <button type="button" className="ui-field graph-cancel" onClick={cancel}>{t("cancel")}</button>}
            {(message === "problemDebugVariableLoadFailed" || message === "debugGraphCancelled") && <RetryButton onRetry={retry} />}
            {message === graphFormats.find((item) => item.value === format)?.invalid && !showSettings &&
              <button type="button" className="ui-field" onClick={() => setShowSettings(true)}>{t("debugGraphSettings")}</button>}
          </div>}
        </div>
        {showSettings && <GraphSettings id={settingsId} options={options} onChange={setOptions}
          format={format} available={!!available} colors={colors} nodes={data?.nodes ?? []}
          lists={lists ?? []} states={states} stateColors={stateColors}
          grid={data?.grid} pathError={result.pathError} stateError={result.stateError} resolveScope={resolveScope}
          variables={values ?? []} globalsFailed={globalsFailed} onClose={closeSettings} />}
      </div>
    </section>
  );
}
