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
