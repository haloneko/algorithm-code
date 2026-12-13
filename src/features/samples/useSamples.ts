import { useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n";
import { useFileSession } from "../../shared/fileSession";
import { ExecutionPanelContext } from "../../workspace/executionPanelContext";
import { isDebugActive, ProblemDebugContext, type DebugSample } from "../problem/localDebug";
import { runErrorCode, stopSamples } from "../problem/localRun";
import { coreInput, coreProgram, coreResult, defaultEntry, findEntries } from "./core";
import type { SampleMode } from "./SampleModes";
import { clearResults, firstSample, recordResult, type Sample, type SampleResult } from "./samples";

interface Suite {
  samples: Sample[];
  source?: string;
}

interface FileSamples {
  selected?: string;
  suites: Record<string, Suite>;
}

const initial: Suite = { samples: [firstSample] };

export function useSamples(mode: SampleMode) {
  const file = useFileSession();
  const execution = useContext(ExecutionPanelContext);
  const debug = useContext(ProblemDebugContext);
  const [files, setFiles] = useState<Record<string, FileSamples>>({});
  const [stopError, setStopError] = useState<string>();
  const pendingDebug = useRef<{ sessionId: number; finish: (result: SampleResult) => void }>(undefined);
  // Keep a deferred entry tied to its own file while switching editors.
  const draft = useMemo(() => mode === "core" ? { id: file.id, text: file.text } : undefined, [file.id, file.text, mode]);
  const deferred = useDeferredValue(draft);
  const source = deferred?.id === file.id ? deferred.text : "";
  const choices = useMemo(() => {
    if (!file.language || !source.trim() || mode !== "core") return [];
    return findEntries(source, file.language);
  }, [mode, file.language, source]);
  const currentFile = files[file.id];
  const selected = choices.find(({ value }) => value === currentFile?.selected);
  const entry = selected ?? defaultEntry(choices);
  const key = entry ? "core:" + entry.value : mode;
  const suite = currentFile?.suites[key] ?? initial;
  const samples = suite.source !== undefined && suite.source !== file.text ? clearResults(suite.samples) : suite.samples;
  const ready = mode === "acm" || (entry && source === file.text);
  const canRun = Boolean(ready && file.language && debug?.launch?.start && !debug.launch.disabled);

  function selectEntry(value: string) {
    setFiles((current) => ({ ...current, [file.id]: { suites: current[file.id]?.suites ?? {}, selected: value } }));
  }

  // Discard the inputs and captured output when their editor closes.
  useEffect(() => {
    const closed = Object.keys(files).filter((id) => !file.getDocument(id));
    if (closed.length) setFiles((current) => {
      const next = { ...current };
      for (const id of closed) delete next[id];
      return next;
    });
  }, [file, files]);

  function update(change: (samples: Sample[]) => Sample[], runSource?: string) {
    setFiles((current) => {
      const group = current[file.id];
      const previous = group?.suites[key] ?? initial;
      const rows = change(previous.samples);
      if (rows === previous.samples) return current;
      const next = { samples: rows, source: runSource ?? previous.source };
      return { ...current, [file.id]: { ...group, suites: { ...group?.suites, [key]: next } } };
    });
  }

  async function run(sample?: Sample, action: "run" | "debug" = "run") {
    const { language, text } = file;
    if (!canRun || !language) return;
    setStopError(undefined);
    const inputs: string[] = [];
    const rows: Sample[] = samples.map((row) => {
      if (sample && row.id !== sample.id) return row;
      try {
        inputs.push(entry ? coreInput(language, entry, row.args ?? []) : row.input);
        return { ...row, result: { status: inputs.length === 1 ? "running" : "queued" } };
      } catch (error) {
        return { ...row, result: { status: "invalidInput", stderr: error instanceof Error ? error.message : String(error) } };
      }
    });
    update(() => rows, text);
    if (!inputs.length) return;
    let received = 0;
    let last: SampleResult = { status: "failed" };
    try {
      const program: Omit<DebugSample, "stdin"> = entry ? coreProgram(language, text, entry) : { source: text };
      const finish = (result: SampleResult) => {
        received++;
        const output = program.marker ? coreResult(result, program.marker) : result;
        last = output;
        update((rows) => recordResult(rows, output));
      };
      if (action === "debug") {
        const sessionId = debug?.launch?.start?.({ ...program, stdin: inputs[0] });
        if (sessionId !== undefined) {
          pendingDebug.current = { sessionId, finish };
          return;
        }
      } else {
        await execution.runSamples(language, program.source, inputs, finish, program.pythonImports);
      }
    } catch (error) {
      const detail = error && typeof error === "object" && "message" in error ? String(error.message) : runErrorCode(error);
      last = { status: "failed", stderr: detail };
    }
    if (received < inputs.length) update((rows) => recordResult(rows, last, true));
  }

  const session = debug?.state;
  useEffect(() => {
    const pending = pendingDebug.current;
    if (!pending || (session?.sessionId === pending.sessionId && isDebugActive(session))) return;
    pendingDebug.current = undefined;
    if (session?.sessionId !== pending.sessionId) {
      pending.finish({ status: "stopped" });
    } else if (session.status === "failed") {
      pending.finish({ status: "failed", stderr: session.errorDetail ?? session.error });
    } else {
      pending.finish({
        status: session.reason === "exited" ? "success" : "runtime_error",
        stdout: session.stdout,
        stderr: session.stderr,
      });
    }
  }, [session]);

  async function stop() {
    try {
      await stopSamples();
    } catch (error) {
      setStopError(`${t("problemRunFailed")} (${runErrorCode(error)})`);
    }
  }

  return {
    pythonDocument: file.language === "python" && entry ? file.id : undefined,
    id: file.id + ":" + key, samples, update, canRun, run, running: execution.runningSamples, stop, stopError,
    entry, choices, selected: selected?.value ?? "", selectEntry,
  };
}
