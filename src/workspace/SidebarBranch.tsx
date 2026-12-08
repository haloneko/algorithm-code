import { useId, type CSSProperties, type ReactNode } from "react";
import { workspaceTabId } from "./layout";
import { SidebarBranchRow, type SidebarBranchRowProps } from "./SidebarBranchRow";
import { SidebarDisclosure } from "./SidebarDisclosure";
import type { SidebarRowProps } from "./sidebarMenu";

type SidebarBranchProps = SidebarRowProps & Pick<SidebarBranchRowProps,
  "count" | "labelEditor" | "expanded" | "onMenu" | "shortcutHandlers"> & {
  onToggle: () => void;
  loading?: boolean;
  children: ReactNode;
};

export function SidebarBranch({
  target, depth, selectedEntry, onOpen, expanded, loading, children, ...row
}: SidebarBranchProps) {
  const listId = useId();
  const indent = { "--menu-indent": `${Math.min((depth + 1) * 12, 60)}px` } as CSSProperties;

  return (
    <li>
      <SidebarBranchRow {...row} expanded={expanded} listId={listId}
        selected={selectedEntry === workspaceTabId(target)} onOpen={() => onOpen(target)} />
      <SidebarDisclosure id={listId} expanded={expanded} loading={loading}>
        <ul className="workbench-sidebar__items" style={indent}>{children}</ul>
      </SidebarDisclosure>
    </li>
  );
}
