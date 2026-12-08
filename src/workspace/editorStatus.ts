import { createContext } from "react";

export interface EditorStatus { line: number; column: number }

export const EditorStatusContext = createContext<(tabId: string, status?: EditorStatus) => void>(() => {});
