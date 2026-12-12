import { actionLabels } from "../features/problem/debugLabels";
import { commands } from "./terminalCommands";

export const terminalHelp = Object.entries(commands).map(([name, entry]) => ({
  name, label: "label" in entry ? entry.label : actionLabels[entry.action],
}));
