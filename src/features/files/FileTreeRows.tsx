import { invoke } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { t } from "../../i18n";
import { registerShortcutScope } from "../../shared/keybindings";
import { commandEntries, ContextMenu } from "../../shared/ContextMenu";
import { Input } from "../../shared/ui/Fields";
import { Icon } from "../../shared/Icon";
import { FileTypeIcon } from "../../shared/FileTypeIcon";
import { useFileSession, type FolderEntry } from "../../shared/fileSession";
import { fileClipboardCommands, type FileShellAction } from "../../shared/fileTreeClipboard";
import type { SidebarNavigationProps } from "../../workspace/sidebarMenu";
import "./file-tree.css";

const windowsShell = typeof navigator !== "undefined" && navigator.platform.startsWith("Win");

function canPasteFiles(path: string) {
  return invoke<boolean>("can_paste_files", { path }).catch(() => false);
}

function indent(depth: number) {
  return { "--menu-indent": `${Math.min(depth * 12, 72)}px` } as CSSProperties;
}

function EntryIcon({ directory, name }: { directory: boolean; name: string }) {
  return directory ? <Icon name="chevronRight" size={14} /> : <FileTypeIcon name={name} size={15} />;
}

function NameField({ directory, initial, onCancel, onSave }: {
  directory: boolean;
  initial?: string;
  onCancel(): void;
  onSave(name: string): Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(initial ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit() {
    if (saving) return;
    if (!name || name === initial) return onCancel();
    if (!name.trim()) return setError(t("fileInvalidName"));
    setSaving(true);
    try {
      await onSave(name);
      onCancel();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setSaving(false);
      input.current?.focus();
    }
  }

  return <div className="file-tree__edit">
    <div className="file-tree__row">
      <EntryIcon directory={directory} name={name} />
      <Input autoFocus ref={input} readOnly={saving} value={name} aria-invalid={!!error}
        aria-label={t(initial ? "fileRename" : directory ? "fileNewFolder" : "fileNew")}
        aria-description={t(directory ? "fileFolderNameHint" : "fileNameHint")}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
          event.stopPropagation();
          event.preventDefault();
          if (saving || event.repeat) return;
          if (event.key === "Escape") onCancel();
          else void submit();
        }}
        onBlur={() => { void submit(); }}
        onFocus={event => {
          if (initial && name === initial) {
            const dot = directory ? -1 : name.lastIndexOf(".");
            event.target.setSelectionRange(0, dot > 0 ? dot : name.length);
          }
        }}
        onChange={event => { setName(event.target.value); setError(""); }} />
    </div>
    {error && <div role="alert">{error}</div>}
  </div>;
}

interface TreeSelection {
  path?: string;
  focus: boolean;
  select(path: string, focus?: boolean): void;
}

function TreeNode({ entry, depth, revision, selection, root = false }: {
  entry: FolderEntry;
  depth: number;
  revision: number;
  selection: TreeSelection;
  root?: boolean;
}) {
  const files = useFileSession();
  const { path, name, isDirectory } = entry;
  const anchor = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; background: boolean; canPaste: boolean }>();
  const [editing, setEditing] = useState<"create" | "createFolder" | "rename">();
  const [error, setError] = useState("");
  const key = files.session.pathKey(path);
  const [expanded, setExpanded] = useState(() => files.session.ui.expanded?.includes(key) ?? root);
  useLayoutEffect(() => {
    if (!isDirectory) return;
    const { session } = files;
    const paths = new Set(session.ui.expanded);
    if (paths.has(key) === expanded) return;
    if (expanded) paths.add(key);
    else paths.delete(key);
    session.ui.expanded = [...paths];
    session.changed();
  }, [files.session, key, expanded, isDirectory]);
  const [entries, setEntries] = useState<FolderEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [refresh, setRefresh] = useState(0);

  const focus = selection.focus && selection.path === path;
  useLayoutEffect(() => {
    if (!focus) return;
    anchor.current?.focus({ preventScroll: true });
    anchor.current?.scrollIntoView({ block: "nearest" });
  }, [focus]);

  useEffect(() => {
    if (!isDirectory || !expanded) return;
    let active = true;
    setLoading(true);
    setLoadError("");
    void invoke<FolderEntry[]>("read_directory", { path }).then(next => {
      if (active) setEntries(next);
    }).catch(cause => {
      if (active) setLoadError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [isDirectory, path, expanded, revision, refresh]);

  function start(action: "create" | "createFolder" | "rename") {
    setError("");
    if (action !== "rename") setExpanded(true);
    setEditing(action);
  }

  async function remove() {
    setError("");
    try { await files.editFolderFile(entry, { action: "trash" }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  }

  async function shell(action: FileShellAction) {
    setError("");
    if (action !== "reveal") anchor.current?.focus({ preventScroll: true });
    try {
      const [pasted] = await files.fileShellAction(entry, action);
      if (pasted) {
        // A folder copied onto itself creates a sibling, not a child.
        if (isDirectory && pasted.path.startsWith(path.endsWith("\\") ? path : path + "\\")) setExpanded(true);
        selection.select(pasted.path, true);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  function openMenu(x: number, y: number, background = false) {
    selection.select(path);
    const pending = { x, y, background, canPaste: false };
    setMenu(pending);
    if (windowsShell && isDirectory) {
      void canPasteFiles(path).then(canPaste => {
        if (canPaste) setMenu(current => current === pending ? { ...pending, canPaste } : current);
      });
    }
  }

  const handleBackground = useEffectEvent((event: MouseEvent) => {
    const button = anchor.current;
    if (!button || button.closest("[inert]") || event.target !== event.currentTarget) return;
    if (event.type === "mousedown") {
      if (event.button !== 0) return;
      // Keep shortcuts on the root without toggling the folder or scrolling.
      event.preventDefault();
      button.focus({ preventScroll: true });
      selection.select(path);
      return;
    }
    event.preventDefault();
    openMenu(event.clientX, event.clientY, true);
  });
  useEffect(() => {
    if (!root || !windowsShell) return;
    const viewport = anchor.current?.closest<HTMLElement>(".scroll-area__viewport");
    if (!viewport) return;
    viewport.addEventListener("mousedown", handleBackground);
    viewport.addEventListener("contextmenu", handleBackground);
    return () => {
      viewport.removeEventListener("mousedown", handleBackground);
      viewport.removeEventListener("contextmenu", handleBackground);
    };
  }, [root, editing]);

  const runShortcut = useEffectEvent(shell);
  useLayoutEffect(() => {
    if (!windowsShell || !anchor.current) return;
    return registerShortcutScope(anchor.current, "editor", fileClipboardCommands(root, runShortcut));
  }, [root, editing]);

  const creating = editing === "create" || editing === "createFolder";
  return <li className={root ? "file-tree__root" : undefined} style={indent(depth)}>
    {editing === "rename" ?
      <NameField directory={isDirectory} initial={name} onCancel={() => setEditing(undefined)}
        onSave={name => files.editFolderFile(entry, { action: "rename", name })} /> :
      <button type="button" ref={anchor} title={path} className={isDirectory ? "file-tree__folder-toggle" : undefined}
        aria-expanded={isDirectory ? expanded : undefined} aria-current={selection.path === path || undefined}
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          selection.select(path);
          if (isDirectory) setExpanded(value => !value);
          else void files.openPath(path);
        }}
        onContextMenu={event => {
          event.preventDefault();
          openMenu(event.clientX, event.clientY);
        }}
        onKeyDown={event => {
          if (files.busy || event.repeat || (event.key !== "F2" && event.key !== "Delete")) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "F2") start("rename");
          else void remove();
        }}>
        <EntryIcon directory={isDirectory} name={name} />
        <span className="workbench-sidebar__label">{name}</span>
      </button>}
    {error && <div className="workbench-sidebar__status" role="alert">{error}</div>}
    {menu && <ContextMenu {...menu} anchor={menu.background ? null : anchor.current} label={name}
      editorShortcuts={windowsShell ? fileClipboardCommands(root, action => {
        setMenu(undefined);
        void shell(action);
      }) : undefined}
      entries={[
        ...(isDirectory ? [
          { id: "create", label: t("fileNew"), run: files.busy ? undefined : () => start("create") },
          { id: "createFolder", label: t("fileNewFolder"), run: files.busy ? undefined : () => start("createFolder") },
          { id: "refresh", label: t("fileFolderRefresh"), run: () => { setExpanded(true); setRefresh(n => n + 1); } },
        ] : []),
        ...(windowsShell ? [
          { id: "reveal", label: t("fileReveal"), separated: isDirectory, run: files.busy ? undefined : () => shell("reveal") },
          ...commandEntries(fileClipboardCommands(root, shell, {
            isDirectory, busy: files.busy, canPaste: menu.canPaste,
          }), root ? "editor.paste" : "editor.cut"),
        ] : []),
        ...(!menu.background ? [
          { id: "rename", label: t("fileRename"), separated: isDirectory || windowsShell, run: files.busy ? undefined : () => start("rename") },
          { id: "trash", label: t("fileDelete"), run: files.busy ? undefined : remove },
          ...(root ? commandEntries({ "file.closeFolder": files.busy ? undefined : files.closeFolder }, "file.closeFolder") : []),
        ] : []),
      ]} onDismiss={restore => { setMenu(undefined); if (restore) anchor.current?.focus(); }} />}
    {isDirectory && expanded && <ul className="workbench-sidebar__items">
      {creating && <li style={indent(depth + 1)}>
        <NameField key={editing} directory={editing === "createFolder"} onCancel={() => setEditing(undefined)}
          onSave={name => files.editFolderFile(entry, { action: editing, name })} />
      </li>}
      {loading && !entries.length && <li className="workbench-sidebar__status">{t("fileFolderLoading")}</li>}
      {loadError && <li className="workbench-sidebar__status" role="alert">{loadError}</li>}
      {!loadError && entries.map(child => <TreeNode key={child.path} entry={child} depth={depth + 1}
        selection={selection} revision={revision + refresh} />)}
    </ul>}
  </li>;
}

export function FileTreeRows({ depth }: SidebarNavigationProps) {
  const files = useFileSession();
  const [selected, setSelected] = useState({ path: files.path, focus: false });
  function select(path: string, focus = false) {
    setSelected({ path, focus });
  }
  useEffect(() => {
    setSelected(current => current.path === files.path ? current : { path: files.path, focus: false });
  }, [files.activeId, files.path, files.folder?.path]);

  if (!files.folder) {
    return <li style={indent(depth)}>
      <button type="button" disabled={files.busy} onClick={() => void files.openFolder()}>
        <span className="workbench-sidebar__label">{t("fileOpenFolder")}</span>
      </button>
    </li>;
  }

  return <TreeNode key={files.folder.path} entry={files.folder} depth={depth}
    selection={{ ...selected, select }} revision={files.folderRevision} root />;
}
