import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type PropsWithChildren } from "react";
import { languageForFileName, type CodeLanguage } from "./codeLanguages";
import { cleanFiles, updateDocumentText, watchOpenFiles } from "./fileRefresh";
import { createFileTreeQueue, type FileShellAction } from "./fileTreeClipboard";
import { useSettings } from "./settings";
import { WorkspaceSession } from "./workspaceSession";
import { t } from "../i18n";
import { notifyDeletedDocument, openWorkspaceTarget } from "../workspace/navigation";

export interface NativeFile { name: string; path: string; content: string; version?: string | null }
export interface FolderEntry { name: string; path: string; isDirectory: boolean }
interface ShellResult { moves: [FolderEntry, FolderEntry][]; pasted: FolderEntry[]; error: string | null }
export type FileEdit = { action: "create" | "createFolder" | "rename"; name: string } | { action: "trash" };
type OpenedPath = { kind: "file"; entry: NativeFile } | { kind: "folder"; entry: FolderEntry };

export interface DocumentState {
  id: string;
  file?: NativeFile;
  detachedName?: string;
  text: string;
  textVersion?: number;
  saved: string | undefined;
  draftLanguage: CodeLanguage;
  templateLanguage?: CodeLanguage;
  error?: string;
}

interface FileSessionContext {
  session: WorkspaceSession;
  documents: Record<string, DocumentState>;
  activeId: string;
  folder?: FolderEntry;
  folderRevision: number;
  busy: boolean;
  activate(id: string): void;
  closeDocuments(ids: string[]): boolean;
  setText(id: string, text: string): void;
  newFile(language?: CodeLanguage, text?: string): Promise<void>;
  openFile(): Promise<void>;
  openFolder(): Promise<void>;
  closeFolder(): Promise<void>;
  openTemplate(file: string, language?: CodeLanguage): Promise<void>;
  findOpenPath(path: string): string | undefined;
  fileShellAction(entry: FolderEntry, action: FileShellAction): Promise<FolderEntry[]>;
  editFolderFile(entry: FolderEntry, edit: FileEdit): Promise<void>;
  openPath(path: string): Promise<string | undefined>;
  saveFile(saveAs?: boolean, id?: string): Promise<void>;
}

const Context = createContext<FileSessionContext | null>(null);
const fallbackLanguage: CodeLanguage = "cpp";

function message(error: unknown) {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) return String(error.message);
  return String(error);
}

function normalizedPath(path: string) {
  return path.replace(/^\\\\\?\\/, "").replaceAll("\\", "/").toLowerCase();
}

function relativeDocument(path: string, entry: FolderEntry) {
  const clean = (value: string) => value.replace(/^\\\\\?\\/, "").replaceAll("\\", "/");
  const source = clean(entry.path);
  const full = clean(path);
  const match = path.includes("\\") ? full.slice(0, source.length).toLowerCase() === source.toLowerCase()
    : full.startsWith(source);
  if (!match) return;
  if (full.length === source.length) return "";
  if (entry.isDirectory && full[source.length] === "/") return full.slice(source.length);
}

function documentName(doc: DocumentState) {
  return doc.file?.name ?? doc.detachedName ?? t("fileUntitled", {
    extension: doc.draftLanguage === "python" ? "py" : "cpp",
  });
}

function documentLanguage(doc: DocumentState) {
  return doc.file || doc.detachedName ? languageForFileName(documentName(doc)) : doc.draftLanguage;
}

function draft(id: string, language: CodeLanguage = fallbackLanguage, text = ""): DocumentState {
  return { id, text, saved: "", draftLanguage: language };
}

function reveal(id: string) {
  openWorkspaceTarget({ id: "file-editor", params: { document: id } });
}

export function FileSessionProvider({ children }: PropsWithChildren) {
  const { settings, loadFailed } = useSettings();
  const desktop = isTauri() && getCurrentWindow().label === "main";
  const [session, setSession] = useState(() => new WorkspaceSession());
  const currentSession = useRef(session);
  const [ready, setReady] = useState(!desktop);
  const startup = useRef<Promise<void> | undefined>(undefined);
  const closing = useRef(false);
  const defaultLanguage = settings?.editorDefaultLanguage;
  const [documents, setDocumentsState] = useState<Record<string, DocumentState>>(() => ({
    "doc-1": draft("doc-1", defaultLanguage),
  }));
  const documentsRef = useRef(documents);
  const nextId = useRef(2);
  const initialLanguageSynced = useRef(false);
  const [activeId, setActiveIdState] = useState("doc-1");
  const activeIdRef = useRef(activeId);
  const [folder, setFolder] = useState<FolderEntry>();
  const [folderRevision, setFolderRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [treeQueue] = useState(() => createFileTreeQueue(setBusy));
  const externalOpenQueue = useRef(Promise.resolve());

  function updateDocuments(update: (current: Record<string, DocumentState>) => Record<string, DocumentState>) {
    const next = update(documentsRef.current);
    documentsRef.current = next;
    if (ready || currentSession.current !== session) currentSession.current.updateDocuments(next);
    setDocumentsState(next);
  }

  // Reconnect only when the set of clean paths changes, not on every keystroke.
  const watchedPaths = busy ? "[]" : JSON.stringify(cleanFiles(documents).map(file => file.path));
  useEffect(() => {
    if (!isTauri() || watchedPaths === "[]") return;
    return watchOpenFiles(JSON.parse(watchedPaths), documentsRef, updateDocuments);
  }, [watchedPaths]);

  function activate(id: string) {
    if (!documentsRef.current[id] || activeIdRef.current === id) return;
    activeIdRef.current = id;
    setActiveIdState(id);
  }

  function setError(id: string, error?: string) {
    updateDocuments((current) => current[id]
      ? { ...current, [id]: { ...current[id], error } } : current);
  }

  async function restoreWorkspace(path: string | undefined, last: boolean, restore: boolean) {
    const loaded = await WorkspaceSession.load(path, last, restore, name => t("fileRecovered", { name }));
    // Include edits that arrived while the next workspace was reading from disk.
    if (ready) await currentSession.current.flush();
    const first = Object.keys(loaded.documents)[0];
    if (!first) loaded.documents["doc-1"] = draft("doc-1", defaultLanguage);
    nextId.current = Math.max(2, loaded.nextId);
    initialLanguageSynced.current = true;
    currentSession.current = loaded.session;
    updateDocuments(() => loaded.documents);
    activate(first ?? "doc-1");
    setFolder(loaded.session.folder);
    setSession(loaded.session);
    setFolderRevision(value => value + 1);
  }

  useEffect(() => {
    if (!desktop || startup.current || (!settings && !loadFailed)) return;
    startup.current = (async () => {
      const paths = await invoke<string[]>("take_pending_open_paths");
      const opened: NativeFile[] = [];
      let root: string | undefined;
      let failure: unknown;
      for (const path of paths) {
        try {
          const result = await invoke<OpenedPath>("open_external_path", { path });
          if (result.kind === "folder") root = result.entry.path;
          else opened.push(result.entry);
        } catch (cause) { failure = cause; }
      }
      await restoreWorkspace(root, !root && !opened.length, !!root || settings?.restoreWorkspace !== "off");
      for (const file of opened) openDocument(file);
      if (opened.length) currentSession.current.selectOnOpen = activeIdRef.current;
      if (failure) setError(activeIdRef.current, message(failure));
    })().catch(cause => {
      setError(activeIdRef.current, message(cause));
      currentSession.current.disableWrites();
      currentSession.current.updateDocuments(documentsRef.current);
    }).finally(() => setReady(true));
  }, [desktop, settings, loadFailed]);

  useEffect(() => {
    if (!defaultLanguage || initialLanguageSynced.current) return;
    initialLanguageSynced.current = true;
    const first = documentsRef.current["doc-1"];
    if (first && !first.file && !first.text && first.draftLanguage !== defaultLanguage) {
      updateDocuments((current) => ({ ...current,
        "doc-1": { ...current["doc-1"], draftLanguage: defaultLanguage },
      }));
    }
  }, [defaultLanguage]);

  useEffect(() => {
    if (!desktop) return;
    let unlisten: (() => void) | undefined;
    let active = true;
    void getCurrentWindow().onCloseRequested(async (event) => {
      event.preventDefault();
      if (closing.current) return;
      closing.current = true;
      try {
        await startup.current;
        await externalOpenQueue.current;
        await currentSession.current.flush("close");
        await getCurrentWindow().destroy();
      } catch (error) {
        closing.current = false;
        window.alert(t("workspaceSaveFailed") + "\n" + message(error));
      }
    }).then((stop) => { if (active) unlisten = stop; else stop(); });
    return () => { active = false; unlisten?.(); };
  }, [desktop]);

  function closeDocuments(ids: string[]) {
    if (ids.some((id) => {
      const doc = documentsRef.current[id];
      return doc && doc.text !== doc.saved;
    }) && !window.confirm(t("fileConfirmDiscard"))) return false;
    updateDocuments((current) => {
      const next = { ...current };
      for (const id of ids) delete next[id];
      return next;
    });
    if (ids.includes(activeIdRef.current)) {
      const next = Object.keys(documentsRef.current)[0];
      if (next) activate(next);
    }
    return true;
  }

  function setText(id: string, text: string) {
    updateDocuments((current) => current[id]
      ? { ...current, [id]: updateDocumentText(current[id], text) } : current);
  }

  async function newFile(language = defaultLanguage, text?: string) {
    const id = `doc-${nextId.current++}`;
    updateDocuments((current) => ({ ...current, [id]: draft(id, language, text) }));
    activate(id);
    reveal(id);
  }

  function findOpenPath(path: string) {
    const normalized = normalizedPath(path);
    return Object.values(documentsRef.current).find((doc) => doc.file &&
      normalizedPath(doc.file.path) === normalized)?.id;
  }

  function openDocument(next: NativeFile, templateLanguage?: CodeLanguage) {
    const existing = findOpenPath(next.path);
    if (existing) {
      activate(existing);
      reveal(existing);
      return existing;
    }
    const id = `doc-${nextId.current++}`;
    updateDocuments((current) => ({ ...current, [id]: {
      id, file: next, templateLanguage, text: next.content, saved: next.content,
      draftLanguage: languageForFileName(next.name) ?? fallbackLanguage,
    } }));
    activate(id);
    reveal(id);
    return id;
  }

  function updateFolder(next?: FolderEntry) {
    currentSession.current.folder = next;
    setFolder(next);
    setFolderRevision((value) => value + 1);
    setError(activeIdRef.current);
  }

  async function switchFolder(next?: FolderEntry) {
    const previous = currentSession.current;
    if (next?.path === previous.folder?.path) return;
    try {
      await restoreWorkspace(next?.path, false, true);
      previous.disableWrites();
    } catch (error) {
      if (previous.folder) await invoke("open_external_path", { path: previous.folder.path });
      else await invoke("close_folder");
      throw error;
    }
  }

  function queueExternalPaths(paths: string[]) {
    if (paths.length === 0) return;
    externalOpenQueue.current = externalOpenQueue.current.then(async () => {
      setBusy(true);
      try {
        for (const path of paths) {
          try {
            const opened = await invoke<OpenedPath>("open_external_path", { path });
            if (opened.kind === "file") {
              openDocument(opened.entry);
            } else {
              await switchFolder(opened.entry);
            }
          } catch (cause) { setError(activeIdRef.current, message(cause)); }
        }
      } finally { setBusy(false); }
    });
  }

  useEffect(() => {
    if (!desktop || !ready) return;
    const nativeWindow = getCurrentWindow();
    let active = true;
    let stops: (() => void)[] = [];
    const drainPending = async () => {
      try {
        const paths = await invoke<string[]>("take_pending_open_paths");
        if (active) queueExternalPaths(paths);
      } catch (cause) { if (active) setError(activeIdRef.current, message(cause)); }
    };
    void Promise.allSettled([
      nativeWindow.onDragDropEvent((event) => {
        if (active && event.payload.type === "drop") queueExternalPaths(event.payload.paths);
      }),
      nativeWindow.listen("open-paths-requested", () => { if (active) void drainPending(); }),
    ]).then((results) => {
      stops = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
      if (active) void drainPending();
      else stops.forEach((stop) => stop());
      for (const result of results) {
        if (result.status === "rejected" && active) setError(activeIdRef.current, message(result.reason));
      }
    });
    return () => { active = false; stops.forEach((stop) => stop()); };
  }, [desktop, ready]);

  async function openFile() {
    if (!isTauri() || busy) return;
    setBusy(true);
    try {
      const next = await invoke<NativeFile | null>("open_file");
      if (next) openDocument(next);
    } catch (cause) { setError(activeIdRef.current, message(cause)); }
    finally { setBusy(false); }
  }

  async function openFolder() {
    if (!isTauri() || busy) return;
    setBusy(true);
    try {
      const next = await invoke<FolderEntry | null>("open_folder");
      if (next) await switchFolder(next);
    } catch (cause) { setError(activeIdRef.current, message(cause)); }
    finally { setBusy(false); }
  }

  async function closeFolder() {
    if (!isTauri() || busy || !folder) return;
    setBusy(true);
    try {
      await invoke<void>("close_folder");
      await switchFolder(undefined);
    } catch (cause) { setError(activeIdRef.current, message(cause)); }
    finally { setBusy(false); }
  }

  async function openTemplate(file: string, language?: CodeLanguage) {
    openDocument(await invoke<NativeFile>("open_code_template", { file }), language);
  }

  async function loadPath(path: string, afterPaste = false): Promise<string | undefined> {
    const existing = findOpenPath(path);
    if (existing) {
      activate(existing);
      reveal(existing);
      return existing;
    }
    try {
      const file = await invoke<NativeFile | null>("open_file_path", { path, afterPaste });
      if (file) return openDocument(file);
    } catch (cause) { setError(activeIdRef.current, message(cause)); }
  }

  async function openPath(path: string) {
    if (!isTauri() || busy) return;
    return treeQueue.run(() => loadPath(path));
  }

  function syncEntry(entry: FolderEntry, result: FolderEntry | null) {
    const closed: string[] = [];
    updateDocuments(current => {
      const next = { ...current };
      for (const doc of Object.values(current)) {
        if (!doc.file) continue;
        const suffix = relativeDocument(doc.file.path, entry);
        if (suffix === undefined) continue;
        if (result) {
          const tail = result.path.includes("\\") ? suffix.replaceAll("/", "\\") : suffix;
          const file = { ...doc.file, name: suffix ? doc.file.name : result.name, path: result.path + tail };
          next[doc.id] = { ...doc, file, error: undefined };
        } else if (doc.text !== doc.saved) {
          // Ctrl+S should ask where to save the draft instead of recreating a trashed path.
          next[doc.id] = { ...doc, file: undefined, detachedName: doc.file.name, saved: undefined, error: undefined };
        } else closed.push(doc.id);
      }
      return next;
    });
    if (closed.length) {
      closeDocuments(closed);
      closed.forEach(notifyDeletedDocument);
    }
  }

  async function fileShellAction(entry: FolderEntry, action: FileShellAction) {
    if (busy && !treeQueue.pending) throw new Error(t("fileOperationBusy"));
    return treeQueue.run(() => runShellAction(entry, action));
  }

  async function runShellAction(entry: FolderEntry, action: FileShellAction) {
    try {
      const result = await invoke<ShellResult>("file_shell_action", { path: entry.path, action });
      for (const [source, target] of result.moves) syncEntry(source, target);
      if (result.error) throw result.error;
      if (result.pasted.length === 1 && !result.pasted[0].isDirectory) {
        await loadPath(result.pasted[0].path, true);
      }
      return result.pasted;
    } catch (cause) {
      if (cause === "fileInvalidTarget" || cause === "fileNameConflict" || cause === "fileClipboardEmpty" ||
          cause === "filePasteRecursive" || cause === "filePasteCancelled" || cause === "fileShellUnavailable") {
        throw new Error(t(cause));
      }
      throw cause;
    } finally {
      if (action === "paste") setFolderRevision(value => value + 1);
    }
  }

  useEffect(() => {
    if (!folder) return;
    // Pick up changes made in Explorer, including cuts pasted outside the app.
    const refresh = () => setFolderRevision(value => value + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [folder]);

  async function editFolderFile(entry: FolderEntry, edit: FileEdit) {
    if (busy) throw new Error(t("fileOperationBusy"));
    const { path, isDirectory } = entry;
    const creating = edit.action === "create" || edit.action === "createFolder";
    if (edit.action === "trash") {
      const dirty = Object.values(documentsRef.current).some(doc => doc.file && doc.text !== doc.saved &&
        relativeDocument(doc.file.path, entry) !== undefined);
      const prompt = t(isDirectory ? "fileTrashFolderConfirm" : "fileDeleteConfirm", { name: entry.name });
      if (!window.confirm(prompt + (dirty ? "\n" + t("fileKeepDraft") : ""))) return;
    } else {
      const destination = creating ? path + "/" + edit.name :
        path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1) + edit.name;
      const open = findOpenPath(destination);
      if (open && (creating || open !== findOpenPath(path))) throw new Error(t("fileNameConflict"));
    }

    setBusy(true);
    try {
      const result = await invoke<FolderEntry | null>("edit_folder_file", {
        path, edit: { ...edit, directory: isDirectory },
      });
      if (!creating && path === folder?.path) updateFolder(result ?? undefined);
      else setFolderRevision(value => value + 1);
      if (creating) {
        if (result && !result.isDirectory) openDocument({ name: result.name, path: result.path, content: "" });
        return;
      }

      syncEntry(entry, result);
    } catch (cause) {
      if (cause === "fileInvalidName" || cause === "fileNameConflict" || cause === "fileInvalidTarget") {
        throw new Error(t(cause));
      }
      throw cause;
    } finally { setBusy(false); }
  }

  async function saveFile(saveAs = false, id = activeIdRef.current) {
    if (!isTauri() || busy) return;
    const doc = documentsRef.current[id];
    if (!doc) return;
    setBusy(true);
    try {
      const next = await invoke<NativeFile | null>("save_file", {
        content: doc.text, saveAs, suggestedName: documentName(doc), existingPath: doc.file?.path,
      });
      if (next) {
        updateDocuments((current) => current[id] ? { ...current, [id]: {
          ...current[id], file: next, detachedName: undefined, templateLanguage: saveAs ? undefined : doc.templateLanguage, saved: doc.text, error: undefined,
        } } : current);
        setFolderRevision((value) => value + 1);
      }
    } catch (cause) { setError(id, message(cause)); }
    finally { setBusy(false); }
  }

  if (!ready) return null;
  return <Context value={{ session, documents, activeId, folder, folderRevision, busy,
    activate, closeDocuments, setText, newFile, openFile, openFolder, closeFolder, editFolderFile, fileShellAction, openPath, openTemplate, findOpenPath, saveFile }}>{children}</Context>;
}

export function useFileSession(id?: string) {
  const context = useContext(Context);
  if (!context) throw new Error("FileSessionProvider is missing");
  const doc = context.documents[id ?? context.activeId] ?? draft("doc-0");
  const lineSeparator = useMemo(() => doc.saved?.match(/\r\n?|\n/)?.[0], [doc.saved]);
  return {
    session: context.session,
    documentIds: Object.keys(context.documents),
    id: doc.id,
    activeId: context.activeId,
    name: documentName(doc),
    path: doc.file?.path,
    folder: context.folder,
    folderRevision: context.folderRevision,
    text: doc.text,
    textVersion: doc.textVersion ?? 0,
    lineSeparator,
    language: documentLanguage(doc),
    templateLanguage: doc.templateLanguage,
    revision: 0,
    dirty: doc.text !== doc.saved,
    busy: context.busy,
    error: doc.error,
    getDocument: (key: string) => {
      const entry = context.documents[key];
      return entry && { name: documentName(entry), dirty: entry.text !== entry.saved,
        path: entry.file?.path, error: entry.error,
        language: documentLanguage(entry) };
    },
    activate: context.activate,
    closeDocuments: context.closeDocuments,
    setText: (text: string) => context.setText(doc.id, text),
    newFile: context.newFile,
    openFile: context.openFile,
    openFolder: context.openFolder,
    closeFolder: context.closeFolder,
    editFolderFile: context.editFolderFile,
    fileShellAction: context.fileShellAction,
    openPath: context.openPath,
    openTemplate: context.openTemplate,
    findOpenPath: context.findOpenPath,
    saveFile: context.saveFile,
  };
}
