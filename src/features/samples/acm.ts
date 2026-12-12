import type { RunResult } from "../problem/localRun";

export interface Sample {
  id: number;
  input: string;
  expected: string;
  result?: SampleResult;
}

export interface SampleResult {
  status: RunResult["status"] | "queued" | "running" | "failed";
  stdout?: string;
  stderr?: string;
  durationMs?: number;
}

export const firstSample: Sample = { id: 1, input: "", expected: "" };

export function isPending({ result }: Sample) {
  return result?.status === "running" || result?.status === "queued";
}

// Keep in-flight inputs locked until their results arrive, even when editing the source.
export function clearResults(samples: Sample[]): Sample[] {
  return samples.map((sample) => sample.result && !isPending(sample) ? { ...sample, result: undefined } : sample);
}

function normalizeOutput(text: string) {
  return text.trimEnd().split(/\r\n?|\n/).map((line) => line.trimEnd()).join("\n");
}

export function sampleVerdict({ result, expected }: Sample) {
  if (!result) return "idle";
  if (result.status !== "success" || !expected) return result.status;
  return normalizeOutput(result.stdout ?? "") === normalizeOutput(expected) ? "passed" : "wrong";
}

// Results arrive in input order. Compilation and cancellation can end the batch early.
export function recordResult(samples: Sample[], result: SampleResult, finished = false): Sample[] {
  if (finished) {
    // Partial output belongs only to the process that was stopped.
    const remaining: SampleResult = result.status === "stopped" ? { status: "stopped" } : result;
    return samples.map((sample) => isPending(sample) ? { ...sample, result: remaining } : sample);
  }
  const current = samples.findIndex((sample) => sample.result?.status === "running");
  if (current < 0) return samples;
  const next = samples.slice();
  next[current] = { ...next[current], result };
  if (next[current + 1]?.result?.status === "queued") {
    next[current + 1] = { ...next[current + 1], result: { status: "running" } };
  }
  return next;
}
