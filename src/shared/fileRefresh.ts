import { Channel, invoke, Resource } from "@tauri-apps/api/core";
import type { DocumentState, NativeFile } from "./fileSession";

type Documents = Record<string, DocumentState>;
type Update = (current: Documents) => Documents;

export function updateDocumentText(doc: DocumentState, text: string): DocumentState {
  if (doc.text === text) return doc;
  return { ...doc, text, textVersion: (doc.textVersion ?? 0) + 1 };
}

export function cleanFiles(documents: Documents) {
  return Object.values(documents).flatMap(doc => doc.file && doc.text === doc.saved ? [doc.file] : []);
}

export function applyFileChanges(snapshot: Documents, current: Documents, changes: NativeFile[]): Documents {
  const byPath = new Map(changes.map(file => [file.path, file]));
  let next = current;
  for (const doc of Object.values(current)) {
    // An edit, save, rename or reopen while the read was pending invalidates this result.
    if (!doc.file || doc !== snapshot[doc.id] || doc.text !== doc.saved) continue;
    const file = byPath.get(doc.file.path);
    if (!file) continue;
    // Template opening strips the UTF-8 BOM. Keep refresh consistent with it.
    const content = doc.templateLanguage ? file.content.replace(/^\uFEFF/, "") : file.content;
    if (file.version === doc.file.version && content === doc.text) continue;
    if (next === current) next = { ...current };
    next[doc.id] = { ...updateDocumentText(doc, content), file: { ...file, content }, saved: content };
  }
  return next;
}

export function watchOpenFiles(paths: string[], documents: { current: Documents }, update: (fn: Update) => void) {
  let stopped = false;
  let resource: Resource | undefined;
  let fallback: number | undefined;
  let timer: number | undefined;
  let retry: number | undefined;
  let pending = new Set<string>();
  let queue = Promise.resolve();

  function refresh(changed?: Set<string>) {
    // Serialize reads so two quick saves cannot complete out of order.
    queue = queue.then(async () => {
      if (stopped) return;
      const snapshot = documents.current;
      const files = cleanFiles(snapshot)
        .filter(file => !changed || changed.has(file.path))
        // A real notification wins even on filesystems with coarse timestamps.
        .map(({ path, version }) => ({ path, version: changed ? null : version }));
      if (!files.length) return;
      const changes = await invoke<NativeFile[]>("read_changed_files", { files });
      if (stopped) return;
      if (changes.length) update(current => applyFileChanges(snapshot, current, changes));
      if (changed && changes.length < files.length) {
        // Some editors briefly lock or remove the target while saving.
        window.clearTimeout(retry);
        retry = window.setTimeout(rescan, 500);
      }
    }).catch(error => console.warn("Could not refresh open files", error));
  }

  const rescan = () => refresh();
  const onChange = new Channel<string[]>((changed) => {
    if (stopped) return;
    if (!changed.length) return rescan();
    for (const path of changed) pending.add(path);
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      refresh(pending);
      pending = new Set();
    }, 100);
  });
  void invoke<number>("watch_open_files", { paths, onChange }).then((rid) => {
    resource = new Resource(rid);
    if (stopped) return resource.close();
    // Catch writes between opening a file and installing the directory watcher.
    rescan();
  }, () => {
    if (stopped) return;
    // Some network shares do not support native change notifications.
    fallback = window.setInterval(rescan, 1500);
    rescan();
  });
  window.addEventListener("focus", rescan);
  return () => {
    stopped = true;
    window.removeEventListener("focus", rescan);
    window.clearTimeout(timer);
    window.clearTimeout(retry);
    window.clearInterval(fallback);
    void resource?.close();
  };
}
