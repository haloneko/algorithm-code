import { useContext, useState } from "react";
import { t } from "../i18n";
import { Icon } from "../shared/Icon";
import { ScrollArea } from "../shared/ui/ScrollArea";
import type { WorkspaceTarget } from "./layout";
import { WorkspaceSidebar } from "./sidebar";
import { workspaceSections } from "./sidebarMenu";
import { WorkspaceMenu } from "./WorkspaceMenu";

const railIconSize = 24;

export function WorkspaceNavigator({ sectionId, onSelectSection, onOpen, onUpdateTarget }: {
  sectionId?: string;
  onSelectSection: (id: string) => void;
  onUpdateTarget: (target: WorkspaceTarget) => void;
  onOpen: (target: WorkspaceTarget) => void;
}) {
  const sidebar = useContext(WorkspaceSidebar);
  const [visitedSections, setVisitedSections] = useState(() => sectionId ? [sectionId] : []);
  if (sectionId && !visitedSections.includes(sectionId)) setVisitedSections([...visitedSections, sectionId]);

  return (
    <>
      <ScrollArea as="aside" className="workspace-rail" orientation="vertical">
        <nav aria-label={t("workspaceCategories")}>
          {workspaceSections.map(({ id, title, icon }) => (
            <button key={id} type="button" title={t(title)} aria-label={t(title)}
              aria-controls="workspace-sidebar" aria-pressed={sidebar.visible && sectionId === id}
              onClick={() => {
                if (sidebar.visible && sectionId === id) {
                  sidebar.toggle();
                  return;
                }
                onSelectSection(id);
                sidebar.show();
              }}>
              <Icon name={icon} size={railIconSize} />
            </button>
          ))}
        </nav>
      </ScrollArea>
      <aside id="workspace-sidebar" className="workbench-sidebar" hidden={!sidebar.visible}>
        {workspaceSections.filter(({ id }) => visitedSections.includes(id)).map((section) => (
          <div key={section.id} className="workbench-sidebar__panel" hidden={section.id !== sectionId}>
            {section.Panel ? <section.Panel active={sidebar.visible && section.id === sectionId} />
              : <WorkspaceMenu section={section} onOpen={onOpen} onUpdateTarget={onUpdateTarget} />}
          </div>
        ))}
      </aside>
    </>
  );
}
