import assert from "node:assert/strict";
import { test } from "node:test";
import { commands, terminalCommand, terminalCompletion } from "../src/workspace/terminalCommands.ts";

const idle = { canRun: true, paused: false, canStep: false };
const paused = { canRun: false, paused: true, canStep: true };

test("Tab expands a unique command, preserving indentation and ignoring case", () => {
  assert.deepEqual(terminalCompletion("  RU", idle), { value: "  run", matches: [] });
  assert.deepEqual(terminalCompletion("d", idle), { value: "debug", matches: [] });
  assert.deepEqual(terminalCompletion("n", paused), { value: "next", matches: [] });
  assert.deepEqual(terminalCompletion("help", idle, "help"), { value: "help", matches: [] });
});

test("Only a second Tab on the same ambiguous prefix lists candidates", () => {
  const first = terminalCompletion("s", paused);
  assert.deepEqual(first, { value: "st", matches: [] });
  assert.deepEqual(terminalCompletion(first.value, paused, first.value), { value: "st", matches: ["step", "stop"] });
  assert.deepEqual(terminalCompletion("st", paused), first);
  assert.deepEqual(terminalCompletion("c", paused, first.value), { value: "c", matches: [] });
  assert.deepEqual(terminalCompletion("c", paused, "c"), { value: "c", matches: ["continue", "clear"] });
  assert.deepEqual(terminalCompletion("c", idle), { value: "clear", matches: [] });
});

test("An empty prompt lists commands for the current session after two Tabs", () => {
  assert.deepEqual(terminalCompletion("", idle), { value: "", matches: [] });
  assert.deepEqual(terminalCompletion("", idle, "").matches, ["run", "debug", "clear", "help"]);
  assert.deepEqual(terminalCompletion("", paused, "").matches, ["continue", "next", "step", "out", "stop", "clear", "help"]);
  assert.deepEqual(terminalCompletion("", { ...paused, canStep: false }, "").matches, ["continue", "stop", "clear", "help"]);
  assert.deepEqual(terminalCompletion("", { ...idle, canRun: false }, "").matches, ["clear", "help"]);
});

test("Completion never rewrites unknown commands or input with arguments", () => {
  for (const value of ["dir", "r file.py", "run;", "r ", "__proto__", "step"]) {
    assert.deepEqual(terminalCompletion(value, idle), { value, matches: [] });
  }
});

test("The terminal accepts complete built-in command names with optional surrounding whitespace", () => {
  for (const name of Object.keys(commands)) {
    assert.equal(terminalCommand("  " + name.toUpperCase() + "\t"), name);
  }
  for (const line of ["", "dir", "run file.py", "debug && run", "run;help", "help\nrun", "__proto__", "constructor"]) {
    assert.equal(terminalCommand(line), undefined);
  }
});

test("Terminal stepping commands use the debugger's existing actions", () => {
  assert.equal(commands[terminalCommand("continue")].action, "continue");
  assert.equal(commands[terminalCommand("next")].action, "stepOver");
  assert.equal(commands[terminalCommand("step")].action, "stepInto");
  assert.equal(commands[terminalCommand("out")].action, "stepOut");
});
