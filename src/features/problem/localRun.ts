import { Channel, invoke } from "@tauri-apps/api/core";
import type { CodeLanguage } from "../../shared/codeLanguages";

export type RunStatus = "success" | "compile_error" | "runtime_error" | "compile_timeout" | "runtime_timeout" | "output_limit" | "stopped";

export const runStatus = {
  success: "problemRunSuccess",
  compile_error: "problemRunCompileError",
  runtime_error: "problemRunRuntimeError",
  compile_timeout: "problemRunCompileTimeout",
  runtime_timeout: "problemRunRuntimeTimeout",
  output_limit: "problemRunOutputLimit",
  stopped: "problemRunStopped",
} as const satisfies Record<RunStatus, string>;

export interface RunResult {
  status: RunStatus;
  faultLine?: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  exitCode: number | null;
}

export type LocalRun =
  | { state: "complete"; language: CodeLanguage; result: RunResult }
  | { state: "failed"; error: string };

export type InteractiveRunEvent =
  | { type: "ready" }
  | { type: "output"; stream: "stdout" | "stderr"; text: string }
  | { type: "finished"; result: RunResult }
  | { type: "failed"; error: { code: string; message: string } };

export interface InteractiveRunSession {
  finished: Promise<LocalRun>;
  input(text: string): Promise<void>;
  closeInput(): Promise<void>;
  stop(): Promise<void>;
}

export function runErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code : "run_failed";
}

export async function runSamples(
  language: CodeLanguage, source: string, inputs: string[], report: (result: RunResult) => void,
  pythonImports?: string, sourcePath?: string,
) {
  const onResult = new Channel<RunResult | null>();
  // Large channel messages can arrive after the command has returned.
  const delivered = new Promise<void>((resolve) => {
    onResult.onmessage = (result) => result === null ? resolve() : report(result);
  });
  await invoke("run_samples", { language, source, sourcePath, inputs, onResult, pythonImports });
  await delivered;
}

export function stopSamples() {
  return invoke<void>("stop_samples");
}

export async function startInteractiveRun(
  language: CodeLanguage, source: string,
  onEvent: (event: InteractiveRunEvent) => void,
  sourcePath?: string,
): Promise<InteractiveRunSession> {
  let resolveFinished!: (result: LocalRun) => void;
  const finished = new Promise<LocalRun>((resolve) => { resolveFinished = resolve; });
  const on_event = new Channel<InteractiveRunEvent>();
  on_event.onmessage = (event) => {
    onEvent(event);
    if (event.type === "finished") resolveFinished({ state: "complete", language, result: event.result });
    if (event.type === "failed") resolveFinished({ state: "failed", error: event.error.code });
  };
  const sessionId = await invoke<number>("interactive_run_start", { language, source, sourcePath, onEvent: on_event });
  return {
    finished,
    input: (text) => invoke("interactive_run_input", { sessionId, text }),
    closeInput: () => invoke("interactive_run_close_input", { sessionId }),
    stop: () => invoke("interactive_run_stop", { sessionId }),
  };
}
