import type { TerminalStream } from "./executionPanelContext";

interface Chunk {
  stream: TerminalStream;
  text: string;
  breaks: number;
}

interface Output {
  chunks: Chunk[];
  limit: number;
}

type Action =
  | { type: "write"; stream: TerminalStream; text: string }
  | { type: "resize"; limit: number }
  | { type: "clear" };

// The line limit alone cannot bound a stream that never writes a newline.
const maxCharacters = 4 * 1024 * 1024;

function countBreaks(text: string) {
  let count = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) count++;
  return count;
}

function trim(chunks: Chunk[], remainingLines: number) {
  let remainingChars = maxCharacters;
  let nextInline = false;
  for (let i = chunks.length - 1; i >= 0; i--) {
    const { stream, text, breaks } = chunks[i];
    // Only count an unterminated tail if it doesn't continue in the next inline span.
    const inline = stream === "stdout" || stream === "stderr" || stream === "input";
    if (!text.endsWith("\n") && !(inline && nextInline)) remainingLines--;
    if (remainingLines < 0 || remainingChars === 0) return chunks.slice(i + 1);
    if (breaks <= remainingLines && text.length <= remainingChars) {
      remainingLines -= breaks;
      remainingChars -= text.length;
      nextInline = inline;
      continue;
    }

    // Only the oldest retained chunk can need a partial slice.
    let start = 0;
    for (let n = breaks - remainingLines; n > 0; n--) start = text.indexOf("\n", start) + 1;
    const tail = text.slice(Math.max(start, text.length - remainingChars)).replace(/^[\uDC00-\uDFFF]/, "");
    if (!tail) return chunks.slice(i + 1);
    return [{ stream, text: tail, breaks: countBreaks(tail) }, ...chunks.slice(i + 1)];
  }
  return chunks;
}

export function terminalOutput(state: Output, action: Action): Output {
  if (action.type === "clear") return { ...state, chunks: [] };
  if (action.type === "resize") {
    if (state.limit === action.limit) return state;
    return { limit: action.limit, chunks: trim(state.chunks, action.limit) };
  }
  const { stream, text } = action;
  if (!text) return state;
  const chunks = state.chunks.slice();
  const last = chunks.at(-1);
  const breaks = countBreaks(text);
  if ((stream === "stdout" || stream === "stderr") && last?.stream === stream && last.text.length < 8192) {
    chunks[chunks.length - 1] = { stream, text: last.text + text, breaks: last.breaks + breaks };
  } else {
    chunks.push({ stream, text, breaks });
  }
  return { ...state, chunks: trim(chunks, state.limit) };
}
