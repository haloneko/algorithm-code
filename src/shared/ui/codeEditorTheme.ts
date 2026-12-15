import { syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { codeHighlighter } from "../editor/syntaxHighlighting";

export const codeSyntaxHighlighting = syntaxHighlighting(codeHighlighter);

export const codeEditorTheme = EditorView.theme({
  "&": {
    height: "100%", backgroundColor: "var(--editor-background)", color: "var(--text-color)",
  },
  ".cm-scroller": { fontFamily: "var(--editor-font-family)", fontSize: "var(--editor-font-size)", lineHeight: "1.6" },
  ".cm-content": {
    fontWeight: "var(--editor-font-weight)",
    padding: "var(--code-editor-search-space) 0 var(--space-sm)",
    fontVariantLigatures: "contextual",
  },
  "&.cm-editor .cm-dropCursor": {
    borderLeft: "2px solid var(--code-editor-caret)", marginLeft: "-1px",
  },
  "&.cm-editor .cm-cursorLayer .cm-cursor": {
    border: "none", marginLeft: "0", color: "var(--code-editor-caret)",
  },
  // The two full-height layers replace the native caret and selection inside code lines.
  "&.cm-editor .cm-content, &.cm-editor .cm-line": { caretColor: "transparent !important" },
  ".cm-line::selection, .cm-line ::selection": { backgroundColor: "transparent !important" },
  "&.cm-editor .cm-content :focus": { caretColor: "var(--code-editor-caret) !important" },
  ".cm-line": { padding: "0 var(--space-sm)" },
  ".cm-gutters": {
    backgroundColor: "var(--editor-background)", color: "var(--muted-color)",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    minInlineSize: "calc(5ch + 12px - var(--gutter-inset, 0px))", paddingInline: "var(--breakpoint-space, 4px) 8px",
    textAlign: "end", fontVariantNumeric: "tabular-nums",
  },
  "&.cm-editor .cm-scroller .cm-gutters.cm-gutters-before, &.cm-editor .cm-scroller .cm-gutters.cm-gutters-after": {
    border: "0",
  },
  ".cm-activeLineGutter, .cm-activeLine": { backgroundColor: "transparent" },
  "&[data-has-selection=false] .cm-activeLine:not(.cm-debug-current-line)": {
    backgroundColor: "var(--current-line-fill, transparent)",
  },
  "&[data-has-selection=false] .cm-activeLineGutter": {
    backgroundColor: "var(--current-gutter-fill, transparent)",
  },
  ".cm-lineNumbers .cm-activeLineGutter": { color: "var(--editor-active-line-number)", fontWeight: "600" },
  ".cm-indentGuide": { backgroundColor: "var(--editor-indent-guide)" },
  ".cm-indentGuide-active": { backgroundColor: "var(--editor-active-indent-guide)" },
  ".cm-selectionBackground": { backgroundColor: "var(--editor-selection-background)" },
  "&.cm-editor.cm-focused .code-editor-selection .cm-selectionBackground": {
    backgroundColor: "var(--editor-focused-selection-background)",
  },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--editor-matching-bracket-background)" },
  "&.cm-focused .cm-nonmatchingBracket": { backgroundColor: "var(--editor-nonmatching-bracket-background)" },
  ".cm-snippetField": { backgroundColor: "var(--editor-snippet-background)" },
  ".cm-snippetFieldPosition": { borderLeftColor: "var(--editor-snippet-position-color)" },
  ".cm-tooltip, .cm-panels": {
    backgroundColor: "var(--sidebar-background)", color: "var(--text-color)", borderColor: "var(--control-border)",
  },
  ".cm-tooltip-autocomplete > ul > completion-section": { borderBottomColor: "var(--editor-completion-section-border)" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected], .cm-panel.cm-panel-lint ul [aria-selected], .cm-panel.cm-panel-lint ul:focus [aria-selected]": {
    backgroundColor: "var(--navigation-selected)", color: "var(--text-color)",
  },
  ".cm-tooltip-lint": { maxWidth: "min(60ch, 85vw)", overflowWrap: "anywhere" },
  ".cm-diagnostic-error": { borderLeftColor: "var(--editor-diagnostic-error-color)" },
  ".cm-diagnostic-warning": { borderLeftColor: "var(--editor-diagnostic-warning-color)" },
  ".cm-lintRange-error, .cm-lintRange-warning": {
    backgroundImage: "none", textDecorationLine: "underline", textDecorationStyle: "wavy",
    textDecorationSkipInk: "none", textUnderlineOffset: "0.18em",
  },
  ".cm-lintRange-error": { textDecorationColor: "var(--editor-diagnostic-error-color)" },
  ".cm-lintRange-warning": { textDecorationColor: "var(--editor-diagnostic-warning-color)" },
  ".cm-lintRange-active": { backgroundColor: "var(--editor-active-diagnostic-background)" },
});
