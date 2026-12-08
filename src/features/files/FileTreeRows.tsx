import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type CSSProperties } from "react";
import { t } from "../../i18n";
import { Icon } from "../../shared/Icon";
import { FileTypeIcon } from "../../shared/FileTypeIcon";
import { useFileSession, type FolderEntry } from "../../shared/fileSession";
import type { SidebarNavigationProps } from "../../workspace/sidebarMenu";
import "./file-tree.css";

function FolderNode({ folder, depth, revision, activePath, onOpenPath, root = false }: {
  folder: FolderEntry;
  depth: number;
  revision: number;
  activePath?: string;
  onOpenPath: (path: string) => void;
  root?: boolean;
}) {
  const [expanded, setExpanded] = useState(root);
  const [entries, setEntries] = useState<FolderEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const indent = { "--menu-indent": `${Math.min(depth * 12, 72)}px` } as CSSProperties;

  useEffect(() => {
    if (!expanded) return;
    let active = true;
    setLoading(true);
    setError(undefined);
    void invoke<FolderEntry[]>("read_directory", { path: folder.path }).then((next) => {
      if (active) setEntries(next);
    }).catch((cause) => {
      if (active) setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [folder.path, expanded, revision, refresh]);

  return <li className="file-tree__folder" style={indent}>
    <div className="file-tree__folder-row">
      <button type="button" className="file-tree__folder-toggle" title={folder.path}
        aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
        <Icon name="chevronRight" size={14} />
        <span className="workbench-sidebar__label">{folder.name}</span>
      </button>
      {root && <button type="button" className="file-tree__refresh" title={t("fileFolderRefresh")}
        aria-label={t("fileFolderRefresh")} onClick={() => setRefresh((value) => value + 1)}>↻</button>}
    </div>
    {expanded && <ul className="workbench-sidebar__items">
      {loading && <li className="workbench-sidebar__status">{t("fileFolderLoading")}</li>}
      {error && <li className="workbench-sidebar__status" role="alert">{error}</li>}
      {!loading && !error && entries.length === 0 &&
        <li className="workbench-sidebar__status">{t("fileFolderEmpty")}</li>}
      {!loading && !error && entries.map((entry) => entry.isDirectory
        ? <FolderNode key={entry.path} folder={entry} depth={depth + 1} revision={revision}
            activePath={activePath} onOpenPath={onOpenPath} />
        : <li key={entry.path} style={{ "--menu-indent": `${Math.min((depth + 1) * 12, 72)}px` } as CSSProperties}>
            <button type="button" title={entry.path} aria-current={activePath === entry.path || undefined}
              onClick={() => onOpenPath(entry.path)}>
              <FileTypeIcon name={entry.name} size={15} />
              <span className="workbench-sidebar__label">{entry.name}</span>
            </button>
          </li>)}
    </ul>}
  </li>;
}

export function FileTreeRows({ depth }: SidebarNavigationProps) {
  const files = useFileSession();
  if (!files.folder) {
    return <li style={{ "--menu-indent": `${depth * 12}px` } as CSSProperties}>
      <button type="button" onClick={() => void files.openFolder()}>
        <span className="workbench-sidebar__label">{t("fileOpenFolder")}</span>
      </button>
    </li>;
  }

  return <FolderNode key={files.folder.path} folder={files.folder} depth={depth}
    revision={files.folderRevision} activePath={files.path} root
    onOpenPath={(path) => {
      void files.openPath(path);
    }} />;
}
