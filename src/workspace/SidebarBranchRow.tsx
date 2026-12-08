import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { t } from "../i18n";
import type { CommandHandlers } from "../shared/commands";
import { Icon } from "../shared/Icon";
import { registerShortcutScope } from "../shared/keybindings";

export interface SidebarBranchMenuPosition {
  anchor: HTMLButtonElement;
  x: number;
  y: number;
}

export interface SidebarBranchRowProps {
  title: string;
  count?: number;
  labelEditor?: ReactNode;
  expanded: boolean;
  selected?: boolean;
  listId?: string;
  onOpen?: () => void;
  onToggle?: () => void;
  onMenu?: (position: SidebarBranchMenuPosition) => void;
  shortcutHandlers?: CommandHandlers<"workspace">;
}

export function SidebarBranchRow({ title, count, labelEditor, expanded, selected, listId,
  onOpen, onToggle, onMenu, shortcutHandlers }: SidebarBranchRowProps) {
  const row = useRef<HTMLDivElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const countId = useId();
  const toggleLabel = t("sidebarToggleBranch", { title });

  useLayoutEffect(() => {
    if (row.current && shortcutHandlers) return registerShortcutScope(row.current, "workspace", shortcutHandlers);
  }, [shortcutHandlers]);

  useLayoutEffect(() => {
    const anchor = openButton.current;
    if (!anchor || !onMenu) return;
    return registerShortcutScope(anchor, "navigation", {
      "navigation.openContextMenu": () => {
        const { left, bottom } = anchor.getBoundingClientRect();
        onMenu({ anchor, x: left, y: bottom });
      },
    });
  }, [onMenu]);

  return (
    <div ref={row} className="workbench-sidebar__branch-row" data-current={selected || undefined}
      onContextMenu={onMenu && ((event) => {
        const anchor = openButton.current;
        if (!anchor) return;
        event.preventDefault();
        onMenu({ anchor, x: event.clientX, y: event.clientY });
      })}>
      <button type="button" className="workbench-sidebar__branch-toggle" aria-expanded={expanded}
        aria-controls={listId} aria-label={toggleLabel} title={toggleLabel} disabled={!onToggle} onClick={onToggle}>
        <Icon name="chevronRight" size={15} />
      </button>
      <div className="workbench-sidebar__branch-content">
        {onOpen && <button ref={openButton} hidden={Boolean(labelEditor)} type="button" className="workbench-sidebar__branch-open"
          aria-current={selected || undefined} aria-haspopup={onMenu ? "menu" : undefined}
          aria-describedby={count !== undefined ? countId : undefined} title={title} onClick={onOpen}>{title}</button>}
        {labelEditor}
        {count !== undefined && <span id={countId} className="workbench-sidebar__branch-count">{count}</span>}
      </div>
    </div>
  );
}
