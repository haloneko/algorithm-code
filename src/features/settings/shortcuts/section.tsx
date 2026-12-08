import { useLayoutEffect, useRef, useState } from "react";
import { locale, t } from "../../../i18n";
import {
  commands, configurableCommandIds, planShortcutChange, scopeLabels, shortcutFor, type ConfigurableCommandId,
} from "../../../shared/commands";
import { formatShortcut, registerShortcutRecorder } from "../../../shared/keybindings";
import { StatusMessage } from "../../../shared/StatusMessage";
import type { SettingsSectionProps } from "../view";
import "./shortcuts.css";

type Binding = string | null | undefined;
type Conflict = { command: ConfigurableCommandId; binding: Binding; others: ConfigurableCommandId[]; reserved: boolean };

export default function ShortcutsSection({ settings, saving, saveChanges }: SettingsSectionProps) {
  const [recording, setRecording] = useState<ConfigurableCommandId>();
  const [conflict, setConflict] = useState<Conflict>();
  const recordButton = useRef<HTMLButtonElement>(null);
  const overrides = settings.keybindings;

  function save(id: ConfigurableCommandId, binding: Binding, confirmed: readonly ConfigurableCommandId[] = []) {
    const change = planShortcutChange(id, binding, overrides);
    if (change.reserved || change.conflicts.some((other) => !confirmed.includes(other))) {
      setConflict({ command: id, binding, reserved: change.reserved, others: change.conflicts ?? [] });
      return;
    }
    setConflict(undefined);
    void saveChanges({ keybindings: change.keybindings });
  }

  useLayoutEffect(() => {
    const button = recordButton.current;
    if (!recording || !button) return;
    return registerShortcutRecorder(button, (shortcut) => {
      setRecording(undefined);
      if (shortcut !== undefined) save(recording, shortcut);
    });
  });

  return (
    <div className="shortcut-settings">
      <div className="shortcut-list">
        <div className="shortcut-list__head" aria-hidden="true">
          <span>{t("shortcutCommand")}</span>
          <span>{t("shortcutBinding")}</span>
          <span>{t("shortcutActions")}</span>
        </div>
        {configurableCommandIds.map((id) => {
          const label = t(commands[id].titleKey);
          const shortcut = shortcutFor(id, overrides);
          const active = recording === id;
          return (
            <div className="shortcut-row" key={id} role="group" aria-label={label}>
              <div className="shortcut-command">
                <strong>{label}</strong>
                <small>{t(scopeLabels[commands[id].scope])}</small>
              </div>
              <div className="shortcut-binding">
                {shortcut ? shortcut.split("+").map((part, index) => (
                  <span className="shortcut-binding__part" key={index}>
                    {index > 0 && <span>+</span>}<kbd>{formatShortcut(part)}</kbd>
                  </span>
                )) : t(overrides[id] === null ? "shortcutDisabled" : "shortcutUnassigned")}
              </div>
              <div className="shortcut-actions">
                <button type="button" className="shortcut-record" ref={active ? recordButton : undefined}
                  aria-label={t("shortcutRecordFor", { command: label })} aria-pressed={active}
                  aria-disabled={saving}
                  onBlur={() => { if (active) setRecording(undefined); }}
                  onClick={(event) => {
                    if (saving) return;
                    event.currentTarget.focus({ preventScroll: true });
                    setConflict(undefined);
                    setRecording(active ? undefined : id);
                  }}>
                  <span aria-hidden="true" data-visible={!active}>{t("shortcutRecord")}</span>
                  <span aria-hidden="true" data-visible={active}>{t("shortcutCancelRecording")}</span>
                </button>
                {shortcut !== null && <button type="button" disabled={saving || active}
                  onClick={() => save(id, null)}>{t("shortcutDisable")}</button>}
                {overrides?.[id] !== undefined && <button type="button" disabled={saving || active}
                  onClick={() => save(id, undefined)}>{t("shortcutRestoreDefault")}</button>}
              </div>
            </div>
          );
        })}
      </div>
      {conflict && (
        <div className="shortcut-conflict">
          <StatusMessage state="error">{conflict.reserved ? t("shortcutReserved") : t("shortcutConflict", {
            command: new Intl.ListFormat(locale).format(conflict.others.map((id) => t(commands[id].titleKey))),
          })}</StatusMessage>
          {!conflict.reserved && <button type="button" disabled={saving}
            onClick={() => save(conflict.command, conflict.binding, conflict.others)}>{t("shortcutReplace")}</button>}
          <button type="button" onClick={() => setConflict(undefined)}>{t("cancel")}</button>
        </div>
      )}
    </div>
  );
}
