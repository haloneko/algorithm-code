import type { SidebarSection } from "../../workspace/sidebarMenu";
import { FileTreeRows } from "./FileTreeRows";

export default {
  id: "files",
  title: "files",
  icon: "editor",
  order: 10,
  splitGroups: true,
  children: [{ kind: "group", id: "files", title: "files", children: [
    { kind: "rows", id: "folder-tree", Rows: FileTreeRows },
  ] }],
} satisfies SidebarSection;
