import { localizedLabels } from "../../../i18n";
import type { WorkspaceTarget } from "../../../workspace/layout";
import type { WorkspaceViewOptions } from "../../../workspace/views";
import type { GraphFormat } from "./graphData";

export const workspaceView = {
  id: "debug-graph",
  title: "debugGraphTitle",
  icon: "graph",
  tabParams: ({ scope, variable }) => ({ scope, variable }),
} satisfies WorkspaceViewOptions;

export const graphFormats = [
  { value: "array", label: "debugArray", menuKey: "debugAsArray", invalid: "debugArrayInvalid" },
  { value: "grid", label: "debugGrid", menuKey: "debugAsGrid", invalid: "debugGridInvalid" },
  { value: "matrix", label: "debugGraphMatrix", menuKey: "debugGraphAsMatrix", invalid: "debugGraphInvalidMatrix" },
  { value: "list", label: "debugGraphList", menuKey: "debugGraphAsList", invalid: "debugGraphInvalidList" },
  { value: "edges", label: "debugGraphEdges", menuKey: "debugGraphAsEdges", invalid: "debugGraphInvalidEdges" },
] as const;

export interface GraphTarget {
  global: boolean;
  path: { name: string; occurrence: number }[];
}

export function graphWorkspaceTarget(scope: string, target: GraphTarget, format: GraphFormat): WorkspaceTarget {
  const name = target.path.map(({ name }, i) => i && !name.startsWith("[") ? "." + name : name).join("");
  return {
    id: workspaceView.id,
    params: { scope, variable: JSON.stringify(target), format },
    label: localizedLabels(() => name),
  };
}

export function isSessionGraph(tab: WorkspaceTarget | undefined, sessionId: number) {
  return tab?.id === workspaceView.id && tab.params.scope.startsWith(`${sessionId}:`);
}
