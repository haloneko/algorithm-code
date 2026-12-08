import type { LayoutAction, PaneBounds, PaneId, SplitEdge, TabDestination } from "./layout";

type SplitAction = Extract<LayoutAction, { type: "split" }>;
export type PreviewSplit = (action: SplitAction, targetBounds: PaneBounds) => PaneBounds | undefined;

export type DragDestination =
  | { type: "place"; placement: TabDestination }
  | { type: "content"; pane: PaneId }
  | { type: "split"; pane: PaneId; edge: SplitEdge; bounds: PaneBounds };

export interface DragPoint {
  clientX: number;
  clientY: number;
}

export function edgeScrollVelocity(
  bounds: Pick<DOMRect, "left" | "right" | "top" | "bottom" | "width">,
  { clientX, clientY }: DragPoint, scrollLeft: number, limit: number,
) {
  if (clientY < bounds.top || clientY >= bounds.bottom) return 0;
  const left = clientX - bounds.left;
  const right = bounds.right - clientX;
  const distance = Math.min(left, right);
  // Keep a neutral middle area even in a narrow split pane.
  const edgeWidth = Math.min(40, bounds.width / 4);
  if (distance < 0 || distance >= edgeWidth) return 0;

  const direction = left < right ? -1 : 1;
  if (direction < 0 ? scrollLeft <= 0 : scrollLeft >= limit) return 0;

  return direction * (160 + 560 * (1 - distance / edgeWidth));
}

export function splitAt(
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  { clientX, clientY }: DragPoint,
  targetBounds: PaneBounds,
  action: Omit<SplitAction, "edge">,
  previewSplit: PreviewSplit,
): Extract<DragDestination, { type: "split" }> | undefined {
  const horizontal = (clientX - rect.left) / rect.width;
  const vertical = (clientY - rect.top) / rect.height;
  const distances = { left: horizontal, right: 1 - horizontal, top: vertical, bottom: 1 - vertical };
  let closest: Extract<DragDestination, { type: "split" }> | undefined;
  let threshold = 0.24;
  for (const edge of ["left", "right", "top", "bottom"] as const) {
    if (distances[edge] < threshold) {
      const bounds = previewSplit({ ...action, edge }, targetBounds);
      if (bounds) {
        threshold = distances[edge];
        closest = { type: "split", pane: action.target, edge, bounds };
      }
    }
  }
  return closest;
}
