import {
  closeSearchPanel, getSearchQuery, openSearchPanel, search, SearchCursor, SearchQuery, searchPanelOpen, setSearchQuery,
} from "@codemirror/search";
import { type EditorState, Prec, StateEffect, StateField } from "@codemirror/state";
import { type Command, EditorView, keymap, type Panel, ViewPlugin } from "@codemirror/view";
import { locale, t, type MessageKey } from "../../i18n";
import { registerShortcutScope } from "../keybindings";
import "./code-editor-search.css";

interface MatchRange { from: number; to: number }
interface SearchSession {
  show?: (replace: boolean) => void;
  findHistory: string[];
  replaceHistory: string[];
  replacement: string;
  preserveCase: boolean;
}

const sessions = new WeakMap<EditorView, SearchSession>();
const setSearchRange = StateEffect.define<MatchRange | undefined>();
const searchRange = StateField.define<MatchRange | undefined>({
  create: () => undefined,
  update(range, tr) {
    for (const effect of tr.effects) if (effect.is(setSearchRange)) return effect.value;
    return range && tr.docChanged
      ? { from: tr.changes.mapPos(range.from, -1), to: tr.changes.mapPos(range.to, 1) }
      : range;
  },
});

const inSelection: NonNullable<SearchQuery["test"]> = (_match, state, from, to) => {
  const range = state.field(searchRange);
  return !range || from >= range.from && to <= range.to;
};

function searchCommands(view: EditorView) {
  function open(replace: boolean) {
    if (!searchPanelOpen(view.state) || (view.hasFocus && !view.state.field(searchRange))) {
      const previous = getSearchQuery(view.state);
      openSearchPanel(view);
      // A multiline editor selection cannot be shown in the single-line find field.
      if (getSearchQuery(view.state).search.includes("\n")) {
        const search = previous.search.includes("\n") ? "" : previous.search;
        view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ ...previous, search })) });
      }
    }
    sessions.get(view)?.show?.(replace);
  }
  return { "editor.find": () => open(false), "editor.replace": () => open(true) };
}

export function showEditorSearch(view: EditorView, replace = false) {
  const commands = searchCommands(view);
  commands[replace ? "editor.replace" : "editor.find"]();
}

function restrictSearch(view: EditorView, range?: MatchRange) {
  const query = new SearchQuery({ ...getSearchQuery(view.state), test: range ? inSelection : undefined });
  view.dispatch({ effects: [setSearchRange.of(range), setSearchQuery.of(query)] });
}

export const closeEditorSearch: Command = (view) => {
  const closed = closeSearchPanel(view);
  if (view.state.field(searchRange, false)) restrictSearch(view);
  return closed;
};

function literalMatches(state: EditorState, query: SearchQuery) {
  const range = state.field(searchRange);
  const matches: MatchRange[] = [];
  if (!query.valid) return matches;
  // Start at the line boundary so whole-word matching can see the preceding character.
  const cursor = query.getCursor(state, range && state.doc.lineAt(range.from).from, range && state.doc.lineAt(range.to).to);
  if (cursor instanceof SearchCursor) {
    while (!cursor.next().done) {
      if (cursor.value.precise) matches.push(cursor.value);
    }
  }
  return matches;
}

function preserveCase(source: string, replacement: string) {
  const upper = source.toUpperCase();
  const lower = source.toLowerCase();
  if (upper === lower) return replacement;
  if (source === upper) return replacement.toUpperCase();
  if (source === lower) return replacement.toLowerCase();
  const title = (value: string) => {
    const first = Array.from(value)[0] ?? "";
    return first.toUpperCase() + value.slice(first.length).toLowerCase();
  };
  return source === title(source) ? title(replacement) : replacement;
}

function historyField(history: string[], onInput: () => void) {
  const wrapper = document.createElement("div");
  wrapper.className = "ui-field ui-input";
  const input = document.createElement("input");
  input.className = "ui-input__control";
  input.spellcheck = false;
  input.autocomplete = "off";
  wrapper.append(input);
  let index = -1;
  let draft = "";
  input.oninput = () => { index = -1; onInput(); };
  input.onkeydown = (event) => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const next = index + (event.key === "ArrowUp" ? 1 : -1);
    if (next < -1 || next >= history.length) return;
    if (index === -1) draft = input.value;
    index = next;
    input.value = index === -1 ? draft : history[index];
    onInput();
    input.select();
    event.preventDefault();
  };
  function remember() {
    if (!input.value) return;
    const previous = history.indexOf(input.value);
    if (previous >= 0) history.splice(previous, 1);
    history.unshift(input.value);
    if (history.length > 30) history.pop();
    index = -1;
  }
  return { wrapper, input, remember };
}

function createSearchPanel(view: EditorView): Panel {
  const session = sessions.get(view) ?? { findHistory: [], replaceHistory: [], replacement: "", preserveCase: false };
  sessions.set(view, session);
  const dom = document.createElement("div");
  dom.className = "floating-surface code-editor-search";
  dom.setAttribute("role", "group");
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const buttons: [HTMLButtonElement, MessageKey][] = [];

  function button(label: MessageKey, onClick: () => void, symbol = "") {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "ui-icon-button";
    control.dataset.action = label;
    control.textContent = symbol;
    control.onclick = onClick;
    buttons.push([control, label]);
    return control;
  }

  let expanded = false;
  let matches: MatchRange[] = [];
  let current = -1;
  let query: SearchQuery;
  let selection = view.state.selection.main;
  const find = historyField(session.findHistory, () => updateQuery({ search: find.input.value }));
  const replacement = historyField(session.replaceHistory, () => { session.replacement = replacement.input.value; });
  replacement.input.value = session.replacement;
  find.input.setAttribute("main-field", "true");
  find.input.onfocus = () => updateFindPlaceholder(true);
  find.input.onblur = () => updateFindPlaceholder(false);

  const disclosure = button("editorReplace", () => setExpanded(!expanded));
  disclosure.onmousedown = (event) => {
    if (event.button === 0 && !expanded) event.preventDefault();
  };
  const matchCase = button("editorFindMatchCase", () => updateQuery({ caseSensitive: !query.caseSensitive }), "Aa");
  const word = button("editorFindWholeWord", () => updateQuery({ wholeWord: !query.wholeWord }), "ab");
  const keepCase = button("editorReplacePreserveCase", () => {
    session.preserveCase = !session.preserveCase;
    render();
  }, "AB");
  find.wrapper.append(matchCase, word);
  replacement.wrapper.append(keepCase);

  const navigation = document.createElement("div");
  navigation.className = "code-editor-search__actions";
  const prev = button("editorFindPrevious", () => navigate(false));
  const next = button("editorFindNext", () => navigate(true));
  const scope = button("editorFindInSelection", () => {
    const range = view.state.field(searchRange) ? undefined : selection;
    restrictSearch(view, range);
  });
  navigation.append(prev, next, scope, button("close", () => closeEditorSearch(view)));
  const edits = document.createElement("div");
  edits.className = "code-editor-search__actions";
  const replace = button("editorReplaceNext", () => applyReplacement(false));
  const all = button("editorReplaceAll", () => applyReplacement(true));
  edits.append(replace, all);
  dom.append(disclosure, find.wrapper, status, navigation, replacement.wrapper, edits);

  function select(match: MatchRange) {
    view.dispatch({ selection: { anchor: match.from, head: match.to }, scrollIntoView: true, userEvent: "select.search" });
  }

  function updateQuery(changes: Partial<Pick<SearchQuery, "search" | "caseSensitive" | "wholeWord">>) {
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ ...query, ...changes, literal: true })) });
    if (matches.length && current < 0) {
      select(matches.find(({ from }) => from >= view.state.selection.main.from) ?? matches[0]);
    }
  }

  function nextIndex(forward: boolean) {
    const { from, to } = view.state.selection.main;
    if (current >= 0) return (current + (forward ? 1 : -1) + matches.length) % matches.length;
    if (forward) {
      const index = matches.findIndex((match) => match.from >= to);
      return index < 0 ? 0 : index;
    }
    for (let i = matches.length - 1; i >= 0; i--) if (matches[i].to <= from) return i;
    return matches.length - 1;
  }

  function navigate(forward: boolean) {
    if (!matches.length) return;
    find.remember();
    select(matches[nextIndex(forward)]);
  }

  function applyReplacement(every: boolean) {
    if (view.state.readOnly || !matches.length) return;
    find.remember();
    replacement.remember();
    const targets = every ? matches : [matches[current < 0 ? nextIndex(true) : current]];
    const changes = targets.map(({ from, to }) => ({
      from, to, insert: session.preserveCase ? preserveCase(view.state.sliceDoc(from, to), session.replacement) : session.replacement,
    }));
    view.dispatch({
      changes,
      selection: every ? undefined : { anchor: changes[0].from + changes[0].insert.length },
      userEvent: every ? "input.replace.all" : "input.replace",
    });
    if (!every && matches.length) select(matches[nextIndex(true)]);
  }

  function render() {
    const { state } = view;
    const { from, to } = state.selection.main;
    current = matches.findIndex((match) => match.from === from && match.to === to);
    const total = matches.length;
    const message = !total ? t("editorFindNoMatches")
      : current < 0 ? t("editorFindMatches", { total }) : t("editorFindPosition", { current: current + 1, total });
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle("empty-result", query.valid && !total);
    prev.disabled = next.disabled = !total;
    replace.disabled = all.disabled = !total || state.readOnly;
    scope.disabled = !state.field(searchRange) && selection.empty;
    scope.setAttribute("aria-pressed", String(!!state.field(searchRange)));
    matchCase.setAttribute("aria-pressed", String(query.caseSensitive));
    word.setAttribute("aria-pressed", String(query.wholeWord));
    keepCase.setAttribute("aria-pressed", String(session.preserveCase));
    disclosure.hidden = state.readOnly;
    replacement.wrapper.hidden = edits.hidden = !expanded || state.readOnly;
    disclosure.setAttribute("aria-expanded", String(!edits.hidden));
  }

  function updateFindPlaceholder(focused = find.input.matches(":focus")) {
    find.input.placeholder = t(focused ? "editorFindHint" : "editorFindText");
  }

  function localize() {
    dom.setAttribute("aria-label", t("editorFind"));
    updateFindPlaceholder();
    find.input.setAttribute("aria-label", t("editorFindText"));
    replacement.input.placeholder = t("editorReplaceText");
    replacement.input.setAttribute("aria-label", t("editorReplaceText"));
    for (const [control, label] of buttons) {
      control.title = t(label);
      control.setAttribute("aria-label", control.title);
    }
  }

  function refresh() {
    query = getSearchQuery(view.state);
    if (find.input.value !== query.search) find.input.value = query.search;
    matches = literalMatches(view.state, query);
  }

  function setExpanded(replace: boolean) {
    expanded = replace && !view.state.readOnly;
    render();
    view.requestMeasure();
  }

  session.show = (replace) => {
    setExpanded(replace);
    const input = expanded && find.input.value ? replacement.input : find.input;
    input.focus({ preventScroll: true });
    input.select();
  };
  const commands = searchCommands(view);
  const unregisterFind = registerShortcutScope(find.input, "editor", commands);
  const unregisterReplace = registerShortcutScope(replacement.input, "editor", commands);
  dom.onkeydown = (event) => {
    if (event.isComposing || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Tab") { event.stopPropagation(); return; }
    if (event.key === "Escape") closeEditorSearch(view);
    else if (event.key === "Enter" && event.target === find.input) navigate(!event.shiftKey);
    else if (event.key === "Enter" && event.target === replacement.input) applyReplacement(false);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  let language = locale;
  localize();
  refresh();
  render();
  return {
    dom, top: true,
    update(update) {
      if (update.docChanged) selection = selection.map(update.changes);
      if (update.selectionSet && view.hasFocus) selection = view.state.selection.main;
      if (language !== locale) { language = locale; localize(); }
      if (update.docChanged || query !== getSearchQuery(view.state) ||
          update.startState.field(searchRange) !== view.state.field(searchRange)) refresh();
      render();
    },
    destroy() {
      unregisterFind();
      unregisterReplace();
      find.remember();
      replacement.remember();
      session.show = undefined;
    },
  };
}

export const codeEditorSearch = [
  searchRange,
  search({ literal: true, createPanel: createSearchPanel }),
  EditorView.scrollMargins.of((view) => {
    const panel = view.dom.querySelector<HTMLElement>(".code-editor-search");
    return panel ? { top: Math.max(0, panel.getBoundingClientRect().bottom - view.scrollDOM.getBoundingClientRect().top) } : null;
  }),
  Prec.high(keymap.of([{ key: "Escape", run: closeEditorSearch }])),
  ViewPlugin.define((view) => {
    const unregister = registerShortcutScope(view.dom, "editor", searchCommands(view));
    let frame = 0;
    const measure = () => {
      view.requestMeasure();
      frame = requestAnimationFrame(measure);
    };
    const isSearchTransition = (event: TransitionEvent) =>
      event.target === view.dom && event.propertyName === "--code-editor-search-space";
    const start = (event: TransitionEvent) => {
      if (!isSearchTransition(event)) return;
      cancelAnimationFrame(frame);
      measure();
    };
    const finish = (event: TransitionEvent) => {
      if (!isSearchTransition(event)) return;
      cancelAnimationFrame(frame);
      frame = 0;
      view.requestMeasure();
    };
    // CSS padding transitions don't dispatch editor transactions. Remeasure
    // during the transition as well as at its final (or interrupted) position.
    view.dom.addEventListener("transitionrun", start);
    view.dom.addEventListener("transitionend", finish);
    view.dom.addEventListener("transitioncancel", finish);
    return { destroy() {
      unregister();
      cancelAnimationFrame(frame);
      view.dom.removeEventListener("transitionrun", start);
      view.dom.removeEventListener("transitionend", finish);
      view.dom.removeEventListener("transitioncancel", finish);
    } };
  }),
];
