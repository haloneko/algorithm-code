import type { ComponentType, ReactNode } from "react";
import type { MessageKey } from "../i18n";
import type { IconName } from "../shared/Icon";
import type { WorkspaceTarget } from "./layout";
import templates from "../features/templates/sidebar";
import files from "../features/files/sidebar";
import debug from "../features/problem/sidebar";
import samples from "../features/samples/sidebar";
import settings from "../features/settings/sidebar";

export interface SidebarNavigationProps {
  depth: number;
  selectedEntry?: string;
  onUpdateTarget: (target: WorkspaceTarget) => void;
  onOpen: (target: WorkspaceTarget) => void;
}

export interface SidebarRowProps extends SidebarNavigationProps {
  title: string;
  target: WorkspaceTarget;
}

export type SidebarMenuItem =
  | { kind: "group"; id: string; title: MessageKey; children: readonly SidebarMenuItem[] }
  | { kind: "rows"; id: string; Rows: ComponentType<SidebarNavigationProps> }
  | { kind: "view"; viewId: string; variant?: string; title?: MessageKey; Row?: ComponentType<SidebarRowProps> };

export interface WorkspaceProviderProps {
  activeTarget?: WorkspaceTarget;
  openSidebar: (id: string) => void;
  revealTarget: (target: WorkspaceTarget) => void;
  children: ReactNode;
}

interface SidebarSectionInfo {
  id: string;
  title: MessageKey;
  icon: IconName;
  order: number;
  Provider?: ComponentType<WorkspaceProviderProps>;
}

export type SidebarMenuSection = SidebarSectionInfo & {
  children: readonly SidebarMenuItem[];
  splitGroups?: boolean;
  Panel?: never;
};

export type SidebarSection = SidebarMenuSection | (SidebarSectionInfo & {
  Panel: ComponentType<{ active?: boolean }>;
  children?: never;
});

export const workspaceSections: SidebarSection[] = [files, templates, samples, debug, settings].sort((a, b) => a.order - b.order);
