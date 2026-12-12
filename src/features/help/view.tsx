import { t } from "../../i18n";
import { titledCommandIds } from "../../shared/commands";
import { Icon } from "../../shared/Icon";
import { SettingsPage } from "../settings/SettingsPage";
import { ShortcutList } from "../settings/shortcuts/ShortcutList";
import { useSettings } from "../../shared/settings";
import type { WorkspaceViewOptions, WorkspaceViewProps } from "../../workspace/views";
import "./help.css";

export const workspaceView = {
  id: "help",
  title: "helpMenu",
  icon: "info",
  variants: {
    start: { params: { topic: "start" }, title: "helpStart" },
    shortcuts: { params: { topic: "shortcuts" }, title: "shortcutSettings" },
  },
} satisfies WorkspaceViewOptions;

const steps = [
  ["editor", "files", "helpFiles"],
  ["plus", "helpMultiCursorTitle", "helpMultiCursor"],
  ["run", "problemRunLocal", "helpRun"],
  ["debug", "problemDebugStart", "helpDebug"],
  ["settings", "runDebugToolchain", "helpTools"],
] as const;

export default function HelpView({ title, params }: WorkspaceViewProps) {
  const { settings } = useSettings();
  return (
    <SettingsPage title={title}>
      {params.topic === workspaceView.variants.shortcuts.params.topic ? (
        <div className="shortcut-settings" data-selectable>
          <ShortcutList ids={titledCommandIds} overrides={settings?.keybindings} />
        </div>
      ) : (
        <div className="help-view" data-selectable>
          {steps.map(([icon, heading, text]) => (
            <section key={heading}>
              <h2><Icon name={icon} />{t(heading)}</h2>
              <p>{t(text)}</p>
            </section>
          ))}
        </div>
      )}
    </SettingsPage>
  );
}
