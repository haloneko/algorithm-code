import { useContext, useEffectEvent, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { t } from "../i18n";
import { useClipboardMenu } from "../shared/ClipboardMenu";
import { Icon } from "../shared/Icon";
import { ScrollArea } from "../shared/ui/ScrollArea";
import type { EditorActions } from "../features/files/editorActions";
import { useDebugFeedback } from "../features/problem/useDebugFeedback";
import { canLoadDebugVariables, isDebugActive, isExceptionStop, ProblemDebugContext } from "../features/problem/localDebug";
import { runErrorCode } from "../features/problem/localRun";
import { terminalClipboardTarget } from "./terminalClipboard";
import { commands, terminalCommand, terminalCompletion } from "./terminalCommands";
import { terminalHelp } from "./terminalHelp";
import { multilineText, terminalPaste } from "./terminalPaste";
import { TerminalPasteDialog } from "./TerminalPasteDialog";
import type { useTerminal } from "./useTerminal";

interface Props {
  terminal: ReturnType<typeof useTerminal>;
  editor?: EditorActions;
}

export function ExecutionPanel({ terminal, editor }: Props) {
  const { output, program, history, actions: { write } } = terminal;
  const debug = useContext(ProblemDebugContext)?.state;
  const debugging = isDebugActive(debug);
  const active = Boolean(program) || debugging;
  const paused = debug?.status === "paused" && !debug.stopping;
  const stdin = program ? program.ready && program.session && !program.inputClosed
    : debug?.waitingForInput && !debug.stopping;
  const mode = stdin ? "input" : !active || paused ? "command" : "busy";
  const { holdPause, text } = useDebugFeedback(debug);
  // A short step keeps the same input, selection and scroll position. Commands
  // and pending pastes still follow the debugger's real state.
  const promptMode = holdPause ? "command" : mode;
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const focusRequest = useRef<number>(undefined);
  const recall = useRef<{ index: number; draft: string } | null>(null);
  const [completion, setCompletion] = useState<ReturnType<typeof terminalCompletion>>();
  const commandContext = {
    canRun: !active && !!editor && !editor.disabled,
    paused,
    canStep: paused && !isExceptionStop(debug),
  };
  const matches = mode === "command" ? completion?.matches ?? [] : [];
  const [paste, setPaste] = useState<{ text: string; start: number; end: number }>();
  const pending = useRef<(ReturnType<typeof terminalPaste> & { inputOnly?: boolean }) | null>(null);
  const clipboard = useClipboardMenu(() => input.current ?? panel.current, (origin) =>
    viewport.current ? terminalClipboardTarget(origin, viewport.current, input.current, (text) => {
      if (!previewPaste(text) && input.current) applyPaste(terminalPaste(text, false, input.current));
    }, () => setCompletion(undefined)) : undefined, viewport);

  useLayoutEffect(() => {
    recall.current = null;
    setCompletion(undefined);
    const requested = focusRequest.current !== terminal.focus;
    focusRequest.current = terminal.focus;
    // Removing a focused input leaves focus on the body. Preserve keyboard
    // control of the terminal in that case, but don't steal it from other panes.
    const focused = document.activeElement;
    if (requested || promptMode === "input" || focused === panel.current || focused === document.body) {
      (input.current ?? panel.current)?.focus({ preventScroll: true });
    }
  }, [promptMode, terminal.focus]);

  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [output, promptMode, terminal.focus, matches.length]);

  function stop() {
    if (program) terminal.stop();
    else debug?.action("stop");
  }

  async function sendInput(text: string | null) {
    if (!stdin) return;
    if (text !== null) write("input", text);
    try {
      if (program) await terminal.input(text);
      else await debug?.sendInput(text);
    } catch (error) {
      const code = runErrorCode(error);
      write("error", code === "input_too_large" ? t("terminalInputLimit") : t("terminalInputFailed", { code }));
    }
  }

  function execute(line: string): "resume" | void {
    const name = line.trim();
    if (!name) return;
    const list = history.current;
    if (list.at(-1) !== name) list.push(name);
    if (list.length > 100) list.shift();
    const command = terminalCommand(name);
    if (command === "clear") return terminal.clear();
    write("command", `› ${name}`);
    if (!command) return write("error", t("terminalUnknown"));
    if (command === "help") {
      const rows = terminalHelp.map(({ name, label }) => name.padEnd(11) + t(label));
      return write("help", [...rows, t("terminalInputHint")].join("\n"));
    }
    if (command === "run" || command === "debug") {
      if (active) return write("error", t("terminalBusy"));
      if (!editor || editor.disabled) return write("error", t("terminalNoSource"));
      editor[command]();
      return "resume";
    }
    if (!debug || !paused) return write("error", t("terminalNotPaused"));
    if (command === "stop") return stop();
    if (!canLoadDebugVariables(debug) || debug.readingVariables) {
      return write("status", t("problemDebugInspecting"));
    }
    debug.action(commands[command].action);
    return "resume";
  }

  function previewPaste(text: string) {
    const field = input.current;
    const multiline = multilineText(text);
    if (!multiline || !field || field.readOnly) return false;
    // The modal can reset the selection when it returns focus to the input.
    setPaste({ text: multiline, start: field.selectionStart ?? field.value.length, end: field.selectionEnd ?? field.value.length });
    return true;
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    if (event.currentTarget.readOnly || previewPaste(event.clipboardData.getData("text/plain"))) event.preventDefault();
  }

  function applyPaste({ lines, draft, caret }: ReturnType<typeof terminalPaste>) {
    const field = input.current;
    if (!field || field.readOnly) return;
    recall.current = null;
    setCompletion(undefined);
    if (stdin && lines) {
      // Each debug input request gets a fresh field, possibly after a breakpoint.
      if (debugging && draft) pending.current = { lines: "", draft, caret, inputOnly: true };
      void sendInput(lines);
    } else {
      while (lines) {
        const end = lines.indexOf("\n") + 1;
        const result = execute(lines.slice(0, end));
        lines = lines.slice(end);
        if (result === "resume") {
          field.value = "";
          if (lines || draft) pending.current = { lines, draft, caret };
          return;
        }
      }
    }
    field.value = draft;
    field.setSelectionRange(caret, caret);
  }

  const resumePaste = useEffectEvent(() => {
    const rest = pending.current;
    if (!rest) return;
    if (!active) pending.current = null;
    else if (stdin || (paused && !rest.inputOnly)) {
      pending.current = null;
      applyPaste(rest);
    }
  });

  useLayoutEffect(() => {
    setPaste(undefined);
    resumePaste();
  }, [mode, active, debug?.variableRevision]);

  function interrupt(event: KeyboardEvent<HTMLElement>) {
    if (!event.ctrlKey || event.key.toLowerCase() !== "c" || event.nativeEvent.isComposing) return;
    const field = input.current;
    if (field?.selectionStart !== field?.selectionEnd || !window.getSelection()?.isCollapsed) return;
    event.preventDefault();
    setCompletion(undefined);
    if (active) stop();
    else if (field) {
      field.value = "";
      recall.current = null;
    }
  }

  function complete(next: ReturnType<typeof terminalCompletion>) {
    const field = input.current;
    if (!field || field.readOnly || mode !== "command") return;
    if (field.value !== next.value) {
      field.value = next.value;
      field.setSelectionRange(next.value.length, next.value.length);
    }
    recall.current = null;
    setCompletion(next);
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    const field = event.currentTarget;
    if (field.readOnly) {
      if (event.key === "Enter") event.preventDefault();
      return;
    }
    if (stdin && event.ctrlKey && event.key.toLowerCase() === "d") {
      event.preventDefault();
      void sendInput(null);
      return;
    }
    if (mode === "command" && event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      if (event.repeat) return;
      if (field.selectionStart !== field.value.length || field.selectionEnd !== field.value.length) {
        setCompletion(undefined);
        return;
      }
      complete(terminalCompletion(field.value, commandContext, completion?.value));
      return;
    }
    setCompletion(undefined);
    if (event.key === "Escape" && matches.length) {
      event.preventDefault();
      return;
    }
    if (mode === "command" && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      const list = history.current;
      const cursor = recall.current ?? { index: list.length, draft: field.value };
      cursor.index = Math.max(0, Math.min(list.length, cursor.index + (event.key === "ArrowUp" ? -1 : 1)));
      field.value = list[cursor.index] ?? cursor.draft;
      recall.current = cursor;
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (event.repeat) return;
    const line = field.value;
    field.value = "";
    recall.current = null;
    if (stdin) void sendInput(line + "\n");
    else execute(line);
  }

  const status = program ? t(stdin ? "executionInput" : "problemRunRunning")
    : debugging ? text : undefined;

  return <section className="workbench-execution" aria-label={t("executionPanel")}
    ref={panel} tabIndex={-1} onKeyDown={interrupt}>
    <div className="workbench-execution__toolbar">
      <span className="workbench-execution__title">{t("executionTerminal")}</span>
      <span className="workbench-terminal__status" role="status">{status}</span>
      {stdin && <button type="button" aria-label={t("executionEndInput")}
        title={t("executionEndInput")} onClick={() => void sendInput(null)}>EOF</button>}
      {active && <button type="button" aria-label={t("problemDebugStop")}
        title={t("problemDebugStop")} onClick={stop}>
        <Icon name="stop" size={14} />
      </button>}
      <button type="button" className="workbench-execution__close" aria-label={t("close")}
        title={t("close")} onClick={terminal.close}><Icon name="close" size={14} /></button>
    </div>
    <ScrollArea className="workbench-terminal" viewportRef={viewport} orientation="vertical"
      onContextMenu={clipboard.onContextMenu}
      onMouseDown={(event) => { if (event.button === 2) event.preventDefault(); }}
      onClick={() => { if (window.getSelection()?.isCollapsed) input.current?.focus(); }}>
      <pre data-selectable>
        {output.map(({ stream, text }, index) => <span key={index} data-stream={stream}>{text}</span>)}
        {matches.length > 0 && <span className="workbench-terminal__suggestions" aria-live="polite">
          {terminalHelp.filter(({ name }) => matches.includes(name)).map(({ name, label }) => (
            <button type="button" key={name} tabIndex={-1} onMouseDown={event => event.preventDefault()}
              onClick={() => complete({ value: name, matches: [] })}>
              <span>{name}</span><span>{t(label)}</span>
            </button>
          ))}
        </span>}
        {promptMode !== "busy" && <span className="workbench-terminal__line">
          <span className="workbench-terminal__prompt" aria-hidden="true">{stdin ? "stdin" : paused || holdPause ? "debug" : ""}› </span>
          <input key={promptMode} ref={input} readOnly={mode === "busy"} className="workbench-terminal__editor" spellCheck={false}
            autoComplete="off" autoCapitalize="off" aria-label={t(stdin ? "executionInput" : "terminalCommand")}
            placeholder={t(stdin ? "terminalSend" : paused || holdPause ? "terminalPausedHint" : "terminalHint")}
            onChange={() => setCompletion(undefined)} onBlur={() => setCompletion(undefined)}
            onKeyDown={handleKey} onPaste={handlePaste} />
        </span>}
      </pre>
    </ScrollArea>
    {clipboard.menu}
    {paste && <TerminalPasteDialog text={paste.text} onCancel={() => setPaste(undefined)}
      onChoose={(multiline) => {
        setPaste(undefined);
        const field = input.current;
        if (!field || field.readOnly) return;
        field.setSelectionRange(paste.start, paste.end);
        applyPaste(terminalPaste(paste.text, multiline, field));
      }} />}
  </section>;
}
