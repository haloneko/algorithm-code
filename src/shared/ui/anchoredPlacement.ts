type AnchorBounds = Pick<DOMRect, "left" | "width" | "top" | "bottom">;

export function horizontalPlacement(anchor: AnchorBounds, viewportWidth: number, preferredWidth: number,
  gap: number, align: "start" | "center") {
  const width = Math.min(preferredWidth, Math.max(0, viewportWidth - 2 * gap));
  const preferredLeft = align === "start" ? anchor.left : anchor.left + (anchor.width - width) / 2;
  const left = Math.max(gap, Math.min(preferredLeft, viewportWidth - width - gap));
  return { width, left };
}

export function verticalPlacement(anchor: AnchorBounds, viewportHeight: number, preferredHeight: number,
  heightLimit: number, gap: number) {
  const below = Math.max(0, viewportHeight - anchor.bottom - 2 * gap);
  const above = Math.max(0, anchor.top - 2 * gap);
  const opensAbove = preferredHeight > below && above > below;
  return {
    opensAbove,
    maxHeight: Math.min(heightLimit, opensAbove ? above : below),
    top: opensAbove ? "auto" : `${anchor.bottom + gap}px`,
    bottom: opensAbove ? `${viewportHeight - anchor.top + gap}px` : "auto",
  };
}
