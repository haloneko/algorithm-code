import { createContext } from "react";
import type { runSamples } from "../features/problem/localRun";
import type { CodeLanguage } from "../shared/codeLanguages";

export interface ExecutionPanelActions {
  running: boolean;
  runningSamples: boolean;
  runSamples: typeof runSamples;
  run(language: CodeLanguage, source: string, sourcePath?: string): Promise<void>;
  show(): void;
  write(stream: TerminalStream, text: string): void;
}

export type TerminalStream = "stdout" | "stderr" | "input" | "command" | "status" | "error" | "help";

export const ExecutionPanelContext = createContext<ExecutionPanelActions>({
  running: false,
  runningSamples: false,
  runSamples: async () => {},
  run: async () => {},
  show: () => {},
  write: () => {},
});
