import assert from "node:assert/strict";
import { test } from "node:test";
import { Text } from "@codemirror/state";
import { restoreFileLayout, workspaceTabId } from "../src/workspace/layout.ts";
import { saveBreakpoints, restoreBreakpoints } from "../src/shared/editor/drafts/breakpoints.ts";
import { loadModules } from "./loadModules.mjs";

const [{ restoreDocuments, WorkspaceSession }] = await loadModules("/src/shared/workspaceSession.ts");

test("Workspace writes are batched for one second and flush immediately on close", async t => {
  const writes = [];
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (command, args) => {
    assert.equal(command, "save_workspace");
    writes.push(structuredClone(args.workspace));
  } } };
  t.after(() => {
    delete globalThis.isTauri;
    delete globalThis.window;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const session = new WorkspaceSession();
  const doc = { id: "doc-1", draftLanguage: "python", saved: "", text: "one" };
  session.updateDocuments({ "doc-1": doc });
  t.mock.timers.tick(600);
  session.updateDocuments({ "doc-1": { ...doc, text: "two" } });
  t.mock.timers.tick(399);
  assert.equal(writes.length, 0);
  t.mock.timers.tick(1);
  await session.flush();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].documents[0].text, "two");
  session.updateEditor("doc-1", { cursor: 2 });
  await session.flush();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].documents[0].reuseBackup, true);
  assert.equal(writes[1].documents[0].text, undefined);
  t.mock.timers.tick(5000);
  await session.flush();
  assert.equal(writes.length, 2);
});

test("Recovery keeps a changed disk file and its unsaved draft in separate tabs", () => {
  const file = { name: "main.py", path: "D:/project/main.py", version: "new", content: "disk" };
  const entry = { id: "doc-1", language: "python", file, path: file.path, version: "old", text: "draft" };
  const { documents, nextId } = restoreDocuments([entry, { id: "doc-2", language: "cpp", text: "scratch" }],
    name => "Recovered " + name);
  assert.equal(documents["doc-1"].text, "disk");
  assert.equal(documents["doc-3"].text, "draft");
  assert.equal(documents["doc-3"].file, undefined);
  assert.equal(documents["doc-3"].saved, undefined);
  assert.equal(nextId, 4);
  const same = restoreDocuments([{ ...entry, version: "new" }], String);
  assert.equal(same.documents["doc-1"].text, "draft");
  assert.equal(same.documents["doc-1"].saved, "disk");
});

test("Invalid workspace fields are ignored while valid editor state survives", () => {
  const session = new WorkspaceSession({ workspace: { documents: [], ui: {
    sidebarVisible: "false", sidebarWidth: -1, expanded: { bad: true },
    editors: { "draft:doc-1": { cursor: -1, scrollTop: 20, watches: ["n", "n", 3],
      breakpoints: [null, { line: 0, text: "invalid" }, { line: 2, text: "ok" }] } },
  } } });
  assert.equal(session.ui.sidebarWidth, undefined);
  assert.equal(session.ui.expanded, undefined);
  assert.deepEqual(session.editor("doc-1"), {
    scrollTop: 20, watches: ["n"], breakpoints: [{ line: 2, text: "ok" }],
  });
});

test("A failed workspace write blocks closing and retries with the latest draft", async t => {
  const writes = [];
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (_, { workspace }) => {
    writes.push(workspace.documents[0].text);
    if (writes.length === 1) throw new Error("disk full");
  } } };
  t.after(() => {
    delete globalThis.isTauri;
    delete globalThis.window;
  });
  const session = new WorkspaceSession();
  const draft = { id: "doc-1", draftLanguage: "cpp", saved: "", text: "first" };
  session.updateDocuments({ "doc-1": draft });
  await assert.rejects(session.flush("close"), /disk full/);
  session.updateDocuments({ "doc-1": { ...draft, text: "last" } });
  await session.flush("close");
  assert.deepEqual(writes, ["first", "last"]);
});

test("Workspace editor state follows relative file paths through closing and reopening", () => {
  const folder = { path: "D:\\project" };
  const session = new WorkspaceSession({ folder, workspace: { ui: {} } });
  const doc = { file: { path: "D:\\project\\src\\main.py" } };
  session.updateDocuments({ "doc-1": doc });
  session.updateEditor("doc-1", { cursor: 42, watches: ["n"] });
  assert.equal(session.ui.editors["src/main.py"].cursor, 42);
  session.updateDocuments({});
  session.updateDocuments({ "doc-2": doc });
  assert.deepEqual(session.editor("doc-2").watches, ["n"]);
  const standalone = new WorkspaceSession();
  standalone.updateDocuments({ "doc-1": doc });
  assert.deepEqual(standalone.editor("doc-1"), {});
});

test("Restoring split panes preserves order, active tabs and focus after pruning missing files", () => {
  const tab = document => workspaceTabId({ id: "file-editor", params: { document } });
  const saved = { focused: "pane-8", root: { kind: "split", axis: "vertical", children: [
    { weight: 2, node: { kind: "pane", id: "pane-2", tabs: [tab("doc-2"), tab("doc-1")], active: tab("doc-1") } },
    { weight: 1, node: { kind: "pane", id: "pane-8", tabs: [tab("doc-4"), tab("doc-3")], active: tab("doc-3") } },
  ] } };
  const layout = restoreFileLayout(saved, ["doc-1", "doc-2", "doc-3"]);
  const [first, second] = layout.root.children;
  assert.deepEqual(first.node.tabs, [tab("doc-2"), tab("doc-1")]);
  assert.equal(first.node.active, tab("doc-1"));
  assert.deepEqual(second.node.tabs, [tab("doc-3")]);
  assert.equal(layout.focused, second.node.id);
  assert.equal(restoreFileLayout(saved, ["doc-1", "doc-2", "doc-3"], "doc-1").focused, first.node.id);
});

test("Breakpoints move with unique code and ambiguous matches stay pending", () => {
  const saved = saveBreakpoints(Text.of(["start", "run()", "end", "stop()"]), [2, 4]);
  const restored = restoreBreakpoints(Text.of(["new", "start", "run()", "end", "stop()", "stop()", "extra"]), saved);
  assert.deepEqual(restored.lines, [3]);
  assert.deepEqual(restored.pending, [saved[1]]);
});
