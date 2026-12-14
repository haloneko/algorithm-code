import { history } from "@codemirror/commands";
import { EditorSelection, StateEffect } from "@codemirror/state";
import {
  EditorView, highlightActiveLine, highlightActiveLineGutter, layer, lineNumbers, RectangleMarker,
} from "@codemirror/view";
import { useLayoutEffect, type ReactNode, type RefObject } from "react";
import { multiCursor } from "../editor/multiCursor";
import type { AppSettings, CursorStyle } from "../settings";
import { codeEditorIndentGuides } from "./codeEditorIndentGuides";
import { CodeEditorScrollbars } from "./CodeEditorScrollbars";
import { codeEditorSearch } from "./codeEditorSearch";
import { codeEditorTheme } from "./codeEditorTheme";
import "./code-editor.css";

const fullHeightSelection = layer({
  above: false,
  class: "code-editor-selection",
  update: (update) => update.docChanged || update.selectionSet || update.viewportChanged,
  markers(view) {
    const padding = view.documentPadding.top;
    // CodeMirror measures the glyph at each end. Snap each edge to the nearest
    // line boundary so the middle rectangle of a multiline selection still fits.
    function lineEdge(y: number) {
      const offset = y - padding;
      const block = view.lineBlockAtHeight(offset);
      return padding + (offset < (block.top + block.bottom) / 2 ? block.top : block.bottom);
    }
    return view.state.selection.ranges.flatMap((range) => {
      if (range.empty) return [];
      const className = "cm-selectionBackground";
      return RectangleMarker.forRange(view, className, range).map((rect) => {
        const top = lineEdge(rect.top);
        return new RectangleMarker(className, rect.left, top, rect.width, lineEdge(rect.top + rect.height) - top);
      });
    });
  },
});

const cursorShapeChanged = StateEffect.define<null>();
const cursorLayer = layer({
  above: true,
  class: "cm-cursorLayer",
  update(update, dom) {
    if (update.selectionSet || update.docChanged) {
      for (const animation of dom.getAnimations({ subtree: true })) animation.currentTime = 0;
      return true;
    }
    return update.viewportChanged || update.transactions.some(tr => tr.effects.some(e => e.is(cursorShapeChanged)));
  },
  markers(view) {
    const { selection } = view.state;
    const padding = view.documentPadding.top;
    const vertical = view.dom.closest('[data-cursor="line"], [data-cursor="line-thin"]');
    const markers: RectangleMarker[] = [];
    // Merge only the painted bars. Each selection remains independent when typing.
    const columns = new Map<number, { index: number; bottom: number; name: string }>();
    const ratio = view.dom.ownerDocument.defaultView?.devicePixelRatio ?? 1;
    for (const range of selection.ranges) {
      const cursor = EditorSelection.cursor(range.head, range.assoc);
      const primary = range === selection.main;
      const name = primary ? "cm-cursor cm-cursor-primary" : "cm-cursor cm-cursor-secondary";
      const [caret] = RectangleMarker.forRange(view, name, cursor);
      if (!caret) continue;
      const line = view.lineBlockAt(cursor.head);
      const top = padding + line.top;
      if (vertical) {
        const inset = Math.max(1, Math.round(line.height * 0.09));
        const column = Math.round(caret.left * ratio);
        const previous = columns.get(column);
        if (previous && Math.abs(previous.bottom - top) < 0.5 / ratio) {
          const bar = markers[previous.index];
          previous.bottom = top + line.height;
          if (primary) previous.name = name;
          markers[previous.index] = new RectangleMarker(previous.name, bar.left, bar.top, 0, previous.bottom - inset - bar.top);
        } else {
          columns.set(column, { index: markers.length, bottom: top + line.height, name });
          markers.push(new RectangleMarker(name, caret.left, top + inset, 0, line.height - 2 * inset));
        }
        continue;
      }
      const glyph = cursor.head < line.to ? view.coordsForChar(cursor.head) : null;
      const width = glyph && Math.abs(glyph.right - glyph.left);
      markers.push(new RectangleMarker(name, caret.left, top, width || view.defaultCharacterWidth, line.height));
    }
    return markers;
  },
});

export const codeEditorSurfaceExtensions = [
  EditorView.cspNonce.of(document.head.querySelector<HTMLMetaElement>('meta[name="csp-style-nonce"]')?.nonce ?? ""),
  lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), cursorLayer, fullHeightSelection, codeEditorIndentGuides,
  EditorView.editorAttributes.compute(["selection"], state => ({
    "data-has-selection": String(state.selection.ranges.some(range => !range.empty)),
  })),
  multiCursor, history(), codeEditorTheme, codeEditorSearch,
];

export function codeEditorContent(label: string) {
  return EditorView.contentAttributes.of({
    "aria-label": label, spellcheck: "false", autocapitalize: "off", autocomplete: "off",
  });
}

export function CodeEditorSurface({ mount, editor, children, cursorStyle = "line", cursorBlinking = "blink", lineHighlight = "all" }: {
  cursorStyle?: CursorStyle;
  cursorBlinking?: AppSettings["editorCursorBlinking"];
  lineHighlight?: AppSettings["editorLineHighlight"];
  mount: RefObject<HTMLDivElement | null>;
  editor?: EditorView;
  children?: ReactNode;
}) {
  useLayoutEffect(() => {
    editor?.dispatch({ effects: cursorShapeChanged.of(null) });
  }, [editor, cursorStyle]);
  return (
    <div className="code-editor__surface scrollbar-host" data-cursor={cursorStyle}
      data-cursor-blinking={cursorBlinking} data-line-highlight={lineHighlight}>
      <div ref={mount} className="code-editor__mount" data-selectable />
      {editor && <CodeEditorScrollbars editor={editor} />}
      {children}
    </div>
  );
}
