export function multilineText(text: string) {
  if (!/[\r\n]/.test(text)) return;
  return text.replace(/\r\n?/g, "\n");
}

// Only a newline submits a line. The unsubmitted tail and any text after
// the selection stay editable, with the caret just after the pasted text.
export function terminalPaste(text: string, multiline: boolean, field: HTMLInputElement) {
  const before = field.value.slice(0, field.selectionStart ?? field.value.length);
  const after = field.value.slice(field.selectionEnd ?? field.value.length);
  const inserted = multiline ? text : text.replace(/\n$/, "").replaceAll("\n", " ");
  const value = before + inserted;
  const end = value.lastIndexOf("\n") + 1;
  return { lines: value.slice(0, end), draft: value.slice(end) + after, caret: value.length - end };
}
