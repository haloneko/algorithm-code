import { Icon, type IconName } from "./Icon";

const types: Record<string, IconName> = {
  py: "filePython", pyw: "filePython",
  cpp: "fileCpp", cc: "fileCpp", cxx: "fileCpp", h: "fileCpp", hh: "fileCpp", hpp: "fileCpp",
  md: "fileMarkdown", markdown: "fileMarkdown",
};

export function FileTypeIcon({ name, size = 16 }: { name: string; size?: number }) {
  const extension = name.toLowerCase().split(".").pop() ?? "";
  return <Icon name={types[extension] ?? "fileGeneric"} size={size} />;
}
