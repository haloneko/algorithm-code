import type { ComponentType } from "react";
import type { MessageKey } from "../i18n";
import type { IconName } from "../shared/Icon";
import type { WorkspaceParams, WorkspaceTabOptions, WorkspaceTarget } from "./layout";
import FileEditor, { workspaceView as fileEditorView } from "../features/files/view";
import VariableGraph from "../features/problem/visualization/VariableGraph";
import { workspaceView as graphView } from "../features/problem/visualization/graphTarget";
import HelpView, { workspaceView as helpView } from "../features/help/view";
import SettingsView, { workspaceView as settingsView } from "../features/settings/view";
import AboutView, { workspaceView as aboutView } from "../features/settings/about/view";

export interface WorkspaceViewVariant {
  params: WorkspaceParams;
  title: MessageKey;
  icon?: IconName;
}

export interface WorkspaceViewOptions<Variant extends WorkspaceViewVariant = WorkspaceViewVariant> extends WorkspaceTabOptions {
  id: string;
  title: MessageKey;
  icon: IconName;
  variants?: Readonly<Record<string, Variant>>;
}

export interface WorkspaceViewProps extends WorkspaceTarget {
  title: string;
  visible: boolean;
  open: (target: WorkspaceTarget) => void;
}

export interface WorkspaceView extends WorkspaceViewOptions {
  Page: ComponentType<WorkspaceViewProps>;
}

export const workspaceViews: ReadonlyMap<string, WorkspaceView> = new Map([
  [fileEditorView.id, { ...fileEditorView, Page: FileEditor }],
  [graphView.id, { ...graphView, Page: VariableGraph }],
  [helpView.id, { ...helpView, Page: HelpView }],
  [settingsView.id, { ...settingsView, Page: SettingsView }],
  [aboutView.id, { ...aboutView, Page: AboutView }],
]);
