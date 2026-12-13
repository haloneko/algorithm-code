import type { SidebarSection } from "../../workspace/sidebarMenu";
import { SamplePanel } from "./SamplePanel";
import { CoreEnvironmentProvider } from "./useCoreEnvironment";

export default {
  id: "samples",
  title: "samplePanel",
  icon: "run",
  order: 40,
  Panel: SamplePanel,
  Provider: CoreEnvironmentProvider,
} satisfies SidebarSection;
