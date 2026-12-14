import { useSyncExternalStore } from "react";
import type { WorkspaceTarget } from "./layout";

// The title bar and file session live outside the workbench.
const navigation = new EventTarget();

interface OpenRequest {
  target: WorkspaceTarget;
  previewOf?: WorkspaceTarget;
}

export function openWorkspaceTarget(target: WorkspaceTarget, previewOf?: WorkspaceTarget) {
  navigation.dispatchEvent(new CustomEvent<OpenRequest>("open", { detail: { target, previewOf } }));
}

export function onOpenWorkspaceTarget(open: typeof openWorkspaceTarget) {
  const handle = (event: Event) => {
    const { target, previewOf } = (event as CustomEvent<OpenRequest>).detail;
    open(target, previewOf);
  };
  navigation.addEventListener("open", handle);
  return () => navigation.removeEventListener("open", handle);
}

export function notifyDeletedDocument(id: string) {
  navigation.dispatchEvent(new CustomEvent("deleted-document", { detail: id }));
}

export function onDeletedDocument(close: (id: string) => void) {
  const handle = (event: Event) => close((event as CustomEvent<string>).detail);
  navigation.addEventListener("deleted-document", handle);
  return () => navigation.removeEventListener("deleted-document", handle);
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
