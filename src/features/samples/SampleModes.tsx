import { useId, type ReactNode } from "react";
import { t } from "../../i18n";
import { registerTabCommands } from "../../shared/ui/tabCommands";
import "./samples.css";

const modes = ["core", "acm"] as const;
export type SampleMode = (typeof modes)[number];
export const defaultSampleMode: SampleMode = "acm";
export const modeLabels = { core: "sampleCoreMode", acm: "sampleAcmMode" } as const;

function registerModeTabs(list: HTMLDivElement | null) {
  if (!list) return;
  return registerTabCommands(list, {
    select(tab) {
      tab.click();
      tab.focus();
    },
  });
}

interface SampleModesProps {
  mode: SampleMode;
  onChange: (mode: SampleMode) => void;
  children: ReactNode;
}

export function SampleModes({ mode, onChange, children }: SampleModesProps) {
  const id = useId();
  return (
    <>
      <div ref={registerModeTabs} className="samples__modes" role="tablist" aria-label={t("sampleMode")}>
        {modes.map((value) => (
          <button key={value} type="button" className="pane-tab" role="tab" id={`${id}-${value}-tab`}
            aria-controls={id} aria-selected={mode === value} tabIndex={mode === value ? 0 : -1}
            onClick={() => onChange(value)}>
            {t(modeLabels[value])}
          </button>
        ))}
      </div>
      <div id={id} role="tabpanel" aria-labelledby={`${id}-${mode}-tab`}>{children}</div>
    </>
  );
}
