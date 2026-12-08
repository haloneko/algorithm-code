import { SplitSeparator } from "../shared/ui/SplitSeparator";
import type { SplitFrame } from "./layout";

interface PaneSeparatorProps {
  frame: SplitFrame;
  className: string;
  labels: { resizeWidth: string; resizeHeight: string };
  focusOnPointerDown?: boolean;
  controls: string;
  onResize: (ratio: number) => void;
}

export function PaneSeparator({ frame, className, labels, controls, focusOnPointerDown, onResize }: PaneSeparatorProps) {
  const { axis, bounds, ratio, minRatio, maxRatio } = frame;
  const sideBySide = axis === "horizontal";
  const span = sideBySide ? bounds.width : bounds.height;

  return (
    <SplitSeparator className={className} focusOnPointerDown={focusOnPointerDown}
      label={sideBySide ? labels.resizeWidth : labels.resizeHeight}
      orientation={sideBySide ? "vertical" : "horizontal"} controls={controls}
      value={ratio} min={minRatio} max={maxRatio} pixelsPerUnit={span} onResize={onResize}
      style={sideBySide
        ? { left: bounds.x + span * ratio, top: bounds.y, height: bounds.height }
        : { left: bounds.x, top: bounds.y + span * ratio, width: bounds.width }} />
  );
}
