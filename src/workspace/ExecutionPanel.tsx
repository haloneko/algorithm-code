import { useContext, useEffect, useRef } from "react";
import { isDebugActive, ProblemDebugContext } from "../features/problem/localDebug";
import type { ProblemRunResult } from "../features/problem/localRun";
import { t } from "../i18n";
import { Icon } from "../shared/Icon";
import { ScrollArea } from "../shared/ui/ScrollArea";

export type ExecutionPanelMode = "run" | "debug";

const runStatus = {
  success: "problemRunSuccess",
  compile_error: "problemRunCompileError",
  runtime_error: "problemRunRuntimeError",
  compile_timeout: "problemRunCompileTimeout",
  runtime_timeout: "problemRunRuntimeTimeout",
  output_limit: "problemRunOutputLimit",
  stopped: "problemRunStopped",
} as const;

export function ExecutionPanel({ mode, run, output, ready, inputClosed, inputError, sequence,
  onInput, onCloseInput, onStop, onClose }: {
  mode: ExecutionPanelMode;
  run?: ProblemRunResult;
  output: { stream: "stdout" | "stderr" | "input"; text: string }[];
  ready: boolean;
  inputClosed: boolean;
  inputError?: string;
  sequence: number;
  onInput: (value: string) => Promise<void>;
  onCloseInput: () => void;
  onStop: () => void;
  onClose: () => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLSpanElement>(null);
  const debug = useContext(ProblemDebugContext)?.state;
  const acceptingInput = mode === "run" && run?.state === "running" && ready && !inputClosed;
  const active = mode === "run" ? run?.state === "running" : isDebugActive(debug);

  useEffect(() => {
    if (input.current) input.current.textContent = "";
  }, [sequence]);
  useEffect(() => {
    if (acceptingInput) input.current?.focus({ preventScroll: true });
  }, [acceptingInput, sequence]);
  useEffect(() => {
    if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [output, run, debug?.stdout, debug?.stderr, debug?.status, mode]);

  return <section className="workbench-execution" aria-label={t("executionPanel")}>
    <div className="workbench-execution__toolbar">
      <span className="workbench-execution__title">{t("executionTerminal")}</span>
      {acceptingInput && <button type="button" aria-label={t("executionEndInput")}
        title={t("executionEndInput")} onClick={onCloseInput}>EOF</button>}
      {active && <button type="button" aria-label={t("problemDebugStop")}
        title={t("problemDebugStop")} onClick={mode === "debug" ? () => debug?.action("stop") : onStop}>
        <Icon name="stop" size={14} />
      </button>}
      <button type="button" className="workbench-execution__close" aria-label={t("close")}
        title={t("close")} onClick={onClose}><Icon name="close" size={14} /></button>
    </div>
    <ScrollArea className="workbench-terminal" viewportRef={viewport} orientation="vertical">
      <pre data-selectable>{mode === "run" ? <>
        {output.map((chunk, index) => <span key={index} data-stream={chunk.stream}>{chunk.text}</span>)}
        {run?.state === "running" && !ready && <span>{`${t("problemRunRunning")}\n`}</span>}
        {run?.state === "complete" && <span className="workbench-terminal__status">
          {`\n${t(runStatus[run.result.status])} · ${t("problemRunDuration", { duration: run.result.durationMs })}\n`}
        </span>}
        {run?.state === "failed" && <span className="workbench-terminal__status">
          {`\n${t("problemRunFailed")} (${run.error})\n`}
        </span>}
        {inputError && <span className="workbench-terminal__error" role="alert">{`${inputError}\n`}</span>}
        {acceptingInput && <><span className="workbench-terminal__prompt" aria-hidden="true">› </span>
          <span ref={input} className="workbench-terminal__editor" role="textbox"
          aria-label={t("executionInput")} contentEditable suppressContentEditableWarning spellCheck={false}
          onKeyDown={(event) => {
            if (event.key.toLowerCase() === "d" && event.ctrlKey) {
              event.preventDefault();
              onCloseInput();
              return;
            }
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            const value = event.currentTarget.textContent ?? "";
            event.currentTarget.textContent = "";
            void onInput(value);
          }} /></>}
      </> : <>
        {debug?.stdout && <span data-stream="stdout">{debug.stdout}</span>}
        {debug?.stderr && <span data-stream="stderr">{debug.stderr}</span>}
        {debug?.errorDetail && <span className="workbench-terminal__error">{`\n${debug.errorDetail}\n`}</span>}
        {debug && <span className="workbench-terminal__status">
          {`\n${t(debug.status === "starting" ? "problemDebugStarting" : debug.status === "running" ? "problemDebugRunning"
            : debug.status === "paused" ? "problemDebugPaused" : debug.status === "failed" ? "problemDebugFailed" : "problemDebugFinished")}\n`}
        </span>}
      </>}</pre>
    </ScrollArea>
  </section>;
}
