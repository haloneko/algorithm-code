import { useContext, useId } from "react";
import { t, type MessageKey } from "../../i18n";
import { debugTimeoutMessages } from "../../shared/debugDiagnostics";
import { Icon } from "../../shared/Icon";
import { ScrollArea } from "../../shared/ui/ScrollArea";
import { SidebarPane } from "../../workspace/SidebarPane";
import { canLoadDebugVariables, isDebugActive, ProblemDebugContext,
  type ProblemDebugLaunch } from "./localDebug";
import { ProblemDebugVariables } from "./ProblemDebugVariables";
import { DebugWatch } from "./DebugWatch";
import { useDebugFeedback } from "./useDebugFeedback";
import "./problem-debug.css";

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

function DebugLaunch({ launch }: { launch?: ProblemDebugLaunch }) {
  const description = useId();
  const message = launch ? launch.message : t("problemDebugOpenProblem");
  return (
    <div className="problem-debug__launch">
      <button type="button" className="problem-debug__launch-button" disabled={!launch?.start || launch.disabled}
        aria-describedby={message ? description : undefined} onClick={() => launch?.start?.()}>
        <Icon name="debug" size={15} /><span>{t("problemDebugStart")}</span>
      </button>
      {message && <p id={description} role="status">{message}</p>}
    </div>
  );
}

export function ProblemDebugPanel() {
  const debug = useContext(ProblemDebugContext);
  const state = debug?.state;
  const launch = debug?.launch;
  const titleId = useId();
  const { holdPause, transient, text } = useDebugFeedback(state);
  if (!state) return (
    <section className="problem-debug" aria-labelledby={titleId} data-status="idle">
      <header className="problem-debug__header"><h2 id={titleId}>{t("problemDebugSidebar")}</h2></header>
      <ScrollArea orientation="vertical"><DebugLaunch launch={launch} /></ScrollArea>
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
          {!active && launch && <DebugLaunch launch={launch} />}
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
