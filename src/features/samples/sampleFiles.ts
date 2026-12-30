import { invoke, isTauri } from "@tauri-apps/api/core";
import { createContext, createElement, useContext, useEffect, useRef, useState, type PropsWithChildren } from "react";
import { useFileSession } from "../../shared/fileSession";
import { flushWrite, scheduleWrite } from "../../shared/pendingWrites";
import { defaultSampleMode, type SampleMode } from "./SampleModes";
import type { Sample } from "./samples";

interface FileSamples {
  mode: SampleMode;
  selected?: string;
  suites: Record<string, Sample[]>;
  revision: number;
  fault?: { textVersion: number; line: number };
  loadError?: string;
  saveError?: string;
}

interface SampleFile {
  version: 1;
  mode: SampleMode;
  entry: string | null;
  suites: Record<string, Pick<Sample, "input" | "expected" | "args">[]>;
}

interface SampleFilesContextValue {
  files: Record<string, FileSamples>;
  setFiles: React.Dispatch<React.SetStateAction<Record<string, FileSamples>>>;
  scheduled: React.MutableRefObject<Map<string, { path: string; revision: number }>>;
}

const empty: FileSamples = { mode: defaultSampleMode, suites: {}, revision: 0 };
const SampleFilesContext = createContext<SampleFilesContextValue | null>(null);

export function serializeSamples(group: FileSamples): SampleFile {
  return {
    version: 1, mode: group.mode, entry: group.selected || null,
    suites: Object.fromEntries(Object.entries(group.suites).map(([key, rows]) => [
      key, rows.map(({ input, expected, args }) => args
        ? { input, expected, args: Array.from(args, value => value ?? "") }
        : { input, expected }),
    ])),
  };
}

export function restoreSamples(data: SampleFile): FileSamples {
  return {
    mode: data.mode, selected: data.entry ?? undefined, revision: 0,
    suites: Object.fromEntries(Object.entries(data.suites).map(([key, rows]) => [
      key, rows.map((row, index) => ({ ...row, id: index + 1 })),
    ])),
  };
}

export function SampleFilesProvider({ children }: PropsWithChildren) {
  const file = useFileSession();
  const [files, setFiles] = useState<Record<string, FileSamples>>({});
  const scheduled = useRef(new Map<string, { path: string; revision: number }>());
  const { id, path } = file;
  const loading = !!path && isTauri() && !files[id];

  useEffect(() => {
    if (!loading || !path) return;
    let active = true;
    async function load(path: string) {
      await flushWrite(path);
      if (!active) return;
      const data = await invoke<SampleFile | null>("load_sample_file", { path });
      if (!active) return;
      const group = data ? restoreSamples(data) : empty;
      if (data) scheduled.current.set(id, { path, revision: 0 });
      setFiles(current => ({ ...current, [id]: group }));
    }
    void load(path).catch(error => {
      if (active) setFiles(current => ({ ...current, [id]: { ...empty, loadError: String(error) } }));
    });
    return () => { active = false; };
  }, [id, path, loading]);

  useEffect(() => {
    const closed: string[] = [];
    for (const [key, group] of Object.entries(files)) {
      const doc = file.getDocument(key);
      if (!doc) {
        scheduled.current.delete(key);
        closed.push(key);
        continue;
      }
      if (!doc.path || !isTauri() || group.loadError) continue;
      const previous = scheduled.current.get(key);
      if (!previous && !group.revision) continue;
      if (previous?.path === doc.path && previous.revision === group.revision) continue;
      const target = { path: doc.path, revision: group.revision };
      scheduled.current.set(key, target);
      scheduleWrite(target.path, async () => {
        let saveError: string | undefined;
        try {
          await invoke("save_sample_file", { path: target.path, data: serializeSamples(group) });
        } catch (error) { saveError = String(error); }
        if (scheduled.current.get(key) !== target) return;
        setFiles(current => !current[key] || current[key].saveError === saveError ? current
          : { ...current, [key]: { ...current[key], saveError } });
      });
    }
    if (closed.length) setFiles(current => {
      const next = { ...current };
      for (const key of closed) delete next[key];
      return next;
    });
  }, [files, file]);

  return createElement(SampleFilesContext, { value: { files, setFiles, scheduled } }, children);
}

export function useSampleFault(documentId: string, textVersion: number) {
  const context = useContext(SampleFilesContext);
  const fault = context?.files[documentId]?.fault;
  const setFiles = context?.setFiles;
  useEffect(() => {
    if (!fault || fault.textVersion === textVersion) return;
    setFiles?.(current => current[documentId]?.fault === fault
      ? { ...current, [documentId]: { ...current[documentId], fault: undefined } }
      : current);
  }, [documentId, textVersion, fault, setFiles]);
  return fault?.textVersion === textVersion ? fault : undefined;
}

export function useSampleFiles(file: ReturnType<typeof useFileSession>) {
  const context = useContext(SampleFilesContext);
  if (!context) throw new Error("SampleFilesProvider is missing");
  const { files, setFiles } = context;
  const { id, path } = file;
  const loading = !!path && isTauri() && !files[id];

  function changeFile(change: (previous: FileSamples) => FileSamples, persist = true) {
    setFiles(current => {
      const previous = current[id] ?? empty;
      const next = change(previous);
      if (next === previous) return current;
      return { ...current, [id]: persist ? { ...next, revision: previous.revision + 1 } : next };
    });
  }

  return { currentFile: files[id] ?? empty, loading, changeFile };
}
