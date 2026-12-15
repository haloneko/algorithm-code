import { Fragment, useState } from "react";
import { t } from "../../i18n";
import { useSettings } from "../../shared/settings";
import { terminalHelp } from "../../workspace/terminalHelp";
import { actionLabels } from "../problem/debugLabels";
import { GraphCanvas } from "../problem/visualization/GraphCanvas";
import type { GraphData } from "../problem/visualization/graphData";
import { defaultSampleMode, modeLabels, SampleModes, type SampleMode } from "../samples/SampleModes";
import { ShortcutList } from "../settings/shortcuts/ShortcutList";
import { Example, matrix } from "./Example";

function RunGuide() {
  const [mode, setMode] = useState<SampleMode>(defaultSampleMode);
  return (
    <>
      <h2>{t("helpFirstRun")}</h2>
      <p>{t("helpRun")}</p>
      <SampleModes mode={mode} onChange={setMode}>
        <Example kind={mode} />
        <ol>
          <li>{t("helpRunSetup", { mode: t(modeLabels[mode]) })}</li>
          <li>{t(mode === "core" ? "helpRunCore" : "helpRunAcm")}</li>
          <li>{t("helpRunCheck")}</li>
        </ol>
        {mode === "core" && (
          <>
            <h3>{t("sampleEntry")}</h3>
            <p>{t("helpCoreEntry")}</p>
          </>
        )}
        <h3>{t("helpInputOutput")}</h3>
        <p>{t(mode === "core" ? "helpCoreInput" : "helpAcmInput")}</p>
        <p>{t(mode === "core" ? "helpCoreOutput" : "helpAcmOutput")}</p>
      </SampleModes>
      <h3>{t("helpCases")}</h3>
      <p>{t("helpRunBatch")}</p>
    </>
  );
}

function EditGuide() {
  const { settings } = useSettings();
  return (
    <>
      <h2>{t("helpEdit")}</h2>
      <p>{t("helpFiles")}</p>
      <h3>{t("helpSplit")}</h3>
      <p>{t("helpSplitBody")}</p>
      <h3>{t("helpMultiCursorTitle")}</h3>
      <p>{t("helpMultiCursor")}</p>
      <h3>{t("helpEditorKeys")}</h3>
      <div className="shortcut-settings">
        <ShortcutList ids={[
          "editor.find", "editor.replace", "editor.rename", "editor.formatDocument", "editor.cursorAbove", "editor.cursorBelow",
          "editor.toggleComment", "editor.fold", "editor.unfold", "editor.foldAll", "editor.unfoldAll",
          "editor.columnSelectUp", "editor.columnSelectDown", "editor.selectNextOccurrence",
          "editor.selectAllOccurrences", "editor.toggleBreakpoint", "editor.runToCursor", "window.openTerminal", "workbench.toggleSidebar",
        ]} overrides={settings?.keybindings} />
      </div>
    </>
  );
}

function TerminalGuide() {
  return (
    <>
      <h2>{t("helpTerminal")}</h2>
      <p>{t("helpTerminalOpen")}</p>
      <h3>{t("executionInput")}</h3>
      <p>{t("helpTerminalInput")}</p>
      <p>{t("helpTerminalEnd")}</p>
      <h3>{t("helpPaste")}</h3>
      <p>{t("helpPasteBody")}</p>
      <h3>{t("terminalCommand")}</h3>
      <dl>{terminalHelp.map(({ name, label }) => (
        <Fragment key={name}>
          <dt><code>{name}</code></dt>
          <dd>{t(label)}</dd>
        </Fragment>
      ))}</dl>
    </>
  );
}

const steps = [
  [actionLabels.continue, "helpContinue"],
  [actionLabels.stepOver, "helpOver"],
  [actionLabels.stepInto, "helpInto"],
  [actionLabels.stepOut, "helpOut"],
  ["problemDebugRestart", "helpDebugRestart"],
] as const;

function DebugGuide() {
  return (
    <>
      <h2>{t("helpDebug")}</h2>
      <ol>
        <li>{t("helpBreakpoint")}</li>
        <li>{t("helpDebugLaunch")}</li>
        <li>{t("helpDebugInspect")}</li>
      </ol>
      <h3>{t("problemDebugControls")}</h3>
      <dl>{steps.map(([name, body]) => (
        <Fragment key={name}>
          <dt>{t(name)}</dt>
          <dd>{t(body)}</dd>
        </Fragment>
      ))}</dl>
    </>
  );
}

const graph: GraphData = {
  nodes: [0, 1, 2],
  edges: [{ from: 0, to: 1, weight: 1 }, { from: 1, to: 2, weight: 3 }, { from: 2, to: 1, weight: 5 }],
  directed: true,
  weighted: true,
};

const formats = [
  ["debugGraphMatrix", matrix, "helpMatrix"],
  ["debugGraphList", "[[(1, 1)], [(2, 3)], [(1, 5)]]", "helpList"],
  ["debugGraphEdges", "[[0, 1, 1], [1, 2, 3], [2, 1, 5]]", "helpEdges"],
] as const;

function GraphGuide() {
  return (
    <>
      <h2>{t("helpGraph")}</h2>
      <p>{t("helpGraphIntro")}</p>
      <Example kind="graph" />
      <ol>
        <li>{t("helpGraphTry")}</li>
        <li>{t("helpGraphColor")}</li>
        <li>{t("helpGraphPointer")}</li>
      </ol>
      <p>{t("helpGraphView")}</p>
      <h3>{t("helpGraphFormats")}</h3>
      <p>{t("helpGraphPreview")}</p>
      <div className="help-graph">
        <div>
          {formats.map(([name, value, body]) => (
            <section key={name}>
              <h3>{t(name)}</h3>
              <code>{value}</code>
              <p>{t(body)}</p>
            </section>
          ))}
        </div>
        <div className="variable-graph">
          <div className="variable-graph__body">
            <GraphCanvas graph={graph} />
          </div>
        </div>
      </div>
    </>
  );
}

const questions = [
  ["helpToolsTitle", "helpTools"],
  ["helpEntryTitle", "helpEntryBody"],
  ["helpImportsTitle", "helpImportsBody"],
  ["helpWaitingTitle", "helpWaitingBody"],
  ["helpStorageTitle", "helpStorageBody"],
] as const;

function Troubleshooting() {
  return (
    <>
      <h2>{t("helpTroubleshooting")}</h2>
      {questions.map(([title, body]) => (
        <section key={title}>
          <h3>{t(title)}</h3>
          <p>{t(body)}</p>
        </section>
      ))}
    </>
  );
}

export const topics = [
  { icon: "run", label: "samplePanel", Page: RunGuide },
  { icon: "editor", label: "helpEdit", Page: EditGuide },
  { icon: "terminal", label: "executionTerminal", Page: TerminalGuide },
  { icon: "debug", label: "problemDebugSidebar", Page: DebugGuide },
  { icon: "graph", label: "helpGraph", Page: GraphGuide },
  { icon: "info", label: "helpTroubleshooting", Page: Troubleshooting },
] as const;
