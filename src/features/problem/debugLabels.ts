import { t, type MessageKey } from "../../i18n";
import type { DebugAction, LocalDebug } from "./localDebug";

export const actionLabels = {
  continue: "problemDebugContinue",
  stepOver: "problemDebugStepOver",
  stepInto: "problemDebugStepInto",
  stepOut: "problemDebugStepOut",
} as const satisfies Record<DebugAction, MessageKey>;

const statusLabels = {
  starting: "problemDebugStarting",
  running: "problemDebugRunning",
  paused: "problemDebugPaused",
  finished: "problemDebugFinished",
  failed: "problemDebugFailed",
} as const satisfies Record<LocalDebug["status"], MessageKey>;

export function sessionStatus(state: LocalDebug) {
  if (state.stopping) return t("problemDebugStopping");
  if (state.waitingForInput) return t("terminalWaiting");
  if (state.inspecting && state.status === "paused") return t("problemDebugInspecting");
  if (state.reason === "exception" && state.status === "finished") return t("problemDebugException");
  if (state.status !== "paused") return t(statusLabels[state.status]);
  const line = state.frames?.[0]?.line || state.line;
  if (state.reason === "exception" || state.reason === "signal") {
    const reason = t(state.reason === "signal" ? "problemDebugSignal" : "problemDebugException");
    return line ? `${reason} · ${t("problemDebugPausedAtLine", { line })}` : reason;
  }
  if (!line) return t("problemDebugPaused");
  return t(state.reason === "breakpoint" ? "problemDebugBreakpointHit" : "problemDebugPausedAtLine", { line });
}
