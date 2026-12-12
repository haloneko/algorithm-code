import { defaultKeymap, history, toggleTabFocusMode } from "@codemirror/commands";
import {
  drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, layer, lineNumbers, RectangleMarker,
} from "@codemirror/view";
import type { ReactNode, RefObject } from "react";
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

export const codeEditorSurfaceExtensions = [
  EditorView.cspNonce.of(document.head.querySelector<HTMLMetaElement>('meta[name="csp-style-nonce"]')?.nonce ?? ""),
  lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), drawSelection(), fullHeightSelection, codeEditorIndentGuides,
  history(), codeEditorTheme, codeEditorSearch,
];

export const codeEditorDefaultKeymap = [
  ...defaultKeymap.filter(({ run }) => run !== toggleTabFocusMode),
  // An unhandled Escape would temporarily put CodeMirror into Tab-to-focus mode.
  { key: "Escape", preventDefault: true },
];

export function codeEditorContent(label: string) {
  return EditorView.contentAttributes.of({
    "aria-label": label, spellcheck: "false", autocapitalize: "off", autocomplete: "off",
  });
}

export function CodeEditorSurface({ mount, editor, children }: {
  mount: RefObject<HTMLDivElement | null>;
  editor?: EditorView;
  children?: ReactNode;
}) {
  return (
    <div className="code-editor__surface scrollbar-host">
      <div ref={mount} className="code-editor__mount" data-selectable />
      {editor && <CodeEditorScrollbars editor={editor} />}
      {children}
    </div>
  );
}
