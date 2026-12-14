import { createContext } from "react";

export interface EditorStatus { line: number; column: number; cursors: number; overtype: boolean }

export const EditorStatusContext = createContext<(tabId: string, status?: EditorStatus) => void>(() => {});
