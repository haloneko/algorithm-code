import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModules } from "./loadModules.mjs";

const [{ firstSample, isPending, pythonFailureLine, recordResult, sampleVerdict, summarizeSamples }, { coreInput, coreResult, defaultEntry, findEntries }] =
  await loadModules("/src/features/samples/samples.ts", "/src/features/samples/core/index.ts");

test("Sample failures locate the innermost user line of the final Python traceback", () => {
  const stderr = [
    "Traceback (most recent call last):",
    '  File "solution.py", line 1, in caught',
    "ValueError",
    "Traceback (most recent call last):",
    '  File "C:\\draft\\core.py", line 29, in <module>',
    '  File "C:\\draft\\solution.py", line 11, in <module>',
    '  File "C:\\draft\\solution.py", line 4, in solve',
    '  File "C:\\draft\\solution.py", line 2, in divide',
    '  File "/lib/helper.py", line 1, in library',
    "ZeroDivisionError: division by zero",
  ].join("\r\n");
  assert.equal(pythonFailureLine(stderr, "a\nb\nc\nd"), 2);
  assert.equal(pythonFailureLine('  File "solution.py", line 2, in fake', "a\nb"), undefined);
});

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
  assert.equal(judge("42", "  \n"), "success");
  assert.equal(judge("", "", "runtime_error"), "runtime_error");
  assert.equal(judge("42", "42", "runtime_error"), "runtime_error");
  assert.equal(judge("42", "42", "output_limit"), "output_limit");
  assert.equal(sampleVerdict(firstSample), "idle");
});

const batch = ["running", "queued", "queued"].map((status, index) =>
  ({ ...firstSample, id: index + 1, result: { status } }));

test("Summary separates judged cases from unchecked runs and preserves zero duration", () => {
  const rows = batch.map((row, i) => ({ ...row, expected: i === 2 ? "" : "42" }));
  const first = recordResult(rows, { status: "success", stdout: "42", durationMs: 0 });
  assert.equal(summarizeSamples(first).durationMs, 0);
  const second = recordResult(first, { status: "success", returnValue: "41", durationMs: 8 });
  const done = recordResult(second, { status: "success", stdout: "42", durationMs: 3 });
  assert.deepEqual(summarizeSamples(done), {
    verdicts: ["passed", "wrong", "success"], checked: 2, passed: 1, durationMs: 11,
  });
  assert.equal(summarizeSamples([firstSample]).durationMs, undefined);
});

test("A shared compile failure contributes its duration once", () => {
  const error = { status: "compile_error", durationMs: 120 };
  const done = recordResult(recordResult(batch, error), error, true);
  assert.equal(summarizeSamples(done).durationMs, 120);
});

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

test("Running another case leaves previous output, verdict and duration intact", () => {
  const rows = batch.map(row => ({ ...row, expected: "2" }));
  const next = recordResult(rows, { status: "success", stdout: "1", durationMs: 42 });
  assert.deepEqual(next.map(isPending), [false, true, true]);
  const done = recordResult(next, { status: "success", stdout: "2", durationMs: 5 });
  assert.equal(done[0].result.stdout, "1");
  assert.deepEqual(summarizeSamples(done), {
    verdicts: ["wrong", "passed", "running"], checked: 3, passed: 1, durationMs: 47,
  });
});

test("Core mode prefers an uncalled Solution method over helpers and free functions", () => {
  const entries = findEntries("def top(): return 1\nclass Solution:\n def helper(self): return top()\n def solve(self): return self.helper()", "python");
  assert.equal(defaultEntry(entries).name, "solve");
  assert.equal(defaultEntry(findEntries("int top(){return 1;} struct Solution { int solve(){return 2;} };", "cpp")).name, "solve");
  assert.equal(defaultEntry([]), undefined);
});

test("Core input accepts nested arrays, preserves quoted text and large integers, and rejects expressions", () => {
  const [entry] = findEntries("def f(a, b=1): return a", "python");
  assert.equal(coreInput("python", entry, ['[True,None,"False",9007199254740993]']),
    '[[true,null,"False",9007199254740993],{}]');
  assert.throws(() => coreInput("python", entry, ["print(1)"]), /a/);
  assert.throws(() => coreInput("python", entry, [""]), /a/);
  assert.throws(() => coreInput("python", entry, ["{}"]));
  const [cpp] = findEntries("long long twice(long long value){ return value * 2; }", "cpp");
  assert.equal(coreInput("cpp", cpp, ["9007199254740993"]).trim(), "9007199254740993");
});

test("Core results compare the returned value independently of debug output and whitespace", () => {
  const result = coreResult({ status: "success", stdout: 'debug\r\n\r\nMARK[[1,"text"],true,9007199254740993]\r\n' }, "MARK");
  assert.equal(result.stdout, "debug\r\n");
  const verdict = (expected) => sampleVerdict({ ...firstSample, expected, result });
  assert.equal(verdict('[[1.0, "text"], True, 9007199254740993]'), "passed");
  assert.equal(verdict('[[1, "text"], true, 9007199254740992]'), "wrong");
  assert.equal(verdict('[[1, "text"], 1, 9007199254740993]'), "wrong");
  assert.equal(verdict("oops"), "invalidExpected");
  assert.equal(verdict(""), "success");
  assert.equal(verdict("  "), "success");
  assert.equal(coreResult({status: "success", stdout: "no return"}, "MARK").status, "failed");
});

test("An invalid argument in the middle of a batch does not consume the next result", () => {
  const invalid = { ...batch[1], result: { status: "invalidInput" } };
  const next = recordResult([batch[0], invalid, batch[2]], { status: "success" });
  assert.deepEqual(next.map(sampleVerdict), ["success", "invalidInput", "running"]);
});
