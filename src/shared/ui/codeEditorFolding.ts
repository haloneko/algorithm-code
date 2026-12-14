import { foldGutter } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { t } from "../../i18n";

export function codeEditorFolding() {
  return [
    foldGutter({
      markerDOM(open) {
        const marker = document.createElement("span");
        marker.className = open ? "cm-foldOpen" : "cm-foldClosed";
        marker.title = t(open ? "editorFold" : "editorUnfold");
        return marker;
      },
    }),
    EditorState.phrases.of({ "folded code": t("editorFoldedCode"), unfold: t("editorUnfold") }),
  ];
}
