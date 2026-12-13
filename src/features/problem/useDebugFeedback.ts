import { sessionStatus } from "./debugLabels";
import type { LocalDebug } from "./localDebug";
import { useDelayedBusy } from "./useDelayedBusy";

export function useDebugFeedback(debug?: LocalDebug) {
  const resuming = debug?.status === "running" && debug.resuming;
  const inspecting = debug?.status === "paused" && debug.inspecting;
  const refreshing = !debug?.stopping && !!(resuming || inspecting || (debug?.status === "paused" && debug.readingVariables));
  const delayed = useDelayedBusy(refreshing);
  const transient = refreshing && !delayed;
  const holdPause = transient && !!(resuming || inspecting);
  const text = debug && sessionStatus(holdPause ? { ...debug, status: "paused", inspecting: false } : debug);
  return { holdPause, transient, text };
}
