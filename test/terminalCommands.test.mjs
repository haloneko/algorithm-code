import assert from "node:assert/strict";
import { test } from "node:test";
import { commands, terminalCommand } from "../src/workspace/terminalCommands.ts";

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
