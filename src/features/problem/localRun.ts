import { Channel, invoke } from "@tauri-apps/api/core";
import type { CodeLanguage } from "../../shared/codeLanguages";

export type RunStatus = "success" | "compile_error" | "runtime_error" | "compile_timeout" | "runtime_timeout" | "output_limit" | "stopped";

export interface RunResult {
  status: RunStatus;
  stdout: string;
  stderr: string;
  durationMs: number;
  exitCode: number | null;
}

export type LocalRun =
  | { state: "complete"; language: CodeLanguage; result: RunResult }
  | { state: "failed"; error: string };

export type ProblemRunResult = LocalRun | { state: "running" };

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

export async function startInteractiveRun(
  language: CodeLanguage, source: string,
  onEvent: (event: InteractiveRunEvent) => void,
): Promise<InteractiveRunSession> {
  let resolveFinished!: (result: LocalRun) => void;
  const finished = new Promise<LocalRun>((resolve) => { resolveFinished = resolve; });
  const on_event = new Channel<InteractiveRunEvent>();
  on_event.onmessage = (event) => {
    onEvent(event);
    if (event.type === "finished") resolveFinished({ state: "complete", language, result: event.result });
    if (event.type === "failed") resolveFinished({ state: "failed", error: event.error.code });
  };
  const sessionId = await invoke<number>("interactive_run_start", { language, source, onEvent: on_event });
  return {
    finished,
    input: (text) => invoke("interactive_run_input", { sessionId, text }),
    closeInput: () => invoke("interactive_run_close_input", { sessionId }),
    stop: () => invoke("interactive_run_stop", { sessionId }),
  };
}
