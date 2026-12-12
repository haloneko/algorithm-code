import { closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { indentWithTab } from "@codemirror/commands";
import { bracketMatching, indentOnInput, indentUnit } from "@codemirror/language";
import { linter, lintKeymap } from "@codemirror/lint";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../i18n";
import { editorKeymap, shortcutFor } from "../../shared/commands";
import { useSettings } from "../../shared/settings";
import { codeLanguageExtensions, codeAutocomplete, syntaxDiagnostics } from "../../shared/editor/languageSupport";
import { useFileSession } from "../../shared/fileSession";
import { codeEditorBreakpointGutter, breakpointLines, debugLine as debugLineField,
  setDebugLine } from "../../shared/ui/codeEditorDebug";
import { codeSyntaxHighlighting } from "../../shared/ui/codeEditorTheme";
import { CodeEditorSurface, codeEditorContent, codeEditorSurfaceExtensions } from "../../shared/ui/CodeEditorSurface";
import { EditorActionsContext } from "./editorActions";
import { registerMenuEditor } from "./editorMenu";
import { EditorPathBar } from "./EditorPathBar";
import { isDebugActive, ProblemDebugContext } from "../problem/localDebug";
import type { WorkspaceViewOptions, WorkspaceViewProps } from "../../workspace/views";
import { workspaceTabId } from "../../workspace/layout";
import { EditorStatusContext } from "../../workspace/editorStatus";
import { ExecutionPanelContext } from "../../workspace/executionPanelContext";
import "./files.css";

const FILE_ID = "file-editor";
const initialPosition = { line: 1, column: 1, cursors: 1 };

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
  const editor = useRef<EditorView | null>(null);
  const mount = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<EditorView>();
  useLayoutEffect(() => view && registerMenuEditor(documentId, view), [documentId, view]);
  const breakpoints = useRef<readonly number[]>([]);
  const [running, setRunning] = useState(false);
  const [position, setPosition] = useState(initialPosition);
  const [readOnly] = useState(() => new Compartment());
  const [breakpointGutter] = useState(() => new Compartment());
  const { settings } = useSettings();
  const breakpointKey = shortcutFor("editor.toggleBreakpoint", settings?.keybindings);
  const breakpointHint = t("problemDebugToggleBreakpoint");

  useLayoutEffect(() => { setEditorStatus(tabId, position); }, [setEditorStatus, tabId, position]);
  useEffect(() => () => setEditorStatus(tabId), [setEditorStatus, tabId]);

  useLayoutEffect(() => {
    if (!mount.current) return;
    breakpoints.current = [];
    setPosition(initialPosition);
    const instance = new EditorView({ parent: mount.current, state: EditorState.create({
      doc: filesRef.current.text,
      extensions: [
        codeEditorSurfaceExtensions,
        ...(filesRef.current.language ? [codeLanguageExtensions(filesRef.current.language)] : []),
        codeSyntaxHighlighting,
        codeEditorContent(t("fileEditor")), breakpointGutter.of([]),
        breakpointLines, debugLineField, readOnly.of([]),
        indentOnInput(), indentUnit.of("    "), bracketMatching(), closeBrackets(), codeAutocomplete,
        keymap.of([...closeBracketsKeymap, ...completionKeymap, ...editorKeymap, ...lintKeymap, indentWithTab]),
        linter((editor) => syntaxDiagnostics(editor.state, t("problemEditorSyntaxError")), { delay: 350 }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) filesRef.current.setText(update.state.doc.toString());
          const currentBreakpoints = update.state.field(breakpointLines);
          if (currentBreakpoints !== update.startState.field(breakpointLines)) breakpoints.current = currentBreakpoints;
          if (update.docChanged || update.selectionSet) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            setPosition({ line: line.number, column: head - line.from + 1, cursors: update.state.selection.ranges.length });
          }
        }),
      ],
    }) });
    editor.current = instance;
    setView(instance);
    return () => { editor.current = null; setView(undefined); instance.destroy(); };
  }, [files.revision, files.language, readOnly, breakpointGutter]);

  useLayoutEffect(() => {
    view?.dispatch({ effects: breakpointGutter.reconfigure(codeEditorBreakpointGutter(breakpointHint, breakpointKey)) });
  }, [view, breakpointGutter, breakpointHint, breakpointKey]);

  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: readOnly.reconfigure(debugging
      ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []) });
  }, [debugging, readOnly]);

  useLayoutEffect(() => {
    const instance = editor.current;
    if (!instance) return;
    const line = debug?.status === "paused" ? debug.line ?? undefined : undefined;
    instance.dispatch({ effects: [setDebugLine.of(line),
      ...(line && line <= instance.state.doc.lines ? [EditorView.scrollIntoView(instance.state.doc.line(line).from)] : [])] });
  }, [debug?.line, debug?.revealKey, debug?.status]);

  useEffect(() => {
    debuggerRef.current?.release(debugId);
  }, [files.revision]);

  useEffect(() => () => { debuggerRef.current?.release(debugId); }, [debugId]);

  const startDebug = useCallback(() => {
    const workspace = debuggerRef.current;
    const current = filesRef.current;
    const source = editor.current?.state.doc.toString() ?? current.text;
    if (!workspace || !current.language || !source.trim()) return;
    executionPanel.debug(tabId);
    workspace.start(debugId, { language: current.language, source,
      breakpoints: breakpoints.current, readBreakpoints: () => breakpoints.current }, "");
  }, [debugId, executionPanel, tabId]);
  const registerLaunch = debuggerWorkspace?.registerLaunch;
  const canExecute = Boolean(isTauri() && view && !running && !debugging && files.language && files.text.trim());
  useLayoutEffect(() => registerLaunch?.(debugId, {
    start: startDebug,
    disabled: !canExecute,
  }), [registerLaunch, startDebug, canExecute, debugId]);

  const run = useCallback(async () => {
    if (!canExecute || !view || !files.language) return;
    setRunning(true);
    try { await executionPanel.run(tabId, files.language, view.state.doc.toString()); }
    finally { setRunning(false); }
  }, [canExecute, view, files.language, executionPanel, tabId]);

  useLayoutEffect(() => {
    setEditorActions(tabId, { run: () => void run(), debug: startDebug, disabled: !canExecute });
    return () => setEditorActions(tabId);
  }, [setEditorActions, tabId, run, startDebug, canExecute]);

  return <section className="file-editor-view workbench-page" aria-label={t("fileEditor")}>
    <EditorPathBar path={files.path} name={files.name} folderPath={files.folder?.path} />
    <div className="file-editor-view__editor"><CodeEditorSurface mount={mount} editor={view} /></div>
  </section>;
}
