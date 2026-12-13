import assert from "node:assert/strict";
import { test } from "node:test";
import { readVariablePages } from "../src/features/problem/variablePages.ts";

const row = (name) => ({ name, type: "int", value: "0" });
const more = (nextReference) => ({ name: "…", type: "", value: "", nextReference });

test("The sidebar appends just the requested page without changing the snapshot shared with the graph", async () => {
  const first = Object.freeze([row("[0]"), more(10)]);
  const calls = [];
  const pages = new Map([[10, [row("[1]"), more(20)]], [20, [row("[2]")]]]);
  const load = async (ref) => { calls.push(ref); return pages.get(ref); };
  const { signal } = new AbortController();
  assert.equal(await readVariablePages(first, load, signal, { pages: 1 }), first);
  assert.deepEqual(calls, []);
  const two = await readVariablePages(first, load, signal, { pages: 2 });
  assert.deepEqual(two, [row("[0]"), row("[1]"), more(20)]);
  assert.deepEqual(calls, [10]);
  const all = await readVariablePages(two, load, signal, { pages: 2 });
  assert.deepEqual(calls, [10, 20]);
  assert.deepEqual(all, [row("[0]"), row("[1]"), row("[2]")]);
  assert.deepEqual(await readVariablePages(first, load, signal), all);
});

test("Refreshing an expanded branch follows the new stop's handles and tolerates shorter data", async () => {
  const { signal } = new AbortController();
  const updated = [row("a"), more(88)];
  const rows = await readVariablePages(updated, async (ref) => {
    assert.equal(ref, 88);
    return [row("a"), row("…")];
  }, signal, { pages: 3 });
  assert.deepEqual(rows, [row("a"), row("a"), row("…")]);
  await assert.rejects(readVariablePages(updated, async () => [], signal), /Missing variable page/);
});

test("Preallocated state arrays only load through the largest vertex ID", async () => {
  const first = Array.from({ length: 128 }, (_, id) => row(`[${id}]`));
  first.push(more(501));
  const { signal } = new AbortController();
  const load = async (ref) => {
    assert.equal(ref, 501);
    return [row("[128]"), row("[129]"), more(502)];
  };
  assert.equal((await readVariablePages(first, assert.fail, signal, { neededRows: 128 }))[127].name, "[127]");
  assert.equal((await readVariablePages(first, load, signal, { neededRows: 129 }))[128].name, "[128]");
});
