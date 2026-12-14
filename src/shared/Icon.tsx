import activity from "./icons/activity.svg?no-inline";
import appearance from "./icons/appearance.svg?no-inline";
import arrowLeft from "./icons/arrow-left.svg?no-inline";
import check from "./icons/check.svg?no-inline";
import chevronRight from "./icons/chevron-right.svg?no-inline";
import close from "./icons/close.svg?no-inline";
import collapseAll from "./icons/collapse-all.svg?no-inline";
import copy from "./icons/copy.svg?no-inline";
import debug from "./icons/debug.svg?no-inline";
import debugContinue from "./icons/debug-continue.svg?no-inline";
import debugRestart from "./icons/debug-restart.svg?no-inline";
import editor from "./icons/editor.svg?no-inline";
import fileCpp from "./icons/file-cpp.svg?no-inline";
import fileGeneric from "./icons/file-generic.svg?no-inline";
import fileMarkdown from "./icons/file-markdown.svg?no-inline";
import filePython from "./icons/file-python.svg?no-inline";
import graph from "./icons/graph.svg?no-inline";
import info from "./icons/info.svg?no-inline";
import maximize from "./icons/maximize.svg?no-inline";
import minimize from "./icons/minimize.svg?no-inline";
import pending from "./icons/pending.svg?no-inline";
import plus from "./icons/plus.svg?no-inline";
import restore from "./icons/restore.svg?no-inline";
import run from "./icons/run.svg?no-inline";
import settings from "./icons/settings.svg?no-inline";
import sidebarHidden from "./icons/sidebar-hidden.svg?no-inline";
import sidebarVisible from "./icons/sidebar-visible.svg?no-inline";
import spinner from "./icons/spinner.svg?no-inline";
import stepInto from "./icons/step-into.svg?no-inline";
import stepOut from "./icons/step-out.svg?no-inline";
import stepOver from "./icons/step-over.svg?no-inline";
import stop from "./icons/stop.svg?no-inline";
import templates from "./icons/templates.svg?no-inline";
import trash from "./icons/trash.svg?no-inline";
import refresh from "./icons/refresh.svg?no-inline";
import terminal from "./icons/terminal.svg?no-inline";
import warning from "./icons/warning.svg?no-inline";
import "./icons/icon.css";

const sources = {
  activity,
  appearance,
  arrowLeft,
  check,
  chevronRight,
  close,
  collapseAll,
  copy,
  debug,
  debugContinue,
  debugRestart,
  editor,
  fileCpp,
  fileGeneric,
  fileMarkdown,
  filePython,
  graph,
  info,
  maximize,
  minimize,
  pending,
  plus,
  restore,
  run,
  settings,
  sidebarHidden,
  sidebarVisible,
  spinner,
  stepInto,
  stepOut,
  stepOver,
  stop,
  templates,
  trash,
  refresh,
  terminal,
  warning,
};

export type IconName = keyof typeof sources;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <span
      className="app-icon"
      data-icon={name}
      aria-hidden="true"
      style={{ width: size, height: size, maskImage: `url("${sources[name]}")` }}
    />
  );
}
