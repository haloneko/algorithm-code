import assert from "node:assert/strict";
import { test } from "node:test";
import { clearResults, firstSample, recordResult, sampleVerdict } from "../src/features/samples/acm.ts";

function judge(stdout, expected, status = "success") {
  return sampleVerdict({ ...firstSample, expected, result: { status, stdout } });
}

test("ACM output ignores line endings and trailing whitespace but preserves line structure", () => {
  assert.equal(judge("10 20 \r\n30\t\r\n\r\n", "10 20\n30"), "passed");
  assert.equal(judge("10\n\n20", "10\n20"), "wrong");
  assert.equal(judge("10  20", "10 20"), "wrong");
  assert.equal(judge(" 10", "10"), "wrong");
  assert.equal(judge("", "0"), "wrong");
});

test("An omitted expectation skips judging and execution errors take priority", () => {
  assert.equal(judge("42", ""), "success");
  assert.equal(judge("42", "42", "runtime_error"), "runtime_error");
  assert.equal(judge("42", "42", "output_limit"), "output_limit");
  assert.equal(sampleVerdict(firstSample), "idle");
});

const batch = ["running", "queued", "queued"].map((status, index) =>
  ({ ...firstSample, id: index + 1, result: { status } }));

test("Results advance one case at a time and stopping preserves finished cases", () => {
  const next = recordResult(batch, { status: "runtime_error", stderr: "boom" });
  assert.deepEqual(next.map(sampleVerdict), ["runtime_error", "running", "queued"]);
  const stopped = { status: "stopped", stdout: "partial" };
  const done = recordResult(recordResult(next, stopped), stopped, true);
  assert.deepEqual(done.map(sampleVerdict), ["runtime_error", "stopped", "stopped"]);
  assert.equal(done[0].result.stderr, "boom");
  assert.equal(done[1].result.stdout, "partial");
  assert.equal(done[2].result.stdout, undefined);
});

test("A batch compile error applies to every selected case but not unrelated cases", () => {
  const error = { status: "compile_error", stderr: "syntax error" };
  const results = recordResult([{ ...firstSample, id: 0 }, ...batch], error, true);
  assert.deepEqual(results.map(sampleVerdict), ["idle", "compile_error", "compile_error", "compile_error"]);
});

test("Changing source hides old results without unlocking pending inputs", () => {
  const next = recordResult(batch, { status: "success", stdout: "42" });
  assert.deepEqual(clearResults(next).map(sampleVerdict), ["idle", "running", "queued"]);
  const finished = recordResult(next, { status: "stopped" }, true);
  assert.deepEqual(clearResults(finished).map(sampleVerdict), ["idle", "idle", "idle"]);
});
