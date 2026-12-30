import { useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n";
import { useFileSession } from "../../shared/fileSession";
import { ExecutionPanelContext } from "../../workspace/executionPanelContext";
import { isDebugActive, isExceptionStop, ProblemDebugContext, type DebugSample } from "../problem/localDebug";
import { runErrorCode, stopSamples } from "../problem/localRun";
import { coreInput, coreProgram, coreResult, defaultEntry, findEntries } from "./core";
import type { SampleMode } from "./SampleModes";
import { firstSample, pythonFailureLine, recordResult, type Sample, type SampleResult } from "./samples";
import { useSampleFiles } from "./sampleFiles";
import { rememberDebugSource } from "./debugSamplePreference";

const initial = [firstSample];

export function useSamples() {
  const file = useFileSession();
  const { currentFile, loading, changeFile } = useSampleFiles(file);
  const { mode, loadError, saveError } = currentFile;
  const execution = useContext(ExecutionPanelContext);
  const debug = useContext(ProblemDebugContext);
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
  const selected = choices.find(({ value }) => value === currentFile.selected);
  const entry = selected ?? defaultEntry(choices);
  const selectedEntry = useRef(currentFile.selected);
  selectedEntry.current = currentFile.selected;
  const key = entry ? "core:" + entry.value : mode;
  // Results belong to the last run of each sample, independent of edits to the program.
  const samples = currentFile.suites[key] ?? initial;
  const ready = mode === "acm" || (entry && source === file.text);
  const canRun = Boolean(!loading && samples.length > 0 && ready && file.language && debug?.launch?.start && !debug.launch.disabled);

  function setMode(mode: SampleMode) {
    changeFile(group => group.mode === mode ? group : { ...group, mode });
  }

  function selectEntry(value: string) {
    changeFile(group => ({ ...group, selected: value }));
  }

  function update(change: (samples: Sample[]) => Sample[], persist = true) {
    changeFile(group => {
      const previous = group.suites[key] ?? initial;
      const rows = change(previous);
      if (rows === previous) return group;
      return { ...group, fault: persist ? undefined : group.fault, suites: { ...group.suites, [key]: rows } };
    }, persist);
  }

  async function run(sample?: Sample, action: "run" | "debug" = "run") {
    const { language, text, textVersion } = file;
    if (!canRun || !language) return;
    setStopError(undefined);
    changeFile(group => ({ ...group, fault: undefined }), false);
    const inputs: string[] = [];
    let firstDebugArgs: string[] | undefined;
    const rows: Sample[] = samples.map((row) => {
      if (sample && row.id !== sample.id) return row;
      try {
        const args = row.args ?? [];
        inputs.push(entry ? coreInput(language, entry, args) : row.input);
        if (inputs.length === 1 && entry) firstDebugArgs = args;
        return { ...row, result: { status: inputs.length === 1 ? "running" : "queued" } };
      } catch (error) {
        return { ...row, result: { status: "invalidInput", stderr: error instanceof Error ? error.message : String(error) } };
      }
    });
    update(() => rows, false);
    if (!inputs.length) return;
    let received = 0;
    let revealed = false;
    let last: SampleResult = { status: "failed" };
    try {
      const program: Omit<DebugSample, "stdin"> = entry ? coreProgram(language, text, entry) : { source: text };
      const finish = (result: SampleResult, faultLine?: number) => {
        received++;
        const output = program.marker ? coreResult(result, program.marker) : result;
        if (!revealed && action === "run" && output.status === "runtime_error") {
          const line = language === "python" ? pythonFailureLine(output.stderr ?? "", text) : faultLine;
          if (line !== undefined && line > 0 && line <= text.split("\n").length) {
            changeFile(group => ({ ...group, fault: { textVersion, line } }), false);
            revealed = true;
          }
        }
        last = output;
        update((rows) => recordResult(rows, output), false);
      };
      if (action === "debug") {
        const refreshSample = entry ? (nextSource: string) => {
          const nextEntries = findEntries(nextSource, language);
          const nextEntry = nextEntries.find(({ value }) => value === selectedEntry.current) ?? defaultEntry(nextEntries);
          if (!nextEntry) return undefined;
          return { ...coreProgram(language, nextSource, nextEntry, program.marker),
            stdin: coreInput(language, nextEntry, firstDebugArgs ?? []) };
        } : (nextSource: string) => ({ source: nextSource, stdin: inputs[0] });
        const sessionId = debug?.launch?.start?.({ ...program, stdin: inputs[0] }, refreshSample);
        if (sessionId !== undefined) {
          if (sample) rememberDebugSource(file.id + ":" + key, { kind: "sample", sampleId: sample.id });
          pendingDebug.current = { sessionId, finish };
          return;
        }
      } else {
        await execution.runSamples(language, program.source, inputs, (result) => finish(result, result.faultLine),
          program.pythonImports, file.path);
      }
    } catch (error) {
      const detail = error && typeof error === "object" && "message" in error ? String(error.message) : runErrorCode(error);
      last = { status: "failed", stderr: detail };
    }
    if (received < inputs.length) update((rows) => recordResult(rows, last, true), false);
  }

  const session = debug?.state;
  useEffect(() => {
    const pending = pendingDebug.current;
    if (pending && session?.launchId === pending.sessionId && isExceptionStop(session)) {
      pendingDebug.current = undefined;
      pending.finish({
        status: "runtime_error", stdout: session.stdout, stderr: session.stderr || session.exception,
      });
      return;
    }
    if (!pending || (session?.launchId === pending.sessionId && isDebugActive(session))) return;
    pendingDebug.current = undefined;
    if (session?.launchId !== pending.sessionId) {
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
    mode, setMode, loading, loadError, saveError,
    coreDocument: !loading && mode === "core" ? file.id : undefined,
    id: file.id + ":" + key, samples, update, canRun, run, running: execution.runningSamples, stop, stopError,
    entry, choices, selected: selected?.value ?? "", selectEntry,
  };
}
