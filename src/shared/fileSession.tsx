import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createContext, useContext, useEffect, useRef, useState, type PropsWithChildren } from "react";
import { languageForFileName, type CodeLanguage } from "./codeLanguages";
import { useSettings } from "./settings";
import { t } from "../i18n";
import { openWorkspaceTarget } from "../workspace/navigation";

interface NativeFile { name: string; path: string; content: string }
export interface FolderEntry { name: string; path: string; isDirectory: boolean }
type OpenedPath = { kind: "file"; entry: NativeFile } | { kind: "folder"; entry: FolderEntry };

interface DocumentState {
  id: string;
  file?: NativeFile;
  text: string;
  saved: string;
  draftLanguage: CodeLanguage;
  templateLanguage?: CodeLanguage;
  error?: string;
}

interface FileSessionContext {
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

function documentName(doc: DocumentState) {
  return doc.file?.name ?? t("fileUntitled", {
    extension: doc.draftLanguage === "python" ? "py" : "cpp",
  });
}

function draft(id: string, language: CodeLanguage = fallbackLanguage, text = ""): DocumentState {
  return { id, text, saved: "", draftLanguage: language };
}

function reveal(id: string) {
  openWorkspaceTarget({ id: "file-editor", params: { document: id } });
}

export function FileSessionProvider({ children }: PropsWithChildren) {
  const { settings } = useSettings();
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
  const externalOpenQueue = useRef(Promise.resolve());

  function updateDocuments(update: (current: Record<string, DocumentState>) => Record<string, DocumentState>) {
    const next = update(documentsRef.current);
    documentsRef.current = next;
    setDocumentsState(next);
  }

  function activate(id: string) {
    if (!documentsRef.current[id] || activeIdRef.current === id) return;
    activeIdRef.current = id;
    setActiveIdState(id);
  }

  function setError(id: string, error?: string) {
    updateDocuments((current) => current[id]
      ? { ...current, [id]: { ...current[id], error } } : current);
  }

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void invoke<FolderEntry | null>("current_folder").then((next) => {
      if (active) setFolder(next ?? undefined);
    }).catch((cause) => { if (active) setError(activeIdRef.current, message(cause)); });
    return () => { active = false; };
  }, []);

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
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let active = true;
    void getCurrentWindow().onCloseRequested((event) => {
      if (Object.values(documentsRef.current).some((doc) => doc.text !== doc.saved) &&
        !window.confirm(t("fileConfirmClose"))) event.preventDefault();
    }).then((stop) => { if (active) unlisten = stop; else stop(); });
    return () => { active = false; unlisten?.(); };
  }, []);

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
      ? { ...current, [id]: { ...current[id], text } } : current);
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
    setFolder(next);
    setFolderRevision((value) => value + 1);
    setError(activeIdRef.current);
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
              updateFolder(opened.entry);
            }
          } catch (cause) { setError(activeIdRef.current, message(cause)); }
        }
      } finally { setBusy(false); }
    });
  }

  useEffect(() => {
    if (!isTauri() || getCurrentWindow().label !== "main") return;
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
  }, []);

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
      if (next) updateFolder(next);
    } catch (cause) { setError(activeIdRef.current, message(cause)); }
    finally { setBusy(false); }
  }

  async function closeFolder() {
    if (!isTauri() || busy || !folder) return;
    setBusy(true);
    try {
      await invoke<void>("close_folder");
      updateFolder(undefined);
    } catch (cause) { setError(activeIdRef.current, message(cause)); }
    finally { setBusy(false); }
  }

  async function openTemplate(file: string, language?: CodeLanguage) {
    openDocument(await invoke<NativeFile>("open_code_template", { file }), language);
  }

  async function openPath(path: string): Promise<string | undefined> {
    const existing = findOpenPath(path);
    if (existing) {
      activate(existing);
      reveal(existing);
      return existing;
    }
    if (!isTauri() || busy) return;
    setBusy(true);
    try { return openDocument(await invoke<NativeFile>("open_file_path", { path })); }
    catch (cause) { setError(activeIdRef.current, message(cause)); }
    finally { setBusy(false); }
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
          ...current[id], file: next, templateLanguage: saveAs ? undefined : doc.templateLanguage, saved: doc.text, error: undefined,
        } } : current);
        setFolderRevision((value) => value + 1);
      }
    } catch (cause) { setError(id, message(cause)); }
    finally { setBusy(false); }
  }

  return <Context value={{ documents, activeId, folder, folderRevision, busy,
    activate, closeDocuments, setText, newFile, openFile, openFolder, closeFolder, openPath, openTemplate, findOpenPath, saveFile }}>{children}</Context>;
}

export function useFileSession(id?: string) {
  const context = useContext(Context);
  if (!context) throw new Error("FileSessionProvider is missing");
  const doc = context.documents[id ?? context.activeId] ?? draft("doc-0");
  return {
    id: doc.id,
    activeId: context.activeId,
    name: documentName(doc),
    path: doc.file?.path,
    folder: context.folder,
    folderRevision: context.folderRevision,
    text: doc.text,
    language: doc.file ? languageForFileName(doc.file.name) : doc.draftLanguage,
    templateLanguage: doc.templateLanguage,
    revision: 0,
    dirty: doc.text !== doc.saved,
    busy: context.busy,
    error: doc.error,
    getDocument: (key: string) => {
      const entry = context.documents[key];
      return entry && { name: documentName(entry), dirty: entry.text !== entry.saved,
        path: entry.file?.path, error: entry.error,
        language: entry.file ? languageForFileName(entry.file.name) : entry.draftLanguage };
    },
    activate: context.activate,
    closeDocuments: context.closeDocuments,
    setText: (text: string) => context.setText(doc.id, text),
    newFile: context.newFile,
    openFile: context.openFile,
    openFolder: context.openFolder,
    closeFolder: context.closeFolder,
    openPath: context.openPath,
    openTemplate: context.openTemplate,
    findOpenPath: context.findOpenPath,
    saveFile: context.saveFile,
  };
}
