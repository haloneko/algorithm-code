import { useContext, useEffect, useRef, useState } from "react";
import { t } from "../../i18n";
import { useFileSession } from "../../shared/fileSession";
import { ExecutionPanelContext } from "../../workspace/executionPanelContext";
import { isDebugActive, ProblemDebugContext } from "../problem/localDebug";
import { runErrorCode, stopSamples } from "../problem/localRun";
import { clearResults, firstSample, recordResult, type Sample, type SampleResult } from "./acm";

interface Suite {
  samples: Sample[];
  source?: string;
}

const initial: Suite = { samples: [firstSample] };

export function useAcmSamples() {
  const file = useFileSession();
  const execution = useContext(ExecutionPanelContext);
  const debug = useContext(ProblemDebugContext);
  const [suites, setSuites] = useState<Record<string, Suite>>({});
  const [stopError, setStopError] = useState<string>();
  const pendingDebug = useRef<{ sessionId: number; finish: (result: SampleResult) => void }>(undefined);
  const suite = suites[file.id] ?? initial;
  const samples = suite.source !== undefined && suite.source !== file.text ? clearResults(suite.samples) : suite.samples;
  const canRun = Boolean(file.language && debug?.launch?.start && !debug.launch.disabled);

  // Discard the inputs and captured output when their editor closes.
  useEffect(() => {
    const closed = Object.keys(suites).filter((id) => !file.getDocument(id));
    if (closed.length) setSuites((current) => {
      const next = { ...current };
      for (const id of closed) delete next[id];
      return next;
    });
  }, [file, suites]);

  function update(change: (samples: Sample[]) => Sample[]) {
    setSuites((current) => {
      const previous = current[file.id] ?? initial;
      const rows = change(previous.samples);
      if (rows === previous.samples) return current;
      return { ...current, [file.id]: { ...previous, samples: rows } };
    });
  }

  function begin(id?: number) {
    setStopError(undefined);
    const rows: Sample[] = samples.map((row, index) => {
      if (id !== undefined && row.id !== id) return row;
      return { ...row, result: { status: id !== undefined || index === 0 ? "running" : "queued" } };
    });
    setSuites((current) => ({ ...current, [file.id]: { source: file.text, samples: rows } }));
  }

  async function run(sample?: Sample) {
    if (!canRun || !file.language) return;
    const inputs = sample ? [sample.input] : samples.map((row) => row.input);
    begin(sample?.id);
    let received = 0;
    let last: SampleResult = { status: "failed" };
    try {
      await execution.runSamples(file.language, file.text, inputs, (result) => {
        received++;
        last = result;
        update((rows) => recordResult(rows, result));
      });
    } catch (error) {
      const detail = error && typeof error === "object" && "message" in error ? String(error.message) : runErrorCode(error);
      last = { status: "failed", stderr: detail };
    }
    if (received < inputs.length) update((rows) => recordResult(rows, last, true));
  }

  function debugSample(sample: Sample) {
    if (!canRun) return;
    const sessionId = debug?.launch?.start?.(sample.input);
    if (sessionId === undefined) return;
    begin(sample.id);
    pendingDebug.current = { sessionId, finish: (result) => update((rows) => recordResult(rows, result)) };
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

  return { fileId: file.id, samples, update, canRun, run, debugSample, running: execution.runningSamples, stop, stopError };
}
