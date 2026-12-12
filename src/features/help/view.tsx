import { useRef, useState } from "react";
import { t } from "../../i18n";
import { titledCommandIds } from "../../shared/commands";
import { Icon } from "../../shared/Icon";
import { useSettings } from "../../shared/settings";
import type { WorkspaceViewOptions, WorkspaceViewProps } from "../../workspace/views";
import { SettingsPage } from "../settings/SettingsPage";
import { ShortcutList } from "../settings/shortcuts/ShortcutList";
import { workspaceView as settingsView } from "../settings/view";
import { topics } from "./topics";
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

export default function HelpView({ title, params, open }: WorkspaceViewProps) {
  const { settings } = useSettings();
  const guide = useRef<HTMLElement>(null);
  const [topic, setTopic] = useState<(typeof topics)[number]>(topics[0]);
  const { shortcuts } = workspaceView.variants;
  const { runDebug } = settingsView.variants;
  if (params.topic === shortcuts.params.topic) {
    return (
      <SettingsPage title={title}>
        <div className="shortcut-settings" data-selectable>
          <ShortcutList ids={titledCommandIds} overrides={settings?.keybindings} />
        </div>
      </SettingsPage>
    );
  }
  return (
    <section ref={guide} className="workspace workbench-page help-view">
      <div className="help-layout">
        <nav aria-label={t("helpTopics")}>
          <h1>{title}</h1>
          {topics.map((item) => (
            <button type="button" key={item.label} aria-current={topic === item ? "page" : undefined}
              onClick={() => {
                setTopic(item);
                guide.current?.scrollIntoView({ block: "start" });
              }}>
              <Icon name={item.icon} />{t(item.label)}
            </button>
          ))}
        </nav>
        <article data-selectable>
          <topic.Page />
          <footer>
            <button type="button" className="help-action"
              onClick={() => open({ id: workspaceView.id, params: shortcuts.params })}>
              {t("helpAllShortcuts")}<Icon name="chevronRight" size={14} />
            </button>
            <button type="button" className="help-action"
              onClick={() => open({ id: settingsView.id, params: runDebug.params })}>
              {t(runDebug.title)}<Icon name="chevronRight" size={14} />
            </button>
          </footer>
        </article>
      </div>
    </section>
  );
}
