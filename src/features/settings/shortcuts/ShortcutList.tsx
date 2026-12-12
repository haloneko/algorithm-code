import type { ReactNode } from "react";
import { t } from "../../../i18n";
import { commands, isConfigurable, scopeLabels, shortcutFor, type ShortcutOverrides, type TitledCommandId } from "../../../shared/commands";
import { formatShortcut } from "../../../shared/keybindings";
import "./shortcuts.css";

interface ShortcutListProps<Id extends TitledCommandId> {
  ids: readonly Id[];
  overrides?: ShortcutOverrides;
  renderActions?: (id: Id, label: string, shortcut: string | null) => ReactNode;
}

export function ShortcutList<Id extends TitledCommandId>({ ids, overrides, renderActions }: ShortcutListProps<Id>) {
  return (
    <div className="shortcut-list" data-readonly={!renderActions}>
      <div className="shortcut-list__head" aria-hidden="true">
        <span>{t("shortcutCommand")}</span>
        <span>{t("shortcutBinding")}</span>
        {renderActions && <span>{t("shortcutActions")}</span>}
      </div>
      {ids.map((id) => {
        const shortcut = shortcutFor(id, overrides);
        if (!renderActions && !shortcut) return null;
        const label = t(commands[id].titleKey);
        return (
          <div className="shortcut-row" key={id} role="group" aria-label={label}>
            <div className="shortcut-command">
              <strong>{label}</strong>
              {renderActions && <small>{t(scopeLabels[commands[id].scope])}</small>}
            </div>
            <div className="shortcut-binding">
              {shortcut ? shortcut.split("+").map((part, index) => (
                <span className="shortcut-binding__part" key={index}>
                  {index > 0 && <span>+</span>}<kbd>{formatShortcut(part)}</kbd>
                </span>
              )) : t(isConfigurable(id) && overrides?.[id] === null ? "shortcutDisabled" : "shortcutUnassigned")}
            </div>
            {renderActions?.(id, label, shortcut)}
          </div>
        );
      })}
    </div>
  );
}
