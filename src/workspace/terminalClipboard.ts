import type { ClipboardTarget } from "../shared/ClipboardMenu";

// Opening the menu moves focus. Capture the selection before that happens,
// and never treat a selection in the output as editable input.
export function terminalClipboardTarget(origin: EventTarget | null, viewport: HTMLElement,
  field: HTMLInputElement | null, paste: (text: string) => void): ClipboardTarget {
  const document = viewport.ownerDocument;
  const selection = document.getSelection();
  const output = selection && !selection.isCollapsed && viewport.contains(selection.anchorNode)
    && viewport.contains(selection.focusNode) ? selection.toString() : "";
  const value = field?.value ?? "";
  const start = field?.selectionStart ?? 0;
  const end = field?.selectionEnd ?? start;
  const selected = origin === field ? value.slice(start, end) : "";
  const text = selected || output;
  const canEdit = () => field?.isConnected && document.activeElement === field && field.value === value &&
    field.selectionStart === start && field.selectionEnd === end;
  return {
    focus: () => (field ?? viewport).focus({ preventScroll: true }),
    copy: text ? () => text : undefined,
    removeSelection: selected ? () => {
      if (canEdit()) field?.setRangeText("", start, end, "end");
    } : undefined,
    paste: field ? (text) => {
      if (text && canEdit()) paste(text);
    } : undefined,
  };
}
