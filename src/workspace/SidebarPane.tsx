import { useId, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import { t } from "../i18n";
import { Icon } from "../shared/Icon";
import { ScrollArea } from "../shared/ui/ScrollArea";
import { SplitSeparator } from "../shared/ui/SplitSeparator";

function SidebarDivider({ body }: { body: RefObject<HTMLDivElement | null> }) {
  const [split, setSplit] = useState<{ upper: HTMLElement; lower: HTMLElement; value: number; max: number }>();
  useLayoutEffect(() => {
    const upper = body.current;
    if (!upper) return;
    let lower: HTMLElement | null = null;

    // The header and minimum content height stay fixed. Only share the extra space.
    function extra(element: HTMLElement) {
      return Math.max(0, element.offsetHeight - parseFloat(getComputedStyle(element).flexBasis));
    }

    const observer = new ResizeObserver(() => {
      let next = upper.parentElement?.nextElementSibling;
      while (next?.matches('.sidebar-pane[data-expanded="false"]')) next = next.nextElementSibling;
      const sibling = next?.querySelector<HTMLElement>(":scope > .sidebar-pane__body") ?? null;
      // Dragging the next divider can change our range without moving this one.
      if (sibling !== lower) {
        if (lower) observer.unobserve(lower);
        lower = sibling;
        if (lower) observer.observe(lower);
      }
      if (!lower) return setSplit(undefined);
      const value = extra(upper);
      const max = value + extra(lower);
      setSplit(max > 0 ? { upper, lower, value, max } : undefined);
    });
    observer.observe(upper);
    return () => observer.disconnect();
  }, [body]);

  if (!split) return null;
  const { upper, lower, value, max } = split;
  function resize(next: number) {
    const first = upper.parentElement;
    const second = lower.parentElement;
    if (!first || !second) return;
    const total = Number(getComputedStyle(first).flexGrow) + Number(getComputedStyle(second).flexGrow);
    const share = Math.max(1, Math.min(total - 1, total * next / max));
    first.style.setProperty("--pane-weight", String(share));
    second.style.setProperty("--pane-weight", String(total - share));
  }
  return <SplitSeparator className="sidebar-pane__divider" orientation="horizontal" label={t("resizePaneHeight")}
    controls={upper.id} min={0} max={max} value={value} onResize={resize} />;
}

interface SidebarPaneProps extends HTMLAttributes<HTMLElement> {
  as?: "section" | "li";
  label: string;
  actions?: ReactNode;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}

export function SidebarPane({ as: Tag = "section", label, actions, expanded, onExpandedChange,
  children, className = "", ...props }: SidebarPaneProps) {
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(true);
  const visible = expanded ?? open;
  return (
    <Tag {...props} className={className ? `sidebar-pane ${className}` : "sidebar-pane"} data-expanded={visible}>
      <header className="sidebar-pane__header">
        <h3>
          <button type="button" className="sidebar-pane__toggle" title={label} aria-expanded={visible}
            aria-controls={id} onClick={() => (onExpandedChange ?? setOpen)(!visible)}>
            <Icon name="chevronRight" size={15} />
            <span className="workbench-sidebar__label">{label}</span>
          </button>
        </h3>
        {actions}
      </header>
      <ScrollArea ref={body} id={id} className="sidebar-pane__body" orientation="vertical" inert={!visible}
        aria-hidden={!visible || undefined}>
        {children}
      </ScrollArea>
      {visible && <SidebarDivider body={body} />}
    </Tag>
  );
}
