import assert from "node:assert/strict";
import { test } from "node:test";
import { initialLayout, workspaceReducer, workspaceTabId } from "../src/workspace/layout.ts";

test("Tab identity defaults to all parameters, with singleton views sharing one tab", () => {
  const file = { id: "file-editor", params: { document: "main.py" } };
  assert.equal(workspaceTabId(file), "file-editor?document=main.py");
  assert.equal(workspaceTabId(file, { singleton: true }), "file-editor");
});

test("Changing a view setting reuses the tab in its split and keeps the source open", () => {
  const file = { id: "file-editor", params: { document: "main.py" } };
  const source = workspaceTabId(file);
  const view = { tabParams: ({ scope, variable }) => ({ scope, variable }) };
  const target = { id: "debug-graph", params: { scope: "1:global", variable: "graph", format: "matrix" } };
  const tabId = workspaceTabId(target, view);
  let layout = workspaceReducer(initialLayout, { type: "open", tabId: source, target: file });
  layout = workspaceReducer(layout, { type: "open", tabId, target });
  const from = layout.focused;
  layout = workspaceReducer(layout, { type: "split", from, target: from, tabId, edge: "right" });
  const split = layout.focused;
  layout = workspaceReducer(layout, { type: "select", tabId: source });

  const changed = { ...target, params: { ...target.params, format: "list" } };
  layout = workspaceReducer(layout, { type: "open", tabId: workspaceTabId(changed, view), target: changed });
  assert.equal(layout.focused, split);
  assert.equal(layout.targets.size, 2);
  assert.equal(layout.targets.get(tabId).params.format, "list");
  assert.notEqual(workspaceTabId({ ...target, params: { ...target.params, scope: "2:global" } }, view), tabId);

  layout = workspaceReducer(layout, { type: "close", pane: split, tabId });
  assert.deepEqual(layout.root.tabs, [source]);
  assert.equal(layout.root.active, source);
});
