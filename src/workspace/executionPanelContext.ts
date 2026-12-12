import { createContext } from "react";
import type { CodeLanguage } from "../shared/codeLanguages";

export interface ExecutionPanelActions {
  running: boolean;
  run(language: CodeLanguage, source: string): Promise<void>;
  show(): void;
  write(stream: TerminalStream, text: string): void;
}

export type TerminalStream = "stdout" | "stderr" | "input" | "command" | "status" | "error" | "help";

export const ExecutionPanelContext = createContext<ExecutionPanelActions>({
  running: false,
  run: async () => {},
  show: () => {},
  write: () => {},
});
