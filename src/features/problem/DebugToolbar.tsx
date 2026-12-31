import { useRef, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n";
import { Icon, type IconName } from "../../shared/Icon";
import { actionLabels } from "./debugLabels";
import { canLoadDebugVariables, isExceptionStop, type DebugAction, type LocalDebug } from "./localDebug";
import { useDebugFeedback } from "./useDebugFeedback";
import "./debug-toolbar.css";

const steps = Object.keys(actionLabels) as DebugAction[];
const icons = { continue: "debugContinue", stepOver: "stepOver", stepInto: "stepInto", stepOut: "stepOut" } as const satisfies Record<DebugAction, IconName>;

export function DebugToolbar({ state }: { state: LocalDebug }) {
  const bar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const { transient } = useDebugFeedback(state);
  const canResume = (action: DebugAction) => canLoadDebugVariables(state) && !state.readingVariables &&
    (action === "continue" || !isExceptionStop(state));

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!bar.current || event.button !== 0 || !event.isPrimary) return;
    const { left, top } = bar.current.getBoundingClientRect();
    drag.current = { id: event.pointerId, x: event.clientX - left, y: event.clientY - top };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const offset = drag.current;
    if (!bar.current || !offset || event.pointerId !== offset.id) return;
    bar.current.style.setProperty("--drag-x", (event.clientX - offset.x) + "px");
    bar.current.style.setProperty("--drag-y", (event.clientY - offset.y) + "px");
  }

  return createPortal(
    <div className="debug-toolbar" ref={bar} role="group" aria-label={t("problemDebugControls")}
      data-refreshing={transient || undefined}>
      <div className="debug-toolbar__grip" aria-hidden="true" title={t("problemDebugMove")}
        onPointerDown={begin} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}
        onDoubleClick={() => {
          bar.current?.style.removeProperty("--drag-x");
          bar.current?.style.removeProperty("--drag-y");
        }} />
      {steps.map(action => (
        <button key={action} type="button" title={t(actionLabels[action])} aria-label={t(actionLabels[action])}
          aria-disabled={!canResume(action) || undefined} onClick={() => { if (canResume(action)) state.action(action); }}>
          <Icon name={icons[action]} size={18} />
        </button>
      ))}
      <button type="button" className="debug-toolbar__restart" title={t("problemDebugRestart")}
        aria-label={t("problemDebugRestart")} disabled={state.stopping} onClick={() => state.action("restart")}>
        <Icon name="debugRestart" size={18} />
      </button>
      <button type="button" className="debug-toolbar__stop" title={t("problemDebugStop")}
        aria-label={t("problemDebugStop")} disabled={state.stopping} onClick={() => state.action("stop")}>
        <Icon name="stop" size={21} />
      </button>
    </div>, document.body,
  );
}
