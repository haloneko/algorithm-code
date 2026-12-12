import type { ComponentType } from "react";
import type { MessageKey } from "../i18n";
import type { IconName } from "../shared/Icon";
import type { WorkspaceParams, WorkspaceTarget } from "./layout";
import FileEditor, { workspaceView as fileEditorView } from "../features/files/view";
import HelpView, { workspaceView as helpView } from "../features/help/view";
import SettingsView, { workspaceView as settingsView } from "../features/settings/view";
import AboutView, { workspaceView as aboutView } from "../features/settings/about/view";

export interface WorkspaceViewVariant {
  params: WorkspaceParams;
  title: MessageKey;
  icon?: IconName;
}

export interface WorkspaceViewOptions<Variant extends WorkspaceViewVariant = WorkspaceViewVariant> {
  id: string;
  title: MessageKey;
  icon: IconName;
  variants?: Readonly<Record<string, Variant>>;
  singleton?: boolean;
}

export interface WorkspaceViewProps extends WorkspaceTarget {
  title: string;
  open: (target: WorkspaceTarget) => void;
}

export interface WorkspaceView extends WorkspaceViewOptions {
  Page: ComponentType<WorkspaceViewProps>;
}

export const workspaceViews: ReadonlyMap<string, WorkspaceView> = new Map([
  [fileEditorView.id, { ...fileEditorView, Page: FileEditor }],
  [helpView.id, { ...helpView, Page: HelpView }],
  [settingsView.id, { ...settingsView, Page: SettingsView }],
  [aboutView.id, { ...aboutView, Page: AboutView }],
]);
