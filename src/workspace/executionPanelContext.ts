import { createContext } from "react";
import type { CodeLanguage } from "../shared/codeLanguages";

export interface ExecutionPanelActions {
  run(tabId: string, language: CodeLanguage, source: string): Promise<void>;
  debug(tabId: string): void;
}

export const ExecutionPanelContext = createContext<ExecutionPanelActions>({
  run: async () => {},
  debug: () => {},
});
