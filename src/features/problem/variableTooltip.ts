type Bounds = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

export function variableTooltipLayout(area: Bounds, pointer: { x: number; y: number }) {
  // Leave the vertical path below the pointer clear, even for very long values.
  const gap = 6;
  const left = Math.max(pointer.x + gap, area.left);
  const top = pointer.y + gap;
  const maxWidth = Math.min(480, area.right - left);
  const limit = Math.floor((area.bottom - area.top) / 3);
  if (maxWidth < 40 || limit < 24 || pointer.y < area.top || pointer.y > area.bottom) return;
  const below = Math.floor(area.bottom - top);
  if (below >= 40) return { left, top, maxWidth, maxHeight: Math.min(limit, below) };

  // At the bottom edge, keep the same clear path and open above the pointer.
  const bottom = pointer.y - gap;
  return { left, bottom, maxWidth, maxHeight: Math.min(limit, bottom - area.top) };
}
