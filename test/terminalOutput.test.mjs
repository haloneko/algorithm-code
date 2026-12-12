import assert from "node:assert/strict";
import { test } from "node:test";
import { terminalOutput } from "../src/workspace/terminalOutput.ts";

function write(output, stream, text) {
  return terminalOutput(output, { type: "write", stream, text });
}

function contents(output) {
  return output.chunks.map(({ stream, text }) => [stream, text]);
}

test("A single write can exceed the line limit, including blank lines and Windows line endings", () => {
  const output = write({ chunks: [], limit: 3 }, "stdout", "old\r\nfirst\r\n\r\nlast\r\n");
  assert.deepEqual(contents(output), [["stdout", "first\r\n\r\nlast\r\n"]]);
  const next = write(output, "stdout", "partial");
  assert.deepEqual(contents(next), [["stdout", "\r\nlast\r\npartial"]]);
});

test("Partial writes, prompts and input share a line without losing their stream colors", () => {
  let output = write({ chunks: [], limit: 1 }, "stdout", "discard\nNa");
  output = write(output, "stdout", "me");
  output = write(output, "stderr", "? ");
  output = write(output, "input", "张三\n");
  assert.deepEqual(contents(output), [["stdout", "Name"], ["stderr", "? "], ["input", "张三\n"]]);
  assert.deepEqual(contents(write(output, "status", "done")), [["status", "done"]]);
});

test("Resizing trims existing output immediately, counts block messages and never restores discarded lines", () => {
  let output = write({ chunks: [], limit: 20 }, "command", "› help");
  output = write(output, "help", "one\ntwo\nthree");
  output = write(output, "stdout", "no newline");
  output = write(output, "error", "failed");
  output = terminalOutput(output, { type: "resize", limit: 3 });
  assert.deepEqual(contents(output), [["help", "three"], ["stdout", "no newline"], ["error", "failed"]]);
  output = terminalOutput(output, { type: "resize", limit: 10 });
  assert.equal(output.chunks.length, 3);
  assert.deepEqual(terminalOutput(output, { type: "clear" }), { chunks: [], limit: 10 });
});

test("A long stream without newlines is bounded without splitting a Unicode character", () => {
  const tail = "x".repeat(4 * 1024 * 1024 - 1);
  const output = write({ chunks: [], limit: 1 }, "stdout", "😀" + tail);
  assert.equal(output.chunks[0].text.length, tail.length);
  assert.equal(output.chunks[0].text[0], "x");
});

test("Increasing the limit allows more than 1,000 separate messages", () => {
  let output = { chunks: [], limit: 1_200 };
  for (let i = 0; i < 1_205; i++) output = write(output, "status", String(i));
  assert.equal(output.chunks.length, 1_200);
  assert.equal(output.chunks[0].text, "5");
  assert.equal(output.chunks.at(-1).text, "1204");
});
