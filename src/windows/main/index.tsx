import type { WindowOptions } from "../../windowing/routes";
import { Workbench } from "../../workspace/Workbench";

export const windowOptions = {
  title: "Algorithm Code",
} satisfies WindowOptions;

export default function MainWindow() {
  return <Workbench />;
}
