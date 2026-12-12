import { createContext } from "react";

export interface EditorStatus { line: number; column: number; cursors: number }

export const EditorStatusContext = createContext<(tabId: string, status?: EditorStatus) => void>(() => {});
