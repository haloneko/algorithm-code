import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n";
import { commands, shortcutFor, type CommandHandlers, type TitledCommandId } from "./commands";
import { formatShortcut, registerShortcutScope } from "./keybindings";
import { useSettings } from "./settings";
import { ScrollArea } from "./ui/ScrollArea";
import { useMenuMotion } from "./ui/useMenuMotion";
import "./ui/floating-surface.css";
import "./context-menu.css";

// In display order. A present command without a handler is shown disabled.
export type MenuCommands = Partial<Record<TitledCommandId, () => void>>;
export type MenuEntry = {
  run?: () => void;
  separated?: boolean;
} & ({ command: TitledCommandId; label?: string } | { id: string; label: string });

export function commandEntries(items: MenuCommands, separateBefore?: TitledCommandId): MenuEntry[] {
  return (Object.keys(items) as TitledCommandId[]).map((command) => ({
    command, run: items[command], separated: command === separateBefore,
  }));
}

interface ContextMenuProps {
  x: number;
  y: number;
  label: string;
  entries: readonly MenuEntry[];
  anchor?: HTMLElement | null;
  editorShortcuts?: CommandHandlers<"editor">;
  onDismiss: (restoreFocus: boolean) => void;
}

export function ContextMenu({ x, y, label, entries, anchor, editorShortcuts, onDismiss }: ContextMenuProps) {
  const menu = useRef<HTMLDivElement>(null);
  const menuRef = useMenuMotion(menu);
  const [keyboardNavigation, setKeyboardNavigation] = useState(false);
  const { settings } = useSettings();

  useLayoutEffect(() => {
    if (menu.current && editorShortcuts) return registerShortcutScope(menu.current, "editor", editorShortcuts);
  }, [editorShortcuts]);

  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;

    const gap = 4;
    const { offsetWidth: width, offsetHeight: height } = element;
    const left = Math.max(gap, Math.min(x, window.innerWidth - width - gap));
    const top = Math.max(gap, Math.min(y, window.innerHeight - height - gap));
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
    const originX = x - left > width / 2 ? "right" : "left";
    const originY = y - top > height / 2 ? "bottom" : "top";
    element.style.transformOrigin = `${originX} ${originY}`;
    const active = document.activeElement;
    if (!element.contains(active) || active?.matches("button:disabled")) {
      const first = element.querySelector<HTMLButtonElement>("button:enabled") ?? element;
      first.focus({ preventScroll: true });
    }
  }, [entries, settings?.keybindings, x, y]);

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
    setKeyboardNavigation(true);
    items[next]?.focus();
  }

  return createPortal(
    <ScrollArea ref={menuRef} className="floating-surface menu-surface context-menu" role="menu" aria-label={label} tabIndex={-1}
      data-keyboard={keyboardNavigation || undefined}
      onPointerMove={keyboardNavigation ? () => setKeyboardNavigation(false) : undefined}
      orientation="vertical" focusScrollbar={false} onKeyDown={handleKeyDown}>
      {entries.map((entry) => {
        const { run, separated } = entry;
        const id = "command" in entry ? entry.command : entry.id;
        const text = "command" in entry ? entry.label ?? t(commands[entry.command].titleKey) : entry.label;
        const shortcut = "command" in entry ? shortcutFor(entry.command, settings?.keybindings) : null;
        const shortcutLabel = shortcut && formatShortcut(shortcut);
        return (
          <button key={id} type="button" role="menuitem" tabIndex={-1}
            className={separated ? "context-menu__separated" : undefined}
            aria-keyshortcuts={run ? shortcutLabel?.replace(/^Ctrl\+/, "Control+") : undefined}
            disabled={!run}
            onClick={() => {
              onDismiss(false);
              run?.();
            }}>
            <span>{text}</span>
            {shortcutLabel && <span className="context-menu__shortcut" aria-hidden="true">{shortcutLabel}</span>}
          </button>
        );
      })}
    </ScrollArea>,
    document.body,
  );
}
