import { t } from "../../../i18n";
import { NumberSetting } from "../NumberSetting";
import type { SettingsSectionProps } from "../view";

export default function TerminalSection({ settings, saveChanges }: SettingsSectionProps) {
  return (
    <NumberSetting id="terminal-scrollback-lines" setting="terminalScrollbackLines" label={t("terminalScrollbackLines")}
      description={t("terminalScrollbackHint")} invalidMessage={t("terminalScrollbackInvalid")}
      min={1} max={100_000} value={settings.terminalScrollbackLines} saveChanges={saveChanges} />
  );
}
