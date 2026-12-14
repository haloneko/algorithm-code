import { foldedRanges, IndentContext } from "@codemirror/language";
import { EditorSelection, findColumn } from "@codemirror/state";
import { layer, RectangleMarker } from "@codemirror/view";

export const codeEditorIndentGuides = layer({
  // Keep guides continuous across opaque current-line and debugger backgrounds.
  above: true,
  update: (update) => update.docChanged || update.viewportChanged || update.geometryChanged ||
    update.startState.doc.lineAt(update.startState.selection.main.head).number !==
      update.state.doc.lineAt(update.state.selection.main.head).number ||
    foldedRanges(update.startState) !== foldedRanges(update.state),
  markers(view) {
    const { state, documentPadding } = view;
    const indent = new IndentContext(state);
    const guides: RectangleMarker[] = [];
    const left: number[] = [];
    const starts: number[] = [];
    const cursor = view.lineBlockAt(state.selection.main.head);
    const activeTop = documentPadding.top + cursor.top;
    const activeBottom = documentPadding.top + cursor.bottom;
    let highlighted = false;
    let bottom = 0;

    // Join each level across blank lines only when the following line still uses it.
    function closeTo(depth: number) {
      while (starts.length > depth) {
        const top = starts.pop()!;
        // The innermost guide closes first. Include its header directly above it.
        const active = !highlighted && top <= activeBottom && bottom > activeTop;
        if (active) highlighted = true;
        guides.push(new RectangleMarker(active ? "cm-indentGuide cm-indentGuide-active" : "cm-indentGuide",
          left[starts.length], top, 1, bottom - top));
      }
    }

    for (const block of view.viewportLineBlocks) {
      if (!block.length || !state.doc.lineAt(block.from).text.trim()) continue;
      const depth = Math.floor(indent.lineIndent(block.from) / indent.unit);
      closeTo(depth);
      while (starts.length < depth) {
        const level = starts.length;
        // Measure each column once, using the same coordinates as the editor's caret.
        if (level === left.length) {
          const { text, from } = state.doc.lineAt(block.from);
          const offset = findColumn(text, level * indent.unit, state.tabSize);
          const [caret] = RectangleMarker.forRange(view, "", EditorSelection.cursor(from + offset));
          if (!caret || (level > 0 && caret.left <= left[level - 1])) break;
          left.push(caret.left);
        }
        starts.push(documentPadding.top + block.top);
      }
      bottom = documentPadding.top + block.bottom;
    }
    closeTo(0);
    return guides;
  },
});
