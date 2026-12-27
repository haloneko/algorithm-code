import assert from "node:assert/strict";
import { test } from "node:test";
import { createFileTreeQueue, fileClipboardCommands } from "../src/shared/fileTreeClipboard.ts";
import { loadModules } from "./loadModules.mjs";

test("Paste is shown only on directories, with no cut or copy on the project root", () => {
  const menu = { isDirectory: true, busy: false, canPaste: true };
  const commands = (root, overrides) => fileClipboardCommands(root, assert.fail, { ...menu, ...overrides });
  assert.deepEqual(Object.keys(commands(true)), ["editor.paste"]);
  assert.deepEqual(Object.keys(commands(false, { isDirectory: false })), ["editor.cut", "editor.copy"]);
  assert.equal(typeof commands(false)["editor.paste"], "function");
  assert.equal(commands(true, { canPaste: false })["editor.paste"], undefined);
  assert.equal(commands(false, { busy: true })["editor.paste"], undefined);
});

test("The first Ctrl+V and subsequent presses wait for copy or cut across different rows", async () => {
  for (const action of ["copy", "cut"]) {
    const busy = [];
    const queue = createFileTreeQueue(value => busy.push(value));
    const clipboard = Promise.withResolvers();
    const calls = [];
    const source = fileClipboardCommands(false, command => queue.run(async () => {
      calls.push(command);
      await clipboard.promise;
    }));
    const target = fileClipboardCommands(true, command => queue.run(async () => {
      calls.push(command);
      return calls.length;
    }));
    const write = source["editor." + action]();
    const first = target["editor.paste"]();
    const second = action === "copy" && target["editor.paste"]();
    await Promise.resolve();
    assert.deepEqual(calls, [action]);
    assert.deepEqual(busy, [true]);
    clipboard.resolve();
    await write;
    assert.equal(await first, 2);
    if (second) assert.equal(await second, 3);
    assert.deepEqual(calls, action === "copy" ? ["copy", "paste", "paste"] : ["cut", "paste"]);
    assert.deepEqual(busy, [true, false]);
    assert.equal(queue.pending, false);
  }
});

test("A failed copy cancels pending paste without blocking the next shortcut", async () => {
  const queue = createFileTreeQueue(() => {});
  const commands = fileClipboardCommands(false, action => queue.run(async () => {
    if (action === "copy") throw new Error("clipboard unavailable");
    return action;
  }));
  const copy = commands["editor.copy"]();
  const paste = commands["editor.paste"]();
  await Promise.all([assert.rejects(copy, /clipboard unavailable/), assert.rejects(paste, /clipboard unavailable/)]);
  assert.equal(await commands["editor.paste"](), "paste");
});

test("File shortcuts follow focus into a context menu and leave rename inputs alone", async t => {
  const [{ installKeybindings, registerShortcutScope }] = await loadModules("/src/shared/keybindings.ts");
  const previous = globalThis.Element;
  globalThis.Element = class { matches() { return false; } };
  t.after(() => {
    if (previous === undefined) delete globalThis.Element;
    else globalThis.Element = previous;
  });
  const document = new EventTarget();
  t.after(installKeybindings(document));
  const menu = new Element(), item = new Element(), input = new Element(), root = new Element();
  menu.matches = input.matches = () => true;
  const calls = [];
  const register = (element, isRoot) => registerShortcutScope(element, "editor",
    fileClipboardCommands(isRoot, action => calls.push(action)));
  t.after(register(root, true));
  const close = register(menu, false);
  function press(key, ...path) {
    const event = Object.assign(new Event("keydown", { cancelable: true }), {
      key, ctrlKey: true, getModifierState: () => false, composedPath: () => [...path, document],
    });
    document.dispatchEvent(event);
    return event.defaultPrevented;
  }
  assert.equal(press("c", item, menu), true);
  close();
  assert.equal(press("v", item, menu), false);
  assert.equal(press("v", root), true);
  assert.equal(press("c", root), false);
  assert.equal(press("v", input, root), false);
  assert.equal(press("c", input, root), false);
  assert.deepEqual(calls, ["copy", "paste"]);
});

test("The file tree handles every discrete V press without releasing Ctrl", async t => {
  const [{ installKeybindings, registerShortcutScope }] = await loadModules("/src/shared/keybindings.ts");
  const previous = globalThis.Element;
  globalThis.Element = class { matches() { return false; } };
  t.after(() => {
    if (previous === undefined) delete globalThis.Element;
    else globalThis.Element = previous;
  });
  const document = Object.assign(new EventTarget(), { defaultView: new EventTarget() });
  t.after(installKeybindings(document));
  const row = new Element();
  const calls = [];
  t.after(registerShortcutScope(row, "editor", fileClipboardCommands(false, action => calls.push(action))));
  function key(type, letter, repeat = false, ctrlKey = true) {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      key: letter, code: "Key" + letter.toUpperCase(), ctrlKey, repeat,
      getModifierState: () => false, composedPath: () => [row, document],
    });
    document.dispatchEvent(event);
    if (type === "keydown") assert.equal(event.defaultPrevented, true);
  }

  key("keydown", "c");
  key("keyup", "c");
  for (let i = 0; i < 6; i++) {
    key("keydown", "v");
    key("keyup", "v");
    assert.equal(calls.length, i + 2);
  }
  key("keydown", "v");
  for (let i = 0; i < 8; i++) key("keydown", "v", true);
  key("keyup", "v", false, false);
  assert.deepEqual(calls, ["copy", ...Array(7).fill("paste")]);
});
