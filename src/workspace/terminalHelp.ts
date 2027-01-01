import { actionLabels } from "../features/problem/debugLabels";
import { commandNames, commands } from "./terminalCommands";

export const terminalHelp = commandNames.map(name => {
  const entry = commands[name];
  return { name, label: "label" in entry ? entry.label : actionLabels[entry.action] };
});
