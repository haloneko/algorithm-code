import { IndentContext } from "@codemirror/language";
import { EditorSelection, findColumn } from "@codemirror/state";
import { layer, RectangleMarker } from "@codemirror/view";

export const codeEditorIndentGuides = layer({
  above: false,
  update: (update) => update.docChanged || update.viewportChanged,
  markers(view) {
    const { state, documentPadding } = view;
    const indent = new IndentContext(state);
    const guides: RectangleMarker[] = [];
    const left: number[] = [];
    const starts: number[] = [];
    let bottom = 0;

    // Join each level across blank lines only when the following line still uses it.
    function closeTo(depth: number) {
      while (starts.length > depth) {
        const top = starts.pop()!;
        guides.push(new RectangleMarker("cm-indentGuide", left[starts.length], top, 1, bottom - top));
      }
    }

    for (const block of view.viewportLineBlocks) {
      if (!block.length) continue;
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
