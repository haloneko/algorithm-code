import { useId, useState } from "react";
import { t } from "../../i18n";
import { Icon } from "../../shared/Icon";
import { Select } from "../../shared/ui/Fields";
import { registerTabCommands } from "../../shared/ui/tabCommands";
import { SidebarDisclosure } from "../../workspace/SidebarDisclosure";
import { runStatus } from "../problem/localRun";
import { firstSample, isPending, sampleVerdict, type Sample } from "./acm";
import { useAcmSamples } from "./useAcmSamples";
import "./samples.css";

const modes = ["core", "acm"] as const;
type Mode = (typeof modes)[number];
type Acm = ReturnType<typeof useAcmSamples>;

const verdictLabels = {
  ...runStatus,
  idle: "sampleNotRun",
  queued: "sampleQueued",
  running: "problemRunRunning",
  failed: "problemRunFailed",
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
  acm?: Acm;
  sample: Sample;
  number: number;
  autoFocus: boolean;
  onRemove?: () => void;
}

function SampleCase({ acm, sample, number, autoFocus, onRemove }: SampleCaseProps) {
  const [expanded, setExpanded] = useState(true);
  const fieldsId = useId();
  const title = t("sampleNumber", { number });
  const { result } = sample;
  const verdict = sampleVerdict(sample);
  const status = t(verdictLabels[verdict]);
  const busy = isPending(sample);
  const duration = result?.durationMs === undefined ? undefined : t("problemRunDuration", { duration: result.durationMs });
  const success = verdict === "passed" || verdict === "success";
  const failed = !success && !busy && verdict !== "idle" && verdict !== "stopped";
  const progressIcon = verdict === "running" ? "spinner" : "pending";
  const resultIcon = failed ? "warning" : success ? "check" : "stop";

  function edit(change: Partial<Sample>) {
    acm?.update((rows) => rows.map((row) => row.id === sample.id ? { ...row, ...change } : row));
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
        <button type="button" className="samples__action" disabled={!acm?.canRun} onClick={() => void acm?.run(sample)}
          aria-label={t("sampleRun", { number })} title={t("sampleRun", { number })}>
          <Icon name="run" />
        </button>
        <button type="button" className="samples__action" disabled={!acm?.canRun} onClick={() => acm?.debugSample(sample)}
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
          {!acm ? ["[2, 7, 11, 15]", t("sampleScalarExample")].map((example, index) => (
            <label key={index}>
              {t("sampleArgument", { number: index + 1 })}
              <textarea className="ui-field" data-selectable rows={1} spellCheck={false}
                placeholder={example} autoFocus={autoFocus && index === 0} />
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
            <textarea className="ui-field" data-selectable rows={acm ? 3 : 1} spellCheck={false}
              value={acm ? sample.expected : undefined} onChange={(event) => edit({ expected: event.target.value })}
              placeholder={acm ? t("sampleOptional") : "[0, 1]"} />
          </label>
          <div className="samples__result">
            <span>{t(acm ? "sampleOutput" : "sampleReturn")}</span>
            <output className="samples__verdict" title={duration}>{status}</output>
          </div>
          {result?.stdout !== undefined && (result.stdout || result.status === "success") && (
            <pre data-selectable className="samples__output">{result.stdout || t("sampleEmptyOutput")}</pre>
          )}
          {result?.stderr && <pre data-selectable className="samples__output samples__stderr">{result.stderr}</pre>}
        </div>
      </SidebarDisclosure>
    </section>
  );
}

function SampleList({ acm, hidden, id }: { acm?: Acm; hidden: boolean; id: string }) {
  const [core, setCore] = useState<Sample[]>([firstSample]);
  const [added, setAdded] = useState<number>();
  const { samples, update } = acm ?? { samples: core, update: setCore };

  function addSample() {
    const id = samples[samples.length - 1].id + 1;
    setAdded(id);
    update((rows) => [...rows, { ...firstSample, id }]);
  }

  return (
    <div id={id} role="tabpanel" aria-labelledby={`${id}-tab`} hidden={hidden}>
      {!acm && (
        <label className="samples__entry">
          {t("sampleEntry")}
          <Select className="ui-select--quiet" aria-label={t("sampleEntry")} title={t("sampleEntryHint")} value="auto"
            disabled options={[{ value: "auto", label: t("sampleAutoEntry") }]} onValueChange={() => {}} />
        </label>
      )}
      {samples.map((sample, index) => (
        <SampleCase key={sample.id} sample={sample} acm={acm} number={index + 1} autoFocus={added === sample.id}
          onRemove={samples.length > 1 ? () => update((rows) => rows.filter((row) => row.id !== sample.id)) : undefined} />
      ))}
      <button type="button" className="samples__add" onClick={addSample}>
        <Icon name="plus" size={15} />
        {t("sampleAdd")}
      </button>
    </div>
  );
}

export function SamplePanel() {
  const [mode, setMode] = useState<Mode>("core");
  const id = useId();
  const acm = useAcmSamples();
  const action = t(acm.running ? "problemDebugStop" : "sampleRunAll");
  return (
    <section className="samples" aria-label={t("samplePanel")}>
      <header className="samples__header">
        <h2>{t("samplePanel")}</h2>
        <button type="button" className="samples__run-all" title={action} aria-label={action}
          disabled={!acm.running && (mode !== "acm" || !acm.canRun)}
          onClick={() => void (acm.running ? acm.stop() : acm.run())}>
          <Icon name={acm.running ? "stop" : "run"} />
          <span>{action}</span>
        </button>
      </header>
      <div ref={registerModeTabs} className="samples__modes" role="tablist" aria-label={t("sampleMode")}>
        {modes.map((value) => (
          <button key={value} type="button" className="pane-tab" role="tab" id={`${id}-${value}-tab`}
            aria-controls={`${id}-${value}`} aria-selected={mode === value} tabIndex={mode === value ? 0 : -1}
            onClick={() => setMode(value)}>
            {t(value === "core" ? "sampleCoreMode" : "sampleAcmMode")}
          </button>
        ))}
      </div>
      {acm.stopError && <p role="alert">{acm.stopError}</p>}
      <SampleList id={`${id}-core`} hidden={mode !== "core"} />
      <SampleList key={acm.fileId} id={`${id}-acm`} hidden={mode !== "acm"} acm={acm} />
    </section>
  );
}
