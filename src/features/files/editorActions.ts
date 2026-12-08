import { createContext } from "react";

export interface EditorActions {
  run(): void;
  debug(): void;
  disabled: boolean;
}

export const EditorActionsContext = createContext<(tabId: string, actions?: EditorActions) => void>(() => {});
