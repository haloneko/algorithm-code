import { useId, useMemo, useState } from "react";
import { t } from "../../i18n";
import { Icon } from "../../shared/Icon";
import { Select } from "../../shared/ui/Fields";
import { ScrollArea } from "../../shared/ui/ScrollArea";
import { SidebarDisclosure } from "../../workspace/SidebarDisclosure";
import { runStatus } from "../problem/localRun";
import { SampleModes } from "./SampleModes";
import { firstSample, isPending, summarizeSamples, type sampleVerdict, type Sample } from "./samples";
import { useSamples } from "./useSamples";
import { useCoreDocument } from "./useCoreEnvironment";
import "./samples.css";

type Suite = ReturnType<typeof useSamples>;

const verdictLabels = {
  ...runStatus,
  queued: "sampleQueued",
  running: "problemRunRunning",
  failed: "problemRunFailed",
  invalidInput: "sampleInvalidInput",
  invalidExpected: "sampleInvalidExpected",
  passed: "samplePassed",
  wrong: "sampleWrong",
} as const;

interface SampleCaseProps {
  suite: Suite;
  sample: Sample;
  verdict: ReturnType<typeof sampleVerdict>;
  number: number;
  autoFocus: boolean;
}

function SampleCase({ suite, sample, verdict, number, autoFocus }: SampleCaseProps) {
  const { entry, canRun, run, update } = suite;
  const [expanded, setExpanded] = useState(true);
  const fieldsId = useId();
  const outputId = useId();
  const title = t("sampleNumber", { number });
  const { result } = sample;
  const status = verdict === "idle" || verdict === "success" ? undefined : t(verdictLabels[verdict]);
  const busy = isPending(sample);
  const showOutput = result?.stdout !== undefined || result?.returnValue !== undefined;
  const duration = result?.durationMs === undefined ? undefined : t("problemRunDuration", { duration: result.durationMs });
  const passed = verdict === "passed";
  const failed = !passed && !busy && verdict !== "success" && verdict !== "idle" && verdict !== "stopped";
  const progressIcon = verdict === "running" ? "spinner" : "pending";
  const resultIcon = failed ? "warning" : passed ? "check" : "stop";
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
    <section className="samples__case" aria-label={title} data-outcome={failed ? "error" : passed ? "passed" : undefined}>
      <header className="samples__case-header">
        <button type="button" className="samples__toggle" aria-expanded={expanded} aria-controls={fieldsId}
          onClick={() => setExpanded(!expanded)}>
          <Icon name="chevronRight" size={15} />
          <span className="workbench-sidebar__label">{title}</span>
          {result && status && <span className="samples__verdict" title={status} aria-label={status}>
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
        <button type="button" className="samples__action" disabled={busy}
          onClick={() => update((rows) => rows.filter((row) => row.id !== sample.id))}
          aria-label={t("sampleRemove", { number })} title={t("sampleRemove", { number })}>
          <Icon name="close" size={14} />
        </button>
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
                autoFocus={autoFocus && index === 0} />
            </label>
          )) : (
            <label>
              {t("sampleInput")}
              <textarea className="ui-field" data-selectable rows={1} spellCheck={false} autoFocus={autoFocus}
                value={sample.input} readOnly={busy} onChange={(event) => edit({ input: event.target.value, result: undefined })} />
            </label>
          )}
          <label>
            {t("sampleExpected")}
            <textarea className="ui-field" data-selectable rows={1} spellCheck={false}
              value={sample.expected} onChange={(event) => edit({ expected: event.target.value })}
              autoFocus={autoFocus && entry?.parameters.length === 0} />
          </label>
          {result && <div className="samples__log">
            <div className="samples__result">
              {showOutput && <label htmlFor={outputId}>{t(entry ? "sampleReturn" : "sampleOutput")}</label>}
              {(status || duration) && <output className="samples__verdict">
                {status && <span>{status}</span>}
                {duration && <span className="samples__duration">{duration}</span>}
              </output>}
            </div>
            {showOutput && <textarea id={outputId} className="ui-field samples__output" data-selectable
              rows={1} readOnly spellCheck={false} value={output ?? ""}
              placeholder={result.status === "success" ? t("sampleEmptyOutput") : undefined} />}
          </div>}
          {entry && result?.stdout && <label>
            {t("sampleStdout")}
            <textarea className="ui-field" data-selectable rows={1} readOnly spellCheck={false} value={result.stdout} />
          </label>}
          {result?.stderr && (showOutput ? <label>
            {t("sampleStderr")}
            <textarea className="ui-field samples__stderr" data-selectable rows={1} readOnly spellCheck={false} value={result.stderr} />
          </label> : <div role="alert" data-selectable>{result.stderr}</div>)}
        </div>
      </SidebarDisclosure>
    </section>
  );
}

function SampleList({ suite }: { suite: Suite }) {
  const [added, setAdded] = useState<number>();
  const { samples, update } = suite;
  const { verdicts, checked, passed, durationMs } = useMemo(() => summarizeSamples(samples), [samples]);

  function addSample() {
    const id = (samples.at(-1)?.id ?? 0) + 1;
    setAdded(id);
    update((rows) => [...rows, { ...firstSample, id }]);
  }

  return (
    <>
      {(durationMs !== undefined || (checked > 0 && samples.some(sample => sample.result))) && (
        <div className="samples__summary" role="status">
          {checked > 0 && <span data-passed={passed === checked || undefined}>
            {t("samplePassCount", { passed, total: checked })}
          </span>}
          {durationMs !== undefined && <span className="samples__duration">
            {t("sampleTotalDuration", { duration: durationMs })}
          </span>}
        </div>
      )}
      <ScrollArea className="samples__cases" orientation="vertical">
        {samples.map((sample, index) => (
          <SampleCase key={sample.id} sample={sample} verdict={verdicts[index]} suite={suite} number={index + 1} autoFocus={added === sample.id} />
        ))}
      </ScrollArea>
      <button type="button" className="samples__add" onClick={addSample}>
        <Icon name="plus" size={15} />
        {t("sampleAdd")}
      </button>
    </>
  );
}

export function SamplePanel({ active }: { active?: boolean }) {
  const suite = useSamples();
  useCoreDocument(active ? suite.coreDocument : undefined);
  const { mode, setMode, entry, running, canRun } = suite;
  if (suite.loading) return <p className="samples__empty">{t("sidebarLoading")}</p>;
  const action = t(running ? "problemDebugStop" : "sampleRunAll");
  return (
    <section className="samples" aria-label={t("samplePanel")}>
      <header className="samples__header">
        <h2>{t("samplePanel")}</h2>
        <button type="button" className="samples__run-all" title={action} aria-label={action}
          disabled={!running && !canRun}
          onClick={() => void (running ? suite.stop() : suite.run())}>
          <Icon name={running ? "stop" : "run"} />
          <span className="samples__run-label">{action}</span>
        </button>
      </header>
      <SampleModes mode={mode} onChange={setMode}>
        {(suite.loadError || suite.saveError || suite.stopError) && (
          <ScrollArea className="samples__errors" orientation="vertical">
            {suite.loadError && <p role="alert">{t("sampleLoadError", { error: suite.loadError })}</p>}
            {suite.saveError && <p role="alert">{t("sampleSaveError", { error: suite.saveError })}</p>}
            {suite.stopError && <p role="alert">{suite.stopError}</p>}
          </ScrollArea>
        )}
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
      </SampleModes>
    </section>
  );
}
