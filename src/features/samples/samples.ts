import type { RunResult } from "../problem/localRun";
import { compareReturn } from "./core/values";

export interface Sample {
  id: number;
  input: string;
  args?: string[];
  expected: string;
  result?: SampleResult;
}

export interface SampleResult {
  status: RunResult["status"] | "queued" | "running" | "failed" | "invalidInput";
  stdout?: string;
  returnValue?: string;
  stderr?: string;
  durationMs?: number;
}

// Locate the innermost user frame in the final traceback, skipping the generated driver.
export function pythonFailureLine(stderr: string, source: string) {
  const lines = source.split("\n").length;
  let location: number | undefined;
  let traceback = false;
  for (const row of stderr.split(/\r?\n/)) {
    if (row === "Traceback (most recent call last):") {
      traceback = true;
      location = undefined;
      continue;
    }
    if (!traceback) continue;
    const match = /^  File "(?:.*[\\/])?solution\.py", line (\d+), in .+$/.exec(row);
    if (!match) continue;
    const line = Number(match[1]);
    if (line > 0 && line <= lines) location = line;
  }
  return location;
}

export const firstSample: Sample = { id: 1, input: "", expected: "" };

export function isPending({ result }: Sample) {
  return result?.status === "running" || result?.status === "queued";
}

function normalizeOutput(text: string) {
  return text.trimEnd().split(/\r\n?|\n/).map((line) => line.trimEnd()).join("\n");
}

export function sampleVerdict({ result, expected }: Sample) {
  if (!result) return "idle";
  if (result.status !== "success" || !expected.trim()) return result.status;
  if (result.returnValue !== undefined) return compareReturn(result.returnValue, expected);
  return normalizeOutput(result.stdout ?? "") === normalizeOutput(expected) ? "passed" : "wrong";
}

export function summarizeSamples(samples: Sample[]) {
  const verdicts = samples.map(sampleVerdict);
  let checked = 0;
  let passed = 0;
  let durationMs: number | undefined;
  samples.forEach(({ expected, result }, index) => {
    if (expected.trim()) checked++;
    if (verdicts[index] === "passed") passed++;
    if (result?.durationMs !== undefined) durationMs = (durationMs ?? 0) + result.durationMs;
  });
  return { verdicts, checked, passed, durationMs };
}

// Results arrive in input order. Compilation and cancellation can end the batch early.
export function recordResult(samples: Sample[], result: SampleResult, finished = false): Sample[] {
  if (finished) {
    // Partial output belongs only to the process that was stopped.
    // Only the first row received the timed compilation failure.
    const remaining: SampleResult = result.status === "stopped" ? { status: "stopped" } : { ...result, durationMs: undefined };
    return samples.map((sample) => isPending(sample) ? { ...sample, result: remaining } : sample);
  }
  const current = samples.findIndex((sample) => sample.result?.status === "running");
  if (current < 0) return samples;
  const next = samples.slice();
  next[current] = { ...next[current], result };
  const queued = samples.findIndex((sample) => sample.result?.status === "queued");
  if (queued >= 0) {
    next[queued] = { ...next[queued], result: { status: "running" } };
  }
  return next;
}
