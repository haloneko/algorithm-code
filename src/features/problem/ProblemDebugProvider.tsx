import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useRef, useState } from "react";
import { t } from "../../i18n";
import type { WorkspaceProviderProps } from "../../workspace/sidebarMenu";
import { ProblemDebugContext, useLocalDebug, type ProblemDebugLaunch } from "./localDebug";
import { isSessionGraph } from "./visualization/graphTarget";

export const problemDebugSidebarId = "debug";

export function ProblemDebugProvider({ activeTarget, openSidebar, revealTarget, children }: WorkspaceProviderProps) {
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
    () => openSidebar(problemDebugSidebarId),
    (problemId, pausedSessionId) => {
      // Stepping refreshes the graph in place. An explicit reveal still selects the source.
      if (pausedSessionId !== undefined && isSessionGraph(currentTarget.current, pausedSessionId)) return;
      revealTarget({ id: "file-editor", params: { document: problemId.slice("file-editor:".length) } });
    },
  );

  return <ProblemDebugContext value={{ ...debug, activeProblemId, registerLaunch, launch }}>{children}</ProblemDebugContext>;
}
