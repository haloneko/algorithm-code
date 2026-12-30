import { useContext, useId, useMemo, useState } from "react";
import { t, type MessageKey } from "../../i18n";
import { Select } from "../../shared/ui/Fields";
import { debugTimeoutMessages } from "../../shared/debugDiagnostics";
import { Icon } from "../../shared/Icon";
import { ScrollArea } from "../../shared/ui/ScrollArea";
import { SidebarPane } from "../../workspace/SidebarPane";
import { canLoadDebugVariables, isDebugActive, ProblemDebugContext,
  type ProblemDebugLaunch } from "./localDebug";
import { ProblemDebugVariables } from "./ProblemDebugVariables";
import { DebugWatch } from "./DebugWatch";
import { useDebugFeedback } from "./useDebugFeedback";
import { useSamples } from "../samples/useSamples";
import { getLastDebugSource, rememberDebugSource } from "../samples/debugSamplePreference";
import "./problem-debug.css";

const inputSources = new Map<string, string>();

const errorLabels: Partial<Record<string, MessageKey>> = {
  tool_unavailable: "problemDebugToolUnavailable",
  debug_busy: "problemDebugBusy",
  debug_cancelled: "problemDebugCancelled",
  debug_timeout: "problemDebugTimeout",
  compile_failed: "problemDebugCompileFailed",
  sample_entry_missing: "sampleNoEntry",
  invalid_request: "problemDebugInvalidRequest",
  output_limit: "problemRunOutputLimit",
};

function DebugLaunch({ launch, samples, suiteId, loading, runSample }: {
  launch?: ProblemDebugLaunch;
  samples: ReturnType<typeof useSamples>["samples"];
  suiteId: string;
  loading: boolean;
  runSample: (sample: ReturnType<typeof useSamples>["samples"][number]) => void;
}) {
  const description = useId();
  const message = launch ? launch.message : t("problemDebugOpenProblem");
  const [source, setSource] = useState(() => inputSources.get(suiteId) ?? "last");
  const options = useMemo(() => [
    { value: "last", label: t("problemDebugInputLastUsed") },
    ...samples.map((sample, index) => ({
      value: String(sample.id), label: t("problemDebugInputSample", { number: index + 1 }),
    })),
    { value: "terminal", label: t("problemDebugInputTerminal") },
  ], [samples]);
  const selectedSource = options.some(({ value }) => value === source) ? source : "last";
  const previousSource = getLastDebugSource(suiteId);
  const selectedSample = selectedSource === "last"
    ? previousSource?.kind === "sample"
      ? samples.find((sample) => sample.id === previousSource.sampleId)
      : undefined
    : selectedSource === "terminal" ? undefined
      : samples.find((sample) => String(sample.id) === selectedSource);
  const lastSourceIsTerminal = selectedSource === "last" && previousSource?.kind === "terminal";
  const missingLastSample = selectedSource === "last" && previousSource?.kind === "sample" && !selectedSample;
  const canStart = Boolean(launch?.start && !launch.disabled && !loading && !missingLastSample);
  return (
    <div className="problem-debug__launch">
      <label className="problem-debug__input-source">
        <span>{t("problemDebugInputSource")}</span>
        <Select className="ui-select--quiet" value={selectedSource}
          options={options} onValueChange={(value) => {
            setSource(value);
            inputSources.set(suiteId, value);
          }} disabled={loading} aria-label={t("problemDebugInputSource")} />
      </label>
      <button type="button" className="problem-debug__launch-button" disabled={!canStart}
        aria-describedby={message ? description : undefined} onClick={() => {
          if (!canStart) return;
          if (selectedSource === "terminal" || lastSourceIsTerminal || (selectedSource === "last" && !previousSource)) {
            const sessionId = launch?.start?.();
            if (sessionId !== undefined) rememberDebugSource(suiteId, { kind: "terminal" });
          } else if (selectedSample) {
            runSample(selectedSample);
          }
        }}>
        <Icon name="debug" size={15} /><span>{t("problemDebugStart")}</span>
      </button>
      {message && <p id={description} role="status">{message}</p>}
    </div>
  );
}

export function ProblemDebugPanel() {
  const debug = useContext(ProblemDebugContext);
  const suite = useSamples();
  const state = debug?.state;
  const launch = debug?.launch;
  const titleId = useId();
  const { holdPause, transient, text } = useDebugFeedback(
    state?.reason === "exception" || state?.reason === "signal" ? { ...state, reason: undefined } : state,
  );
  if (!state) return (
    <section className="problem-debug" aria-labelledby={titleId} data-status="idle">
      <header className="problem-debug__header"><h2 id={titleId}>{t("problemDebugSidebar")}</h2></header>
      <ScrollArea orientation="vertical"><DebugLaunch key={suite.id} launch={launch} samples={suite.samples} suiteId={suite.id} loading={suite.loading}
        runSample={(sample) => void suite.run(sample, "debug")} /></ScrollArea>
    </section>
  );

  const { status, frames, selectedFrame, inspecting, readingVariables,
    error, errorDetail, errorPhase } = state;
  const active = isDebugActive(state);
  const canInspect = canLoadDebugVariables(state) && !readingVariables;
  const snapshotPending = status === "starting" || status === "running";
  const errorKey = error && Object.hasOwn(errorLabels, error) ? errorLabels[error] : undefined;
  const errorText = error && t(errorPhase ? debugTimeoutMessages[errorPhase] : errorKey ?? "problemDebugOperationFailed");

  return (
    <section className="problem-debug" aria-labelledby={titleId} data-status={holdPause ? "paused" : status}
      data-refreshing={transient || undefined}>
      <header className="problem-debug__header">
        <h2 id={titleId}>{t("problemDebugSidebar")}</h2>
        {!active && (
          <button type="button" className="problem-debug__action" aria-label={t("problemDebugDismiss")} title={t("problemDebugDismiss")}
            onClick={() => state.action("stop")}><Icon name="close" size={14} /></button>
        )}
      </header>
      <div className="problem-debug__status">
        <p role="status" title={text}>{text}</p>
        {active && (
          <button type="button" className="problem-debug__action" aria-label={t("problemDebugShowSource")}
            title={t("problemDebugShowSource")} onClick={state.reveal}><Icon name="editor" size={14} /></button>
        )}
      </div>
      {(errorText || (!active && launch)) && (
        <ScrollArea className="problem-debug__details" orientation="vertical">
          {errorText && <div className="problem-debug__error" role="alert" data-selectable>
            <p>{errorText}</p>
            {error !== "compile_failed" && errorDetail && errorDetail !== errorText && <pre>{errorDetail}</pre>}
          </div>}
          {!active && launch && <DebugLaunch key={suite.id} launch={launch} samples={suite.samples} suiteId={suite.id} loading={suite.loading}
            runSample={(sample) => void suite.run(sample, "debug")} />}
        </ScrollArea>
      )}
      {/* Keep the last snapshot visible while the debugger fetches new values. */}
      {active && (
        <ScrollArea className="sidebar-panes" orientation="vertical">
          <DebugWatch key={state.watchPath || state.problemId} state={state} holdPause={holdPause} />
          <ProblemDebugVariables state={state} busy={snapshotPending || inspecting} />
          <SidebarPane label={t("problemDebugCallStack")} aria-busy={snapshotPending || undefined}>
            <ol className="problem-debug__stack">
              {frames?.map(({ id, name, line }) => (
                <li key={id}>
                  <button type="button" className="problem-debug__frame" aria-current={id === (selectedFrame ?? frames[0].id)}
                    aria-disabled={!canInspect || undefined} onClick={() => { if (canInspect) state.selectFrame(id); }}
                    title={line > 0 ? `${name}:${line}` : name}>
                    <span>{name}</span>
                    {line > 0 && <span className="problem-debug__frame-line">{line}</span>}
                  </button>
                </li>
              ))}
            </ol>
            {frames?.length === 0 && <p className="problem-debug__empty">{t("problemDebugNoFrames")}</p>}
          </SidebarPane>
        </ScrollArea>
      )}
    </section>
  );
}
