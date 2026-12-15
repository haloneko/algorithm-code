import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModules } from "./loadModules.mjs";

const [{ serializeSamples, restoreSamples }, { scheduleWrite, flushWrite, flushPendingWrites }] =
  await loadModules("/src/features/samples/sampleFiles.ts", "/src/shared/pendingWrites.ts");

test("Save mode, selected function and inputs without source code, output or execution state", () => {
  const group = {
    mode: "acm", selected: "Solution.solve", revision: 4,
    suites: {
      acm: [
        { id: 4, input: "2\n", expected: "4", result: { status: "success", stdout: "4", durationMs: 8 } },
        { id: 7, input: "3", expected: "", result: { status: "running" } },
      ],
      "core:Solution.solve": [{ id: 3, input: "", args: [, "5"], expected: "5" }],
    },
  };
  const data = JSON.parse(JSON.stringify(serializeSamples(group)));
  assert.deepEqual(data, {
    version: 1, mode: "acm", entry: "Solution.solve",
    suites: {
      acm: [{ input: "2\n", expected: "4" }, { input: "3", expected: "" }],
      "core:Solution.solve": [{ input: "", args: ["", "5"], expected: "5" }],
    },
  });
  const restored = restoreSamples(data);
  assert.deepEqual(restored.suites.acm.map(row => row.id), [1, 2]);
  assert.deepEqual(serializeSamples(restored), data);
});

test("Cleared suites stay empty and keep the saved mode when reopened", () => {
  const data = { version: 1, mode: "core", entry: "solve", suites: { acm: [], "core:solve": [] } };
  const restored = restoreSamples(data);
  assert.equal(restored.mode, "core");
  assert.deepEqual(restored.suites, data.suites);
  assert.deepEqual(serializeSamples(restored), data);
});

test("Flushing writes keeps the latest edit even when an earlier save is in flight", async () => {
  const writes = [];
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  scheduleWrite("a", async () => writes.push("discarded"));
  scheduleWrite("a", async () => { await slow; writes.push("first"); });
  const pending = flushWrite("a");
  scheduleWrite("a", async () => writes.push("last"));
  scheduleWrite("b", async () => writes.push("other file"));
  const closing = flushPendingWrites();
  release();
  await Promise.all([pending, closing]);
  assert.deepEqual(writes, ["other file", "first", "last"]);
});
