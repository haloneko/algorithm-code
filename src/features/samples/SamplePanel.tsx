import { useId, useState } from "react";
import { t } from "../../i18n";
import { Icon } from "../../shared/Icon";
import { Select } from "../../shared/ui/Fields";
import { registerTabCommands } from "../../shared/ui/tabCommands";
import { SidebarDisclosure } from "../../workspace/SidebarDisclosure";
import "./samples.css";

const modes = ["core", "acm"] as const;
type Mode = (typeof modes)[number];

function registerModeTabs(list: HTMLDivElement | null) {
  if (!list) return;
  return registerTabCommands(list, {
    select(tab) {
      tab.click();
      tab.focus();
    },
  });
}

function SampleCase({ mode, number, onRemove }: { mode: Mode; number: number; onRemove?: () => void }) {
  const [expanded, setExpanded] = useState(true);
  const fieldsId = useId();
  const title = t("sampleNumber", { number });
  const core = mode === "core";

  return (
    <section className="samples__case" aria-label={title}>
      <header className="samples__case-header">
        <button type="button" className="samples__toggle" aria-expanded={expanded} aria-controls={fieldsId}
          onClick={() => setExpanded(!expanded)}>
          <Icon name="chevronRight" size={15} />
          <span className="workbench-sidebar__label">{title}</span>
        </button>
        <button type="button" className="samples__action" disabled
          aria-label={t("sampleRun", { number })} title={t("sampleRun", { number })}>
          <Icon name="run" />
        </button>
        <button type="button" className="samples__action" disabled
          aria-label={t("sampleDebug", { number })} title={t("sampleDebug", { number })}>
          <Icon name="debug" />
        </button>
        {onRemove && <button type="button" className="samples__action" onClick={onRemove}
          aria-label={t("sampleRemove", { number })} title={t("sampleRemove", { number })}>
          <Icon name="close" size={14} />
        </button>}
      </header>
      <SidebarDisclosure id={fieldsId} expanded={expanded}>
        <div className="samples__fields">
          {core ? ["[2, 7, 11, 15]", t("sampleScalarExample")].map((example, index) => (
            <label key={index}>
              {t("sampleArgument", { number: index + 1 })}
              <textarea className="ui-field" data-selectable rows={1} spellCheck={false}
                placeholder={example} autoFocus={number > 1 && index === 0} />
            </label>
          )) : (
            <label>
              {t("sampleInput")}
              <textarea className="ui-field" data-selectable rows={3} spellCheck={false} autoFocus={number > 1} />
            </label>
          )}
          <label>
            {t("sampleExpected")}
            <textarea className="ui-field" data-selectable rows={core ? 1 : 3} spellCheck={false}
              placeholder={core ? "[0, 1]" : undefined} />
          </label>
          <div className="samples__result">
            <span>{t(core ? "sampleReturn" : "sampleOutput")}</span>
            <output>{t("sampleNotRun")}</output>
          </div>
        </div>
      </SidebarDisclosure>
    </section>
  );
}

function SampleList({ mode, hidden, id }: { mode: Mode; hidden: boolean; id: string }) {
  const [ids, setIds] = useState([1]);
  return (
    <div id={id} role="tabpanel" aria-labelledby={`${id}-tab`} hidden={hidden}>
      {mode === "core" && (
        <label className="samples__entry">
          {t("sampleEntry")}
          <Select className="ui-select--quiet" aria-label={t("sampleEntry")} title={t("sampleEntryHint")} value="auto"
            disabled options={[{ value: "auto", label: t("sampleAutoEntry") }]} onValueChange={() => {}} />
        </label>
      )}
      {ids.map((id, index) => (
        <SampleCase key={id} mode={mode} number={index + 1}
          onRemove={ids.length > 1 ? () => setIds(ids.filter((item) => item !== id)) : undefined} />
      ))}
      <button type="button" className="samples__add" onClick={() => setIds([...ids, ids[ids.length - 1] + 1])}>
        <Icon name="plus" size={15} />
        {t("sampleAdd")}
      </button>
    </div>
  );
}

export function SamplePanel() {
  const [mode, setMode] = useState<Mode>("core");
  const id = useId();
  return (
    <section className="samples" aria-label={t("samplePanel")}>
      <header className="samples__header">
        <h2>{t("samplePanel")}</h2>
        <button type="button" className="samples__run-all" disabled title={t("sampleRunAll")} aria-label={t("sampleRunAll")}>
          <Icon name="run" />
          <span>{t("sampleRunAll")}</span>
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
      {modes.map((value) => <SampleList key={value} id={`${id}-${value}`} mode={value} hidden={mode !== value} />)}
    </section>
  );
}
