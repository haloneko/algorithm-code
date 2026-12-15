import { useId, useState, type CSSProperties } from "react";
import { t } from "../i18n";
import { Icon } from "../shared/Icon";
import { ScrollArea } from "../shared/ui/ScrollArea";
import { workspaceTabId, type WorkspaceTarget } from "./layout";
import { SidebarDisclosure } from "./SidebarDisclosure";
import { SidebarPane } from "./SidebarPane";
import type { SidebarMenuItem, SidebarMenuSection } from "./sidebarMenu";
import { workspaceViews } from "./views";

interface WorkspaceMenuProps {
  section: SidebarMenuSection;
  onUpdateTarget: (target: WorkspaceTarget) => void;
  onOpen: (target: WorkspaceTarget) => void;
}

export function WorkspaceMenu({ section, onOpen, onUpdateTarget }: WorkspaceMenuProps) {
  const menuId = useId();
  const [expandedGroups, setExpandedGroups] = useState<Partial<Record<string, boolean>>>({});
  const [selectedEntry, setSelectedEntry] = useState<string>();

  function openEntry(target: WorkspaceTarget) {
    setSelectedEntry(workspaceTabId(target));
    onOpen(target);
  }

  function renderItems(items: readonly SidebarMenuItem[], parentId: string, depth = 0) {
    return (
      <ul className="workbench-sidebar__items" style={{ "--menu-indent": `${depth * 12}px` } as CSSProperties}>
        {items.map((item) => {
          if (item.kind === "group") {
            const title = t(item.title);
            const groupId = `${parentId}/${item.id}`;
            if (depth === 0 && section.splitGroups) {
              return (
                <SidebarPane as="li" key={groupId} label={title}>
                  {renderItems(item.children, groupId, depth + 1)}
                </SidebarPane>
              );
            }
            const defaultExpanded = depth === 0;
            const expanded = expandedGroups[groupId] ?? defaultExpanded;
            const listId = `${menuId}${groupId}`;
            return (
              <li key={`group:${item.id}`}>
                <button type="button" aria-expanded={expanded} aria-controls={listId} title={title}
                  onClick={() => setExpandedGroups((groups) => ({
                    ...groups,
                    [groupId]: !(groups[groupId] ?? defaultExpanded),
                  }))}>
                  <Icon name="chevronRight" size={15} />
                  <span className="workbench-sidebar__label">{title}</span>
                </button>
                <SidebarDisclosure id={listId} expanded={expanded}>{renderItems(item.children, groupId, depth + 1)}</SidebarDisclosure>
              </li>
            );
          }

          if (item.kind === "rows") {
            return <item.Rows key={item.id} depth={depth} selectedEntry={selectedEntry}
              onOpen={openEntry} onUpdateTarget={onUpdateTarget} />;
          }

          const view = workspaceViews.get(item.viewId);
          if (!view) return null;
          const variant = item.variant === undefined ? undefined : view.variants?.[item.variant];
          if (item.variant !== undefined && !variant) return null;
          const title = t(item.title ?? variant?.title ?? view.title);
          const target = { id: view.id, params: variant?.params ?? {} };
          const id = workspaceTabId(target);
          if (item.Row) {
            return <item.Row key={id} title={title} target={target} depth={depth}
              onOpen={openEntry} onUpdateTarget={onUpdateTarget} selectedEntry={selectedEntry} />;
          }

          return (
            <li key={id}>
              <button type="button" aria-current={selectedEntry === id || undefined} title={title}
                onClick={() => openEntry(target)}>
                <Icon name={variant?.icon ?? view.icon} size={15} />
                <span className="workbench-sidebar__label">{title}</span>
              </button>
            </li>
          );
        })}
      </ul>
    );
  }

  const items = renderItems(section.children, section.id);
  if (section.splitGroups) return <nav className="workbench-sidebar__menu" aria-label={t(section.title)}>{items}</nav>;
  return <ScrollArea orientation="vertical"><nav aria-label={t(section.title)}>{items}</nav></ScrollArea>;
}
