import type { SidebarSection } from "../../workspace/sidebarMenu";
import { SamplePanel } from "./SamplePanel";

export default {
  id: "samples",
  title: "samplePanel",
  icon: "run",
  order: 40,
  Panel: SamplePanel,
} satisfies SidebarSection;
