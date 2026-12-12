import { useId, useMemo, useState } from "react";
import { t } from "../../i18n";
import { Icon } from "../../shared/Icon";
import { Select } from "../../shared/ui/Fields";
import { registerTabCommands } from "../../shared/ui/tabCommands";
import { SidebarDisclosure } from "../../workspace/SidebarDisclosure";
import { runStatus } from "../problem/localRun";
import { argumentHint } from "./core";
import { firstSample, isPending, sampleVerdict, type Sample } from "./samples";
import { useSamples } from "./useSamples";
import "./samples.css";

const modes = ["core", "acm"] as const;
type Mode = (typeof modes)[number];
type Suite = ReturnType<typeof useSamples>;

const verdictLabels = {
  ...runStatus,
  idle: "sampleNotRun",
  queued: "sampleQueued",
  running: "problemRunRunning",
  failed: "problemRunFailed",
  invalidInput: "sampleInvalidInput",
  invalidExpected: "sampleInvalidExpected",
  passed: "samplePassed",
  wrong: "sampleWrong",
} as const;

function registerModeTabs(list: HTMLDivElement | null) {
  if (!list) return;
  return registerTabCommands(list, {
    select(tab) {
      tab.click();
      tab.focus();
    },
  });
}

interface SampleCaseProps {
  suite: Suite;
  sample: Sample;
  number: number;
  autoFocus: boolean;
  onRemove?: () => void;
}

function SampleCase({ suite, sample, number, autoFocus, onRemove }: SampleCaseProps) {
  const { entry, canRun, run, update } = suite;
  const [expanded, setExpanded] = useState(true);
  const fieldsId = useId();
  const title = t("sampleNumber", { number });
  const { result } = sample;
  const verdict = useMemo(() => sampleVerdict(sample), [sample]);
  const status = t(verdictLabels[verdict]);
  const busy = isPending(sample);
  const duration = result?.durationMs === undefined ? undefined : t("problemRunDuration", { duration: result.durationMs });
  const success = verdict === "passed" || verdict === "success";
  const failed = !success && !busy && verdict !== "idle" && verdict !== "stopped";
  const progressIcon = verdict === "running" ? "spinner" : "pending";
  const resultIcon = failed ? "warning" : success ? "check" : "stop";
  const output = entry ? result?.returnValue : result?.stdout;

  function edit(change: Partial<Sample>) {
    update((rows) => rows.map((row) => row.id === sample.id ? { ...row, ...change } : row));
  }

  function editArgument(index: number, value: string) {
    const args = sample.args?.slice() ?? [];
    args[index] = value;
    edit({ args, result: undefined });
  }

  return (
    <section className="samples__case" aria-label={title} data-outcome={failed ? "error" : success ? "success" : undefined}>
      <header className="samples__case-header">
        <button type="button" className="samples__toggle" aria-expanded={expanded} aria-controls={fieldsId}
          onClick={() => setExpanded(!expanded)}>
          <Icon name="chevronRight" size={15} />
          <span className="workbench-sidebar__label">{title}</span>
          {result && (busy || !expanded) && <span className="samples__verdict" title={status} aria-label={status}>
            <Icon name={busy ? progressIcon : resultIcon} size={14} />
          </span>}
        </button>
        <button type="button" className="samples__action" disabled={!canRun} onClick={() => void run(sample)}
          aria-label={t("sampleRun", { number })} title={t("sampleRun", { number })}>
          <Icon name="run" />
        </button>
        <button type="button" className="samples__action" disabled={!canRun} onClick={() => void run(sample, "debug")}
          aria-label={t("sampleDebug", { number })} title={t("sampleDebug", { number })}>
          <Icon name="debug" />
        </button>
        {onRemove && <button type="button" className="samples__action" onClick={onRemove} disabled={busy}
          aria-label={t("sampleRemove", { number })} title={t("sampleRemove", { number })}>
          <Icon name="close" size={14} />
        </button>}
      </header>
      <SidebarDisclosure id={fieldsId} expanded={expanded}>
        <div className="samples__fields">
          {entry ? entry.parameters.map((parameter, index) => (
            <label key={parameter.name}>
              <span className="samples__parameter">
                <span title={parameter.name}>{parameter.name}</span>
                {parameter.type && <span title={parameter.type}>{parameter.type}</span>}
              </span>
              <textarea className="ui-field" data-selectable rows={1} spellCheck={false}
                aria-label={parameter.name} value={sample.args?.[index] ?? ""} readOnly={busy}
                onChange={(event) => editArgument(index, event.target.value)}
                placeholder={argumentHint(parameter)} autoFocus={autoFocus && index === 0} />
            </label>
          )) : (
            <label>
              {t("sampleInput")}
              <textarea className="ui-field" data-selectable rows={3} spellCheck={false} autoFocus={autoFocus}
                value={sample.input} readOnly={busy} onChange={(event) => edit({ input: event.target.value, result: undefined })} />
            </label>
          )}
          <label>
            {t("sampleExpected")}
            <textarea className="ui-field" data-selectable rows={entry ? 1 : 3} spellCheck={false}
              value={sample.expected} onChange={(event) => edit({ expected: event.target.value })}
              autoFocus={autoFocus && entry?.parameters.length === 0} placeholder={t("sampleOptional")} />
          </label>
          <div className="samples__result">
            <span>{t(entry ? "sampleReturn" : "sampleOutput")}</span>
            <output className="samples__verdict" title={duration}>{status}</output>
          </div>
          {output !== undefined && (output || result?.status === "success") && (
            <pre data-selectable className="samples__output">{output || t("sampleEmptyOutput")}</pre>
          )}
          {entry && result?.stdout && <div className="samples__log">
            {t("sampleStdout")}
            <pre data-selectable className="samples__output">{result.stdout}</pre>
          </div>}
          {result?.stderr && <pre data-selectable className="samples__output samples__stderr">{result.stderr}</pre>}
        </div>
      </SidebarDisclosure>
    </section>
  );
}

function SampleList({ suite }: { suite: Suite }) {
  const [added, setAdded] = useState<number>();
  const { samples, update } = suite;

  function addSample() {
    const id = samples[samples.length - 1].id + 1;
    setAdded(id);
    update((rows) => [...rows, { ...firstSample, id }]);
  }

  return (
    <>
      {samples.map((sample, index) => (
        <SampleCase key={sample.id} sample={sample} suite={suite} number={index + 1} autoFocus={added === sample.id}
          onRemove={samples.length > 1 ? () => update((rows) => rows.filter((row) => row.id !== sample.id)) : undefined} />
      ))}
      <button type="button" className="samples__add" onClick={addSample}>
        <Icon name="plus" size={15} />
        {t("sampleAdd")}
      </button>
    </>
  );
}

export function SamplePanel() {
  const [mode, setMode] = useState<Mode>("core");
  const id = useId();
  const suite = useSamples(mode);
  const { entry, running, canRun } = suite;
  const action = t(running ? "problemDebugStop" : "sampleRunAll");
  return (
    <section className="samples" aria-label={t("samplePanel")}>
      <header className="samples__header">
        <h2>{t("samplePanel")}</h2>
        <button type="button" className="samples__run-all" title={action} aria-label={action}
          disabled={!running && !canRun}
          onClick={() => void (running ? suite.stop() : suite.run())}>
          <Icon name={running ? "stop" : "run"} />
          <span>{action}</span>
        </button>
      </header>
      <div ref={registerModeTabs} className="samples__modes" role="tablist" aria-label={t("sampleMode")}>
        {modes.map((value) => (
          <button key={value} type="button" className="pane-tab" role="tab" id={`${id}-${value}-tab`}
            aria-controls={id} aria-selected={mode === value} tabIndex={mode === value ? 0 : -1}
            onClick={() => setMode(value)}>
            {t(value === "core" ? "sampleCoreMode" : "sampleAcmMode")}
          </button>
        ))}
      </div>
      {suite.stopError && <p role="alert">{suite.stopError}</p>}
      <div id={id} role="tabpanel" aria-labelledby={`${id}-${mode}-tab`}>
        {entry && (
          <label className="samples__entry" title={t("sampleEntryHint")}>
            {t("sampleEntry")}
            <Select className="ui-select--quiet" aria-label={t("sampleEntry")} title={entry.label}
              value={suite.selected} triggerLabel={entry.label}
              options={[{ value: "", label: t("sampleAutoEntry") }, ...suite.choices]} onValueChange={suite.selectEntry} />
          </label>
        )}
        {mode === "core" && !entry
          ? <p className="samples__empty">{t("sampleNoEntry")}</p>
          : <SampleList key={suite.id} suite={suite} />}
      </div>
    </section>
  );
}
