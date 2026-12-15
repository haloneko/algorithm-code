import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { t } from "../i18n";
import { runErrorCode, runSamples, runStatus, startInteractiveRun, type InteractiveRunSession } from "../features/problem/localRun";
import { useSettings } from "../shared/settings";
import type { ExecutionPanelActions, TerminalStream } from "./executionPanelContext";
import { onOpenTerminal } from "./navigation";
import { terminalOutput } from "./terminalOutput";

interface Run {
  session?: InteractiveRunSession;
  ready?: boolean;
  inputClosed?: boolean;
}

export function useTerminal() {
  const { settings } = useSettings();
  const limit = settings?.terminalScrollbackLines ?? 1_000;
  const [focus, setFocus] = useState(0);
  const [open, setOpen] = useState(false);
  const [{ chunks: output }, dispatch] = useReducer(terminalOutput, { chunks: [], limit });
  const [program, setProgram] = useState<Run>();
  const [runningSamples, setRunningSamples] = useState(false);
  const history = useRef<string[]>([]);
  const show = useCallback(() => {
    setOpen(true);
    setFocus((value) => value + 1);
  }, []);
  useEffect(() => onOpenTerminal(show), [show]);
  useEffect(() => dispatch({ type: "resize", limit }), [limit]);

  const write = useCallback((stream: TerminalStream, text: string) => {
    dispatch({ type: "write", stream, text });
  }, []);

  const run = useCallback<ExecutionPanelActions["run"]>(async (language, source, sourcePath) => {
    show();
    setProgram({});
    try {
      const session = await startInteractiveRun(language, source, (event) => {
        if (event.type === "ready") setProgram((current) => ({ ...current, ready: true }));
        if (event.type === "output") write(event.stream, event.text);
      }, sourcePath);
      setProgram((current) => ({ ...current, session }));
      const result = await session.finished;
      if (result.state === "failed") {
        write("error", `${t("problemRunFailed")} (${result.error})`);
      } else {
        const { status, durationMs } = result.result;
        write("status", `${t(runStatus[status])} · ${t("problemRunDuration", { duration: durationMs })}`);
      }
    } catch (error) {
      write("error", `${t("problemRunFailed")} (${runErrorCode(error)})`);
    } finally {
      setProgram(undefined);
    }
  }, [show, write]);

  const runBatch = useCallback<typeof runSamples>(async (...args) => {
    setRunningSamples(true);
    try {
      await runSamples(...args);
    } finally {
      setRunningSamples(false);
    }
  }, []);
  const running = Boolean(program) || runningSamples;
  const actions = useMemo(() => ({ show, write, run, running, runningSamples, runSamples: runBatch }),
    [show, write, run, running, runningSamples, runBatch]);
  const session = program?.session;
  return {
    actions, open, focus, output, program, history,
    close: () => setOpen(false),
    clear: () => dispatch({ type: "clear" }),
    stop: () => session?.stop().catch((error) => write("error", runErrorCode(error))),
    async input(text: string | null) {
      if (!session) return;
      if (text !== null) return session.input(text);
      await session.closeInput();
      setProgram((current) => current?.session === session ? { ...current, inputClosed: true } : current);
    },
  };
}
