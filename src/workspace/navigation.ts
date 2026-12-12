import { useSyncExternalStore } from "react";
import type { WorkspaceTarget } from "./layout";

// The title bar and file session live outside the workbench.
const navigation = new EventTarget();

export function openWorkspaceTarget(target: WorkspaceTarget) {
  navigation.dispatchEvent(new CustomEvent("open", { detail: target }));
}

export function onOpenWorkspaceTarget(open: (target: WorkspaceTarget) => void) {
  const handle = (event: Event) => open((event as CustomEvent<WorkspaceTarget>).detail);
  navigation.addEventListener("open", handle);
  return () => navigation.removeEventListener("open", handle);
}

export function openTerminal() {
  navigation.dispatchEvent(new Event("open-terminal"));
}

export function onOpenTerminal(open: () => void) {
  navigation.addEventListener("open-terminal", open);
  return () => navigation.removeEventListener("open-terminal", open);
}

let closeActiveFile: (() => void) | undefined;

export function registerCloseActiveFile(close: () => void) {
  closeActiveFile = close;
  navigation.dispatchEvent(new Event("close-file-changed"));
  return () => {
    if (closeActiveFile !== close) return;
    closeActiveFile = undefined;
    navigation.dispatchEvent(new Event("close-file-changed"));
  };
}

function subscribeCloseActiveFile(notify: () => void) {
  navigation.addEventListener("close-file-changed", notify);
  return () => navigation.removeEventListener("close-file-changed", notify);
}

export function useCloseActiveFile() {
  return useSyncExternalStore(subscribeCloseActiveFile, () => closeActiveFile);
}
