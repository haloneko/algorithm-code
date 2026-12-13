import type { SidebarSection } from "../../workspace/sidebarMenu";
import { SamplePanel } from "./SamplePanel";
import { PythonBuiltinsProvider } from "./usePythonBuiltins";

export default {
  id: "samples",
  title: "samplePanel",
  icon: "run",
  order: 40,
  Panel: SamplePanel,
  Provider: PythonBuiltinsProvider,
} satisfies SidebarSection;
