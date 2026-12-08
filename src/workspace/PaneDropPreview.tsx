import type { PaneFrame, PaneId } from "./layout";
import type { DragDestination } from "./tabDragGeometry";

export function PaneDropPreview({ destination, frames }: {
  destination: DragDestination | null;
  frames: ReadonlyMap<PaneId, PaneFrame>;
}) {
  const bounds = destination?.type === "split" ? destination.bounds
    : destination?.type === "content" ? frames.get(destination.pane)?.bounds : undefined;
  if (!bounds) return null;

  return <div className="pane-drop-preview" aria-hidden="true" style={{
    insetInlineStart: bounds.x, insetBlockStart: bounds.y, inlineSize: bounds.width, blockSize: bounds.height,
  }} />;
}
