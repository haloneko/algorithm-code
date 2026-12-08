import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import type { LayoutAction, PaneFrame, PaneId } from "./layout";
import { edgeScrollVelocity, splitAt, type DragDestination, type DragPoint, type PreviewSplit } from "./tabDragGeometry";

export interface TabDropHit {
  pane: PaneId;
  strip: boolean;
  viewport?: HTMLElement | null;
  tab?: HTMLElement | null;
  anchor?: string;
  region: HTMLElement;
}

interface DragSession {
  pointerId: number;
  from: PaneId;
  tabId: string;
  origin: DragPoint;
  point: DragPoint;
  dragging: boolean;
  container?: HTMLElement;
}

export type TabHitTest = (container: HTMLElement, point: DragPoint) => TabDropHit | null;

function edgeScrollAt(hit: TabDropHit | null, { clientX, clientY }: DragPoint) {
  const viewport = hit?.viewport;
  if (!viewport) return null;

  const limit = viewport.scrollWidth - viewport.clientWidth;
  if (limit <= 0) return null;

  const velocity = edgeScrollVelocity(viewport.getBoundingClientRect(), { clientX, clientY }, viewport.scrollLeft, limit);
  return velocity ? { viewport, velocity } : null;
}

function destinationAt(
  hit: TabDropHit | null,
  point: DragPoint,
  drag: DragSession,
  frames: ReadonlyMap<PaneId, PaneFrame>,
  previewSplit: PreviewSplit,
): DragDestination | null {
  if (!hit) return null;

  const { region, pane, tab } = hit;
  const frame = frames.get(pane);
  if (!frame) return null;
  if (hit.strip) {
    const bounds = tab?.getBoundingClientRect();
    return {
      type: "place",
      placement: {
        pane,
        anchor: hit.anchor ?? null,
        after: bounds ? point.clientX >= bounds.left + bounds.width / 2 : false,
      },
    };
  }

  if (pane !== drag.from || frame.pane.tabs.length > 1) {
    const split = splitAt(region.getBoundingClientRect(), point, frame.bounds, {
      type: "split", from: drag.from, target: pane, tabId: drag.tabId,
    }, previewSplit);
    if (split) return split;
  }
  return { type: "content", pane };
}

function sameDestination(a: DragDestination | null, b: DragDestination | null) {
  if (!a || !b) return a === b;
  if (a.type === "split" && b.type === "split") {
    return a.pane === b.pane && a.edge === b.edge && a.bounds.x === b.bounds.x && a.bounds.y === b.bounds.y &&
      a.bounds.width === b.bounds.width && a.bounds.height === b.bounds.height;
  }
  if (a.type === "content" && b.type === "content") return a.pane === b.pane;
  if (a.type !== "place" || b.type !== "place") return false;
  return a.placement.pane === b.placement.pane &&
    a.placement.anchor === b.placement.anchor && a.placement.after === b.placement.after;
}

export function useTabDrag(
  dispatch: (action: Extract<LayoutAction, { type: "place" | "split" }>) => void,
  frames: ReadonlyMap<PaneId, PaneFrame>, previewSplit: PreviewSplit, hitAt: TabHitTest,
) {
  const session = useRef<DragSession | null>(null);
  const scrollFrame = useRef<number | null>(null);
  const geometry = useRef({ frames, previewSplit });
  const suppressClick = useRef(false);
  const [draggedTabId, setDraggedTabId] = useState<string>();
  const [destination, setDestination] = useState<DragDestination | null>(null);

  useLayoutEffect(() => {
    geometry.current = { frames, previewSplit };
    const drag = session.current;
    if (drag && !frames.get(drag.from)?.pane.tabs.includes(drag.tabId)) clear();
    else if (drag?.dragging && drag.container) updateDestination(hitAt(drag.container, drag.point), drag);
  }, [frames, previewSplit, draggedTabId]);

  useLayoutEffect(() => {
    function handleBlur() {
      if (session.current) clear();
    }

    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("blur", handleBlur);
      stopScrolling();
    };
  }, []);

  function stopScrolling() {
    if (scrollFrame.current === null) return;
    cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = null;
  }

  function updateDestination(hit: TabDropHit | null, drag: DragSession) {
    const { frames, previewSplit } = geometry.current;
    const next = destinationAt(hit, drag.point, drag, frames, previewSplit);
    setDestination((previous) => sameDestination(previous, next) ? previous : next);
  }

  function scheduleScroll(container: HTMLElement, previousTime = performance.now()) {
    if (scrollFrame.current !== null) return;

    scrollFrame.current = requestAnimationFrame((time) => {
      scrollFrame.current = null;
      const drag = session.current;
      if (!drag?.dragging) return;

      const hit = hitAt(container, drag.point);
      const edge = edgeScrollAt(hit, drag.point);
      if (!edge) {
        updateDestination(hit, drag);
        return;
      }

      const { viewport, velocity } = edge;
      const previousOffset = viewport.scrollLeft;
      // Bound long frames and keep the step above the scroll offset's pixel rounding.
      const step = Math.max(1, Math.round(Math.abs(velocity) * Math.min(time - previousTime, 32) / 1000));
      viewport.scrollLeft += Math.sign(velocity) * step;
      updateDestination(hitAt(container, drag.point), drag);
      if (viewport.scrollLeft !== previousOffset) scheduleScroll(container, time);
    });
  }

  function start(event: PointerEvent<HTMLButtonElement>, from: PaneId, tabId: string) {
    if (event.button !== 0 || !event.isPrimary || session.current) return;
    const point = { clientX: event.clientX, clientY: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    session.current = {
      pointerId: event.pointerId,
      from,
      tabId,
      origin: point,
      point,
      dragging: false,
    };
  }

  function track(event: PointerEvent<HTMLElement>) {
    const drag = session.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const point = { clientX: event.clientX, clientY: event.clientY };
    if (!drag.dragging) {
      if (Math.hypot(point.clientX - drag.origin.clientX, point.clientY - drag.origin.clientY) < 5) return;
      drag.dragging = true;
      setDraggedTabId(drag.tabId);
    }

    drag.point = point;
    drag.container = event.currentTarget;
    const hit = hitAt(event.currentTarget, point);
    updateDestination(hit, drag);
    if (edgeScrollAt(hit, point)) scheduleScroll(event.currentTarget);
    else stopScrolling();
  }

  function clear() {
    stopScrolling();
    session.current = null;
    setDraggedTabId(undefined);
    setDestination(null);
  }

  function finish(event: PointerEvent<HTMLElement>) {
    const drag = session.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    clear();
    if (!drag.dragging) return;

    suppressClick.current = true;
    const { frames, previewSplit } = geometry.current;
    const target = destinationAt(hitAt(event.currentTarget, event), event, drag, frames, previewSplit);
    if (target?.type === "split") {
      dispatch({ type: "split", from: drag.from, target: target.pane, tabId: drag.tabId, edge: target.edge });
    } else if (target?.type === "place") {
      dispatch({ type: "place", from: drag.from, tabId: drag.tabId, destination: target.placement });
    } else if (target?.type === "content" && target.pane !== drag.from) {
      dispatch({ type: "place", from: drag.from, tabId: drag.tabId,
        destination: { pane: target.pane, anchor: null, after: false } });
    }
  }

  function cancel(event: PointerEvent<HTMLElement>) {
    if (session.current?.pointerId === event.pointerId) clear();
  }

  function onClickCapture(event: MouseEvent<HTMLElement>) {
    if (!suppressClick.current || event.detail === 0) return;
    suppressClick.current = false;
    event.stopPropagation();
    event.preventDefault();
  }

  return {
    start,
    track,
    finish,
    cancel,
    destination,
    draggedTabId,
    onClickCapture,
    onPointerDownCapture: () => { suppressClick.current = false; },
  };
}
