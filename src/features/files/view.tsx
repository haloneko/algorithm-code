import { closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { indentWithTab } from "@codemirror/commands";
import { bracketMatching, indentOnInput, indentUnit } from "@codemirror/language";
import { lintKeymap } from "@codemirror/lint";
import { Compartment, EditorState, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { locale, t } from "../../i18n";
import { useClipboardMenu } from "../../shared/ClipboardMenu";
import { editorKeymap, shortcutFor } from "../../shared/commands";
import { refreshEditor } from "../../shared/editor/documentChanges";
import { canFormat, formatDocument } from "../../shared/editor/formatDocument";
import { useSettings } from "../../shared/settings";
import { overtype, overtypeExtension } from "../../shared/editor/overtype";
import { codeDiagnostics, setDiagnosticOptions } from "../../shared/editor/diagnostics";
import { codeLanguageExtensions, codeAutocomplete } from "../../shared/editor/languageSupport";
import { useFileSession } from "../../shared/fileSession";
import { codeEditorBreakpointGutter, breakpointLines, debugLine, showDebugLine } from "../../shared/ui/codeEditorDebug";
import { codeSyntaxHighlighting } from "../../shared/ui/codeEditorTheme";
import { codeEditorFolding } from "../../shared/ui/codeEditorFolding";
import { CodeEditorSurface, codeEditorContent, codeEditorSurfaceExtensions } from "../../shared/ui/CodeEditorSurface";
import { EditorActionsContext } from "./editorActions";
import { editorClipboardTarget, registerMenuEditor } from "./editorMenu";
import { cursorTarget } from "./runToCursor";
import { EditorPathBar } from "./EditorPathBar";
import { canLoadDebugVariables, isDebugActive, ProblemDebugContext, type DebugSample } from "../problem/localDebug";
import { debugHover } from "../problem/debugHover";
import { assignmentTargets, debugInlineValues, setInlineValues } from "../problem/debugInlineValues";
import { useDelayedBusy } from "../problem/useDelayedBusy";
import { useCoreEnvironment } from "../samples/useCoreEnvironment";
import type { WorkspaceViewOptions, WorkspaceViewProps } from "../../workspace/views";
import { workspaceTabId } from "../../workspace/layout";
import { EditorStatusContext } from "../../workspace/editorStatus";
import { ExecutionPanelContext } from "../../workspace/executionPanelContext";
import "./files.css";

const FILE_ID = "file-editor";
const initialPosition = { line: 1, column: 1, cursors: 1, overtype: false };

export const workspaceView = {
  id: FILE_ID,
  title: "fileEditor",
  icon: "editor",
  singleton: false,
} satisfies WorkspaceViewOptions;

export default function FileEditorView({ params }: WorkspaceViewProps) {
  const documentId = params.document;
  const debugId = `file-editor:${documentId}`;
  const tabId = workspaceTabId({ id: FILE_ID, params });
  const files = useFileSession(documentId);
  const setEditorActions = useContext(EditorActionsContext);
  const setEditorStatus = useContext(EditorStatusContext);
  const executionPanel = useContext(ExecutionPanelContext);
  const filesRef = useRef(files);
  filesRef.current = files;
  const debuggerWorkspace = useContext(ProblemDebugContext);
  const debuggerRef = useRef(debuggerWorkspace);
  debuggerRef.current = debuggerWorkspace;
  const debug = debuggerWorkspace?.state?.problemId === debugId ? debuggerWorkspace.state : undefined;
  const debugging = isDebugActive(debug);
  const environment = useCoreEnvironment(documentId, debugging ? !!debug?.resultMarker : undefined);
  const resuming = debug?.status === "running" && !!debug.resuming && !debug.stopping;
  const showRunning = useDelayedBusy(resuming);
  const keepPosition = resuming && !showRunning;
  const pausedLine = debug?.status === "paused" && !debug.stopping ? debug.line ?? undefined : undefined;
  const editor = useRef<EditorView | null>(null);
  const mount = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<EditorView>();
  const breakpoints = useRef<readonly number[]>([]);
  const runToCursor = useCallback((pos?: number) => {
    const current = debuggerRef.current?.state;
    if (!view || view !== editor.current || current?.problemId !== debugId) return;
    const line = cursorTarget(view.state, current, breakpoints.current, pos);
    if (line === undefined) return;
    return () => {
      const latest = debuggerRef.current?.state;
      if (view !== editor.current || latest?.sessionId !== current.sessionId ||
          latest.variableRevision !== current.variableRevision || !canLoadDebugVariables(latest)) return;
      view.focus();
      latest.action({ runToLine: line });
    };
  }, [view, debugId]);
  useLayoutEffect(() => view && registerMenuEditor(documentId, view, () => runToCursor()?.()),
    [documentId, view, runToCursor]);
  const clipboard = useClipboardMenu(() => view?.contentDOM ?? null, (origin, event) => {
    if (!(origin instanceof Node) || !view?.contentDOM.contains(origin)) return;
    const target = editorClipboardTarget(documentId);
    if (target && debugging) {
      const pos = event && view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
      target.menuCommands = { "editor.runToCursor": runToCursor(pos) };
    } else if (target && (files.language || files.templateLanguage)) {
      target.menuCommands = { "editor.formatDocument": canFormat(view) ? () => void formatDocument(view) : undefined };
    }
    return target;
  });
  const [position, setPosition] = useState(initialPosition);
  const [readOnly] = useState(() => new Compartment());
  const [debugValues] = useState(() => new Compartment());
  const [breakpointGutter] = useState(() => new Compartment());
  const { settings } = useSettings();
  const diagnosticLocale = settings?.editorDiagnosticLanguage === "localized" ? locale : undefined;
  const breakpointKey = shortcutFor("editor.toggleBreakpoint", settings?.keybindings);
  const breakpointHint = t("problemDebugToggleBreakpoint");

  useLayoutEffect(() => { setEditorStatus(tabId, position); }, [setEditorStatus, tabId, position]);
  useEffect(() => () => setEditorStatus(tabId), [setEditorStatus, tabId]);

  useLayoutEffect(() => {
    if (!mount.current) return;
    breakpoints.current = [];
    setPosition(initialPosition);
    const syntax = filesRef.current.templateLanguage ?? filesRef.current.language;
    const instance = new EditorView({ parent: mount.current, state: EditorState.create({
      doc: filesRef.current.text,
      extensions: [
        codeEditorSurfaceExtensions, overtypeExtension,
        ...(syntax ? [codeLanguageExtensions(syntax), codeEditorFolding()] : []),
        codeSyntaxHighlighting,
        codeEditorContent(t("fileEditor")), breakpointGutter.of([]),
        breakpointLines, debugLine, readOnly.of([]), debugValues.of([]), debugInlineValues,
        indentOnInput(), indentUnit.of("    "), bracketMatching(), closeBrackets(), codeAutocomplete,
        keymap.of([...closeBracketsKeymap, ...completionKeymap, ...editorKeymap, ...lintKeymap, indentWithTab]),
        codeDiagnostics(filesRef.current.language),
        EditorView.updateListener.of((update) => {
          if (update.transactions.some(tr => tr.docChanged && !tr.annotation(Transaction.remote))) {
            // Undoing back to a CRLF file must restore its clean state.
            const { doc } = update.state;
            filesRef.current.setText(doc.sliceString(0, doc.length, filesRef.current.lineSeparator));
          }
          const currentBreakpoints = update.state.field(breakpointLines);
          if (currentBreakpoints !== update.startState.field(breakpointLines)) breakpoints.current = currentBreakpoints;
          const overwriting = update.state.field(overtype);
          if (update.docChanged || update.selectionSet || overwriting !== update.startState.field(overtype)) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            setPosition({ line: line.number, column: head - line.from + 1,
              cursors: update.state.selection.ranges.length, overtype: overwriting });
          }
        }),
      ],
    }) });
    editor.current = instance;
    setView(instance);
    return () => { editor.current = null; setView(undefined); instance.destroy(); };
  }, [files.revision, files.language, files.templateLanguage, readOnly, breakpointGutter, debugValues]);

  useLayoutEffect(() => {
    // Keep the running debugger's source snapshot until the session ends.
    if (editor.current && !debugging && !files.dirty) refreshEditor(editor.current, files.text);
  }, [files.text, files.dirty, debugging]);

  // Reading a page toggles readingVariables but does not change the paused snapshot.
  const paused = debug && canLoadDebugVariables(debug) ? debug : undefined;
  const { variables, inlineValues, globalsReference, loadVariableChildren, variableRevision } = paused ?? {};
  useLayoutEffect(() => {
    if (!view || view !== editor.current) return;
    const controller = new AbortController();
    const hover = variables && loadVariableChildren
      ? debugHover({ variables, globalsReference, loadVariableChildren }, controller.signal) : [];
    view.dispatch({ effects: [
      debugValues.reconfigure(hover),
      ...(keepPosition ? [] : [setInlineValues.of(variables && pausedLine ? {
        line: pausedLine, variables, history: inlineValues,
      } : undefined)]),
    ] });
    return () => controller.abort();
  }, [view, debugValues, keepPosition, pausedLine, variables, inlineValues, globalsReference,
    loadVariableChildren, variableRevision]);

  useLayoutEffect(() => {
    if (files.language) view?.dispatch({ effects: setDiagnosticOptions.of({ environment, locale: diagnosticLocale }) });
  }, [view, files.language, environment, diagnosticLocale]);

  useLayoutEffect(() => {
    view?.dispatch({ effects: breakpointGutter.reconfigure(codeEditorBreakpointGutter(breakpointHint, breakpointKey)) });
  }, [view, breakpointGutter, breakpointHint, breakpointKey]);

  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: readOnly.reconfigure(debugging
      ? [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ tabindex: "0" })] : []) });
  }, [debugging, readOnly]);

  useLayoutEffect(() => {
    if (!view || keepPosition) return;
    showDebugLine(view, pausedLine, debug?.sourceRevealKey !== undefined && debug.sourceRevealKey === debug.revealKey);
  }, [view, keepPosition, pausedLine, debug?.sourceRevealKey, debug?.revealKey]);

  useEffect(() => {
    debuggerRef.current?.release(debugId);
  }, [files.revision]);

  useEffect(() => () => { debuggerRef.current?.release(debugId); }, [debugId]);

  const startDebug = useCallback((sample?: DebugSample) => {
    const workspace = debuggerRef.current;
    const current = filesRef.current;
    const source = editor.current?.state.doc.toString() ?? current.text;
    if (!workspace || !current.language || !source.trim()) return;
    return workspace.start(debugId, { language: current.language, source, sourcePath: current.path,
      assignmentTargets: line => editor.current ? assignmentTargets(editor.current.state, line) : new Map(),
      breakpoints: breakpoints.current, readBreakpoints: () => breakpoints.current }, sample);
  }, [debugId]);
  const registerLaunch = debuggerWorkspace?.registerLaunch;
  const canExecute = Boolean(isTauri() && view && !executionPanel.running && !isDebugActive(debuggerWorkspace?.state)
    && files.language && files.text.trim());
  useLayoutEffect(() => registerLaunch?.(debugId, {
    start: startDebug,
    disabled: !canExecute,
  }), [registerLaunch, startDebug, canExecute, debugId]);

  const run = useCallback(() => {
    if (!canExecute || !view || !files.language) return;
    void executionPanel.run(files.language, view.state.doc.toString(), files.path);
  }, [canExecute, view, files.language, files.path, executionPanel]);

  useLayoutEffect(() => {
    setEditorActions(tabId, { run, debug: () => startDebug(), disabled: !canExecute });
    return () => setEditorActions(tabId);
  }, [setEditorActions, tabId, run, startDebug, canExecute]);

  return <section className="file-editor-view workbench-page" aria-label={t("fileEditor")}>
    <EditorPathBar path={files.path} name={files.name} folderPath={files.folder?.path} />
    <div className="file-editor-view__editor" onContextMenu={clipboard.onContextMenu}
      onMouseDown={(event) => {
        if (event.button !== 2 || !(event.target instanceof Node) || !view?.contentDOM.contains(event.target)) return;
        event.preventDefault();
        const { ranges, main } = view.state.selection;
        if (ranges.length !== 1 || !main.empty) return;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
        view.dispatch({ selection: { anchor: pos } });
      }}>
      <CodeEditorSurface mount={mount} editor={view} lineHighlight={settings?.editorLineHighlight}
        cursorBlinking={settings?.editorCursorBlinking}
        cursorStyle={position.overtype ? settings?.editorOvertypeCursorStyle ?? "block" : settings?.editorCursorStyle} />
    </div>
    {clipboard.menu}
  </section>;
}
