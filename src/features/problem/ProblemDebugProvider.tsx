import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../i18n";
import type { WorkspaceProviderProps } from "../../workspace/sidebarMenu";
import { ExecutionPanelContext } from "../../workspace/executionPanelContext";
import { DebugToolbar } from "./DebugToolbar";
import { sessionStatus } from "./debugLabels";
import { debugSourceTarget, isDebugActive, ProblemDebugContext, useLocalDebug, type LocalDebug, type ProblemDebugLaunch } from "./localDebug";
import { isSessionGraph } from "./visualization/graphTarget";

export const problemDebugSidebarId = "debug";

// Debug snapshots contain all output so far. Append just the new text between
// prompts, input lines and stops, even when the terminal panel is hidden.
function useDebugTerminal(state?: LocalDebug) {
  const { show, write } = useContext(ExecutionPanelContext);
  const previous = useRef<LocalDebug | undefined>(undefined);
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = state;
    if (!state) {
      if (isDebugActive(last)) write("status", t("problemRunStopped"));
      return;
    }
    const sameSession = last?.sessionId === state.sessionId;
    for (const stream of ["stdout", "stderr"] as const) {
      const output = state[stream] ?? "";
      const prefix = sameSession ? last[stream] ?? "" : "";
      if (output === prefix) continue;
      const added = output.startsWith(prefix) ? output.slice(prefix.length) : output;
      write(stream, stream === "stdout" && state.resultMarker ? added.replace(state.resultMarker, "") : added);
    }
    if (state.waitingForInput && !last?.waitingForInput) show();
    if (sameSession && state.status === last.status) return;
    if (state.status === "finished") write("status", sessionStatus(state));
    if (state.status === "failed") write("error", state.errorDetail || sessionStatus(state));
  }, [state, show, write]);
}

export function ProblemDebugProvider({ activeTarget, openSidebar, revealTarget, children }: WorkspaceProviderProps) {
  const { show } = useContext(ExecutionPanelContext);
  const currentTarget = useRef(activeTarget);
  currentTarget.current = activeTarget;
  const activeProblemId = activeTarget?.id === "file-editor" && activeTarget.params.document
    ? `file-editor:${activeTarget.params.document}` : undefined;
  const [registeredLaunch, setRegisteredLaunch] = useState<Record<string, ProblemDebugLaunch>>({});

  const registerLaunch = useCallback((problemId: string, launch: ProblemDebugLaunch) => {
    setRegisteredLaunch((current) => ({ ...current, [problemId]: launch }));
    return () => setRegisteredLaunch((current) => {
      if (current[problemId] !== launch) return current;
      const next = { ...current };
      delete next[problemId];
      return next;
    });
  }, []);
  const launch = !isTauri() ? { message: t("problemDebugDesktop") }
    : activeProblemId ? registeredLaunch[activeProblemId] : undefined;
  const debug = useLocalDebug(
    () => { show(); openSidebar(problemDebugSidebarId); },
    (problemId, launchId) => {
      // Stepping refreshes the graph in place. An explicit reveal still selects the source.
      if (launchId !== undefined && isSessionGraph(currentTarget.current, launchId)) return;
      revealTarget(debugSourceTarget(problemId));
    },
  );
  useDebugTerminal(debug.state);

  return <ProblemDebugContext value={{ ...debug, activeProblemId, registerLaunch, launch }}>
    {children}
    {debug.state && isDebugActive(debug.state) && <DebugToolbar state={debug.state} />}
  </ProblemDebugContext>;
}
