import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n";
import { commands, shortcutFor, type TitledCommandId } from "./commands";
import { formatShortcut } from "./keybindings";
import { useSettings } from "./settings";
import { ScrollArea } from "./ui/ScrollArea";
import "./ui/floating-surface.css";
import "./context-menu.css";

// In display order. A present command without a handler is shown disabled.
export type MenuCommands = Partial<Record<TitledCommandId, () => void>>;
export interface MenuEntry {
  id: string;
  label: string;
  shortcut?: string;
  run?: () => void;
  separated?: boolean;
}

interface ContextMenuProps {
  x: number;
  y: number;
  label: string;
  items?: MenuCommands;
  entries?: readonly MenuEntry[];
  anchor?: HTMLElement | null;
  onDismiss: (restoreFocus: boolean) => void;
}

export function ContextMenu({ x, y, label, items, entries, anchor, onDismiss }: ContextMenuProps) {
  const menu = useRef<HTMLDivElement>(null);
  const { settings } = useSettings();

  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;

    const gap = 4;
    const { offsetWidth: width, offsetHeight: height } = element;
    const left = Math.max(gap, Math.min(x, window.innerWidth - width - gap));
    const top = Math.max(gap, Math.min(y, window.innerHeight - height - gap));
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
    const originX = Math.max(0, Math.min(width, x - left));
    const originY = Math.max(0, Math.min(height, y - top));
    element.style.transformOrigin = `${originX}px ${originY}px`;
    const active = document.activeElement;
    if (!element.contains(active) || active?.matches("button:disabled")) {
      const first = element.querySelector<HTMLButtonElement>("button:enabled") ?? element;
      first.focus({ preventScroll: true });
    }
  }, [items, entries, settings?.keybindings, x, y]);

  useEffect(() => {
    const dismiss = () => onDismiss(false);
    const dismissOutside = (event: Event) => {
      const element = menu.current;
      if (element && event.target instanceof Node && !element.contains(event.target) &&
        !anchor?.contains(event.target)) dismiss();
    };

    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("scroll", dismissOutside, { capture: true, passive: true });
    window.addEventListener("blur", dismiss);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("scroll", dismissOutside, true);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("resize", dismiss);
    };
  }, [anchor, onDismiss]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onDismiss(true);
      return;
    }

    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const index = items.findIndex((item) => item === document.activeElement);
    const last = items.length - 1;
    let next: number;
    switch (event.key) {
      case "ArrowUp": next = index <= 0 ? last : index - 1; break;
      case "ArrowDown": next = index >= last ? 0 : index + 1; break;
      case "Home": next = 0; break;
      case "End": next = last; break;
      default: return;
    }

    event.preventDefault();
    items[next]?.focus();
  }

  return createPortal(
    <ScrollArea ref={menu} className="floating-surface context-menu" role="menu" aria-label={label} tabIndex={-1}
      orientation="vertical" focusScrollbar={false} onKeyDown={handleKeyDown}>
      {(entries ?? []).map(({ id, label: text, shortcut, run, separated }) => (
        <button key={id} type="button" role="menuitem" tabIndex={-1}
          className={separated ? "context-menu__separated" : undefined}
          aria-keyshortcuts={run ? shortcut?.replace(/^Ctrl\+/, "Control+") : undefined}
          disabled={!run} onClick={() => { onDismiss(false); run?.(); }}>
          <span>{text}</span>
          {shortcut && <span className="context-menu__shortcut" aria-hidden="true">{shortcut}</span>}
        </button>
      ))}
      {(Object.keys(items ?? {}) as TitledCommandId[]).map((id) => {
        const run = items?.[id];
        const shortcut = shortcutFor(id, settings?.keybindings);
        const shortcutLabel = shortcut && formatShortcut(shortcut);
        return (
          <button key={id} type="button" role="menuitem" tabIndex={-1}
            aria-keyshortcuts={run ? shortcutLabel?.replace(/^Ctrl\+/, "Control+") : undefined}
            disabled={!run}
            onClick={() => {
              onDismiss(false);
              run?.();
            }}>
            <span>{t(commands[id].titleKey)}</span>
            {shortcutLabel && <span className="context-menu__shortcut" aria-hidden="true">{shortcutLabel}</span>}
          </button>
        );
      })}
    </ScrollArea>,
    document.body,
  );
}
