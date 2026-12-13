import assert from "node:assert/strict";
import { test } from "node:test";
import { collectWorkspaceFrames, initialLayout, workspaceReducer, workspaceTabId } from "../src/workspace/layout.ts";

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
  assert.deepEqual(layout.root.tabs, [source, tabId]);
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

const size = { width: 1200, height: 800 };

function openFile(document) {
  const target = { id: "file-editor", params: { document } };
  return { type: "open", target, tabId: workspaceTabId(target) };
}

function preview(previewOf, variable, format = "matrix") {
  const target = { id: "debug-graph", params: { scope: "1:global", variable, format } };
  const tabId = workspaceTabId(target, { tabParams: ({ scope, variable }) => ({ scope, variable }) });
  return { type: "open", target, tabId, previewOf };
}

test("A graph preview spans the right edge of the workspace beside stacked editors", () => {
  const source = openFile("main.py");
  const helper = openFile("helper.py");
  let layout = workspaceReducer(initialLayout, source);
  layout = workspaceReducer(layout, helper);
  const from = layout.focused;
  layout = workspaceReducer(layout, { type: "split", from, target: from, tabId: helper.tabId, edge: "bottom" });
  const original = layout.root;

  const graph = preview(source.tabId, "graph");
  layout = workspaceReducer(layout, graph);
  const { panes } = collectWorkspaceFrames(layout.root, size);
  assert.deepEqual(panes.map(({ pane }) => pane.active), [source.tabId, helper.tabId, graph.tabId]);
  const [top, bottom, right] = panes;
  assert.equal(right.bounds.y, 0);
  assert.equal(right.bounds.height, size.height);
  assert.equal(right.bounds.x + right.bounds.width, size.width);
  assert.equal(top.bounds.width, right.bounds.x);
  assert.equal(bottom.bounds.width, right.bounds.x);
  assert.equal(layout.focused, right.pane.id);

  layout = workspaceReducer(layout, { type: "close", pane: right.pane.id, tabId: graph.tabId });
  assert.deepEqual(layout.root, original);
  assert.ok(!layout.targets.has(graph.tabId));
});

test("Graph previews reveal the source and reuse the resized graph pane across variables and formats", () => {
  const source = openFile("main.py");
  const other = openFile("other.py");
  const graph = preview(source.tabId, "graph");
  const second = preview(source.tabId, "tree");
  let layout = workspaceReducer(initialLayout, source);
  layout = workspaceReducer(layout, other);
  layout = workspaceReducer(layout, graph);
  const { panes, splits } = collectWorkspaceFrames(layout.root, size);
  assert.deepEqual(panes.map(({ pane }) => pane.active), [source.tabId, graph.tabId]);
  const pane = panes[1].pane.id;
  layout = workspaceReducer(layout, { type: "resize", frame: splits[0], ratio: 0.7 });
  const resized = collectWorkspaceFrames(layout.root, size).panes.map(({ bounds }) => bounds);

  for (const action of [second, graph, preview(source.tabId, "graph", "list")]) {
    layout = workspaceReducer(layout, { type: "select", tabId: other.tabId });
    layout = workspaceReducer(layout, action);
    const frames = collectWorkspaceFrames(layout.root, size).panes;
    assert.deepEqual(frames.map(({ bounds }) => bounds), resized);
    assert.equal(frames[0].pane.active, source.tabId);
    assert.deepEqual(frames[1].pane.tabs, [graph.tabId, second.tabId]);
    assert.equal(frames[1].pane.active, action.tabId);
    assert.equal(layout.focused, pane);
  }
  assert.equal(layout.targets.get(graph.tabId).params.format, "list");
  layout = workspaceReducer(layout, { type: "close", pane, tabId: graph.tabId });
  assert.equal(collectWorkspaceFrames(layout.root, size).panes[1].pane.active, second.tabId);
  layout = workspaceReducer(layout, { type: "close", pane, tabId: second.tabId });
  assert.deepEqual(layout.root.tabs, [source.tabId, other.tabId]);
  assert.equal(layout.root.active, source.tabId);
});

test("A graph merged into its source reopens beyond the other editors without duplicating the tab", () => {
  const source = openFile("main.py");
  const other = openFile("other.py");
  const graph = preview(source.tabId, "graph");
  let layout = workspaceReducer(initialLayout, source);
  const from = layout.focused;
  layout = workspaceReducer(layout, other);
  layout = workspaceReducer(layout, { type: "split", from, target: from, tabId: other.tabId, edge: "right" });
  layout = workspaceReducer(layout, graph);
  layout = workspaceReducer(layout, {
    type: "place", from: layout.focused, tabId: graph.tabId,
    destination: { pane: from, anchor: source.tabId, after: true },
  });
  layout = workspaceReducer(layout, graph);
  const { panes } = collectWorkspaceFrames(layout.root, size);
  assert.deepEqual(panes.map(({ pane }) => pane.tabs), [[source.tabId], [other.tabId], [graph.tabId]]);
});

test("A visible preview takes priority over a hidden graph tab in another editor", () => {
  const source = openFile("main.py");
  const other = openFile("helper.py");
  const first = preview(source.tabId, "first");
  const second = preview(source.tabId, "second");
  const third = preview(source.tabId, "third");
  let layout = [source, first, other].reduce(workspaceReducer, initialLayout);
  const editor = layout.focused;
  // Leave the first graph behind helper.py and put the second in its own pane.
  layout = workspaceReducer(layout, second);
  layout = workspaceReducer(layout, { type: "split", from: editor, target: editor, tabId: second.tabId, edge: "right" });
  layout = workspaceReducer(layout, { type: "select", tabId: source.tabId });
  layout = workspaceReducer(layout, third);
  const { panes } = collectWorkspaceFrames(layout.root, size);
  assert.deepEqual(panes.map(({ pane }) => pane.active), [source.tabId, other.tabId, third.tabId]);
  assert.deepEqual(panes[2].pane.tabs, [second.tabId, third.tabId]);
  assert.equal(workspaceReducer(layout, third), layout);
});
