import type { SidebarSection } from "../../workspace/sidebarMenu";
import { TemplatePanel } from "./TemplatePanel";

export default {
  id: "templates",
  title: "codeTemplates",
  icon: "templates",
  order: 30,
  Panel: TemplatePanel,
} satisfies SidebarSection;
