import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n";
import { runErrorCode, startInteractiveRun, type InteractiveRunSession } from "../features/problem/localRun";
import type { ExecutionPanelActions, TerminalStream } from "./executionPanelContext";
import { onOpenTerminal } from "./navigation";

const runStatus = {
  success: "problemRunSuccess",
  compile_error: "problemRunCompileError",
  runtime_error: "problemRunRuntimeError",
  compile_timeout: "problemRunCompileTimeout",
  runtime_timeout: "problemRunRuntimeTimeout",
  output_limit: "problemRunOutputLimit",
  stopped: "problemRunStopped",
} as const;

interface Run {
  session?: InteractiveRunSession;
  ready?: boolean;
  inputClosed?: boolean;
}

interface Chunk {
  stream: TerminalStream;
  text: string;
}

export function useTerminal() {
  const [focus, setFocus] = useState(0);
  const [open, setOpen] = useState(false);
  const [output, setOutput] = useState<Chunk[]>([]);
  const [program, setProgram] = useState<Run>();
  const history = useRef<string[]>([]);
  const show = useCallback(() => {
    setOpen(true);
    setFocus((value) => value + 1);
  }, []);
  useEffect(() => onOpenTerminal(show), [show]);

  const write = useCallback((stream: TerminalStream, text: string) => {
    if (!text) return;
    setOutput((chunks) => {
      const last = chunks.at(-1);
      if ((stream === "stdout" || stream === "stderr") && last?.stream === stream && last.text.length < 8192) {
        return [...chunks.slice(0, -1), { stream, text: last.text + text }];
      }
      return [...chunks.slice(-999), { stream, text }];
    });
  }, []);

  const run = useCallback<ExecutionPanelActions["run"]>(async (language, source) => {
    show();
    setProgram({});
    try {
      const session = await startInteractiveRun(language, source, (event) => {
        if (event.type === "ready") setProgram((current) => ({ ...current, ready: true }));
        if (event.type === "output") write(event.stream, event.text);
      });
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

  const running = Boolean(program);
  const actions = useMemo(() => ({ show, write, run, running }), [show, write, run, running]);
  const session = program?.session;
  return {
    actions, open, focus, output, program, history,
    close: () => setOpen(false),
    clear: () => setOutput([]),
    stop: () => session?.stop().catch((error) => write("error", runErrorCode(error))),
    async input(text: string | null) {
      if (!session) return;
      if (text !== null) return session.input(text);
      await session.closeInput();
      setProgram((current) => current?.session === session ? { ...current, inputClosed: true } : current);
    },
  };
}
