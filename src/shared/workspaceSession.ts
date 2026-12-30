import { invoke, isTauri } from "@tauri-apps/api/core";
import type { CodeLanguage } from "./codeLanguages";
import type { DocumentState, FolderEntry, NativeFile } from "./fileSession";
import { scheduleWrite, flushWrite, flushPendingWrites } from "./pendingWrites";
import type { Layout } from "../workspace/layout";
import type { SavedBreakpoint } from "./editor/drafts/breakpoints";

interface StoredDocument {
  id: string;
  path?: string;
  version?: string | null;
  language: CodeLanguage;
  templateLanguage?: CodeLanguage;
  detachedName?: string;
  text?: string;
  reuseBackup?: boolean;
  file?: NativeFile;
}

export interface EditorState {
  cursor?: number;
  scrollTop?: number;
  scrollLeft?: number;
  breakpoints?: SavedBreakpoint[];
  watches?: string[];
}

interface WorkspaceUI {
  sidebarWidth?: number;
  sidebarVisible?: boolean;
  sidebarSection?: string;
  expanded?: string[];
  layout?: Pick<Layout, "root" | "focused">;
  editors?: Record<string, EditorState>;
}

interface Restored {
  folder?: FolderEntry | null;
  sidebarWidth?: number;
  workspace: { documents: StoredDocument[]; ui?: WorkspaceUI | null };
}

function isRecord<T>(value: T): value is T & Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEditor(value: unknown): EditorState {
  if (!isRecord(value)) return {};
  const editor: EditorState = {};
  for (const key of ["cursor", "scrollTop", "scrollLeft"] as const) {
    const offset = value[key];
    if (typeof offset === "number" && Number.isFinite(offset) && offset >= 0) editor[key] = offset;
  }
  if (Array.isArray(value.breakpoints)) {
    editor.breakpoints = value.breakpoints.filter((point): point is SavedBreakpoint =>
      isRecord(point) && typeof point.line === "number" && Number.isSafeInteger(point.line) && point.line > 0 &&
      typeof point.text === "string" && (point.before === undefined || typeof point.before === "string") &&
      (point.after === undefined || typeof point.after === "string")).slice(0, 256);
  }
  if (Array.isArray(value.watches)) {
    editor.watches = [...new Set(value.watches.filter((item): item is string =>
      typeof item === "string" && !!item.trim() && item.length <= 256 && !/[\x00-\x1f\x7f]/.test(item)))].slice(0, 32);
  }
  return editor;
}

function parseUI(value: WorkspaceUI | null | undefined): WorkspaceUI {
  if (!isRecord(value)) return {};
  const ui: WorkspaceUI = {};
  if (typeof value.sidebarVisible === "boolean") ui.sidebarVisible = value.sidebarVisible;
  if (typeof value.sidebarSection === "string") ui.sidebarSection = value.sidebarSection;
  if (typeof value.sidebarWidth === "number" && Number.isFinite(value.sidebarWidth) && value.sidebarWidth > 0) {
    ui.sidebarWidth = value.sidebarWidth;
  }
  if (Array.isArray(value.expanded)) ui.expanded = value.expanded.filter(path => typeof path === "string");
  if (isRecord(value.layout)) ui.layout = value.layout;
  if (isRecord(value.editors)) {
    const editors: Record<string, EditorState> = Object.create(null);
    for (const [key, editor] of Object.entries(value.editors)) editors[key] = parseEditor(editor);
    ui.editors = editors;
  }
  return ui;
}

export function restoreDocuments(entries: StoredDocument[], recoveredName: (name: string) => string) {
  const documents: Record<string, DocumentState> = {};
  let nextId = 1;
  for (const entry of entries) {
    if (/^doc-\d+$/.test(entry.id)) nextId = Math.max(nextId, Number(entry.id.slice(4)) + 1);
  }
  for (const entry of entries) {
    const { id, file, templateLanguage, language, detachedName, text } = entry;
    if (!/^doc-\d+$/.test(id) || documents[id]) continue;
    const base = { id, draftLanguage: language === "python" ? "python" as const : "cpp" as const, templateLanguage };
    const saved = templateLanguage ? file?.content.replace(/^\uFEFF/, "") : file?.content;
    if (file && saved !== undefined) {
      const conflict = text != null && text !== saved && (!entry.version || entry.version !== file.version);
      documents[id] = { ...base, file, saved, text: conflict ? saved : text ?? saved };
      if (conflict) {
        const draftId = "doc-" + nextId++;
        documents[draftId] = { ...base, id: draftId, text, saved: undefined, detachedName: recoveredName(file.name) };
      }
    } else if (text != null || !entry.path) {
      const name = entry.path?.split(/[\\/]/).pop();
      documents[id] = { ...base, text: text ?? "", saved: name || detachedName ? undefined : "",
        detachedName: name ? recoveredName(name) : detachedName ?? undefined };
    }
  }
  return { documents, nextId };
}

function storeDocument(doc: DocumentState): StoredDocument {
  return {
    id: doc.id, path: doc.file?.path, version: doc.file?.version,
    templateLanguage: doc.templateLanguage, language: doc.draftLanguage, detachedName: doc.detachedName,
    text: doc.text !== doc.saved ? doc.text : undefined,
  };
}

export class WorkspaceSession {
  readonly ui: WorkspaceUI;
  folder?: FolderEntry;
  selectOnOpen?: string;
  private documents: Record<string, DocumentState> = {};
  private error?: unknown;
  private disabled = false;
  private backedUp = new Map<string, string>();
  private backupFolder?: string;
  private readonly key = "workspace";

  constructor(data?: Restored) {
    this.folder = data?.folder ?? undefined;
    this.ui = parseUI(data?.workspace.ui);
    this.ui.sidebarWidth ??= data?.sidebarWidth;
  }

  static async load(folder: string | undefined, last: boolean, restore: boolean, recoveredName: (name: string) => string) {
    const data = await invoke<Restored>("load_workspace", { folder, last, restore });
    return { session: new WorkspaceSession(data), ...restoreDocuments(data.workspace.documents, recoveredName) };
  }

  updateDocuments(documents: Record<string, DocumentState>) {
    for (const [id, doc] of Object.entries(this.documents)) {
      if (documents[id] && documents[id].file?.path === doc.file?.path) continue;
      const previous = this.editorKey(id);
      if (!documents[id] && doc.file) continue;
      const editors = this.ui.editors;
      if (!editors?.[previous]) continue;
      if (documents[id]) {
        const key = this.editorKey(id, documents[id].file?.path ?? "");
        if (key === previous) continue;
        editors[key] = editors[previous];
      }
      delete editors[previous];
    }
    this.documents = documents;
    this.changed();
  }

  pathKey(path: string) {
    const root = this.folder?.path;
    const normalize = (value: string) => value.replace(/^\\\\\?\\/, "").replaceAll("\\", "/");
    const normalized = normalize(path);
    const prefix = root ? normalize(root).replace(/\/$/, "") + "/" : "";
    if (root && normalized === normalize(root)) return ".";
    return prefix && normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized;
  }

  private editorKey(id: string, path = this.documents[id]?.file?.path) {
    return path ? this.pathKey(path) : "draft:" + id;
  }

  editor(id: string): EditorState {
    return this.ui.editors?.[this.editorKey(id)] ?? {};
  }

  updateEditor(id: string, changes: Partial<EditorState>) {
    if (!this.documents[id]) return;
    const editors = this.ui.editors ??= Object.create(null);
    const key = this.editorKey(id);
    if (Object.entries(changes).every(([field, value]) => editors[key]?.[field as keyof EditorState] === value)) return;
    editors[key] = { ...editors[key], ...changes };
    this.changed();
  }

  changed() {
    if (!isTauri() || this.disabled) return;
    scheduleWrite(this.key, async () => {
      const folder = this.folder?.path;
      const drafts = new Map<string, string>();
      const documents = Object.values(this.documents).map(doc => {
        const stored = storeDocument(doc);
        // An empty untitled tab can still have a breakpoint or a watch expression.
        if (folder && !doc.file && stored.text === undefined) {
          const editor = this.editor(doc.id);
          if (editor.breakpoints?.length || editor.watches?.length) stored.text = doc.text;
        }
        if (stored.text !== undefined) {
          drafts.set(doc.id, stored.text);
          if (this.backupFolder === folder && this.backedUp.get(doc.id) === stored.text) {
            stored.text = undefined;
            stored.reuseBackup = true;
          }
        }
        return stored;
      });
      try {
        await invoke("save_workspace", { workspace: { folder, documents, ui: this.ui } });
        this.backedUp = drafts;
        this.backupFolder = folder;
        this.error = undefined;
      } catch (error) {
        this.backedUp.clear();
        this.error = error;
      }
    }, 1000);
  }

  disableWrites() {
    this.disabled = true;
  }

  async flush(mode: "workspace" | "close" = "workspace") {
    if (this.disabled && Object.values(this.documents).some(doc => doc.text !== doc.saved)) {
      throw new Error("Workspace recovery failed");
    }
    if (this.error) this.changed();
    if (mode === "close") await flushPendingWrites();
    else await flushWrite(this.key);
    if (this.error) throw this.error;
  }
}
