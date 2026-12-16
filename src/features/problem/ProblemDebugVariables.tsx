import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n";
import { ContextMenu } from "../../shared/ContextMenu";
import { registerShortcutScope } from "../../shared/keybindings";
import { RetryButton } from "../../shared/ui/RetryButton";
import { Icon } from "../../shared/Icon";
import { ScrollArea } from "../../shared/ui/ScrollArea";
import "../../shared/ui/floating-surface.css";
import { openWorkspaceTarget } from "../../workspace/navigation";
import { SidebarPane } from "../../workspace/SidebarPane";
import { debugVariableScope } from "./debugScopes";
import { canLoadDebugVariables, debugSourceTarget, type DebugVariable, type LocalDebug } from "./localDebug";
import { readVariablePages } from "./variablePages";
import { valueKind } from "./variableValue";
import { useDelayedBusy } from "./useDelayedBusy";
import { isGraphContainer } from "./visualization/graphData";
import { graphFormats, graphWorkspaceTarget, type GraphTarget } from "./visualization/graphTarget";
import "./problem-debug-variables.css";

interface VariableMenu {
  target: GraphTarget;
  anchor: HTMLElement;
  x: number;
  y: number;
}

interface VariableContext {
  revision: number;
  canInspect: boolean;
  loadChildren: LocalDebug["loadVariableChildren"];
  scope: string;
  valueRevision: number;
  collapsedAt: number;
  target: GraphTarget;
  openMenu(menu: VariableMenu): void;
}

interface ChildRequest {
  revision: number;
  reference: number;
  attributesReference?: number;
}

interface VariableBranch {
  scope: string;
  result?: ChildRequest & { children: readonly DebugVariable[]; attributes: readonly DebugVariable[] };
  error?: ChildRequest;
}

const categoryLabels = {
  special: "problemDebugVariableSpecial",
  function: "problemDebugVariableFunctions",
  class: "problemDebugVariableClasses",
} as const;

const categories = ["special", "function", "class"] as const;

function useVariableExpansion({ scope, collapsedAt }: VariableContext) {
  const [open, setOpen] = useState<{ scope: string; collapsedAt: number }>();
  const expanded = open?.scope === scope && open.collapsedAt === collapsedAt;
  return { expanded, toggle: () => setOpen(expanded ? undefined : { scope, collapsedAt }) };
}

function variableRows(variables: readonly DebugVariable[], context: VariableContext, indexed = false) {
  const occurrences = new Map<string, number>();
  return variables.map((variable) => {
    const occurrence = occurrences.get(variable.name) ?? 0;
    occurrences.set(variable.name, occurrence + 1);
    const target = { ...context.target, path: [...context.target.path, { name: variable.name, occurrence }] };
    const displayName = indexed && /^\[\d+\]$/.test(variable.name) ? variable.name.slice(1, -1) : variable.name;
    return <VariableRow key={`${occurrence}:${variable.name}`} variable={variable} displayName={displayName}
      context={{ ...context, target }} />;
  });
}

interface VariableListProps {
  variables: readonly DebugVariable[];
  context: VariableContext;
  grouped?: boolean;
  indexed?: boolean;
}

interface LoadedPages {
  first: readonly DebugVariable[];
  rows: readonly DebugVariable[];
  revision: number;
  count: number;
}

// Re-read the same number of pages after stepping. Keep the old rows in place
// until the replacement is ready so expanded descendants and scroll stay put.
function PagedVariableList({ variables, context, grouped, indexed }: VariableListProps) {
  const { canInspect, loadChildren, valueRevision } = context;
  const [count, setCount] = useState(1);
  const [loaded, setLoaded] = useState<LoadedPages>();
  const [error, setError] = useState<readonly DebugVariable[]>();
  const failed = error === variables;
  const current = loaded?.first === variables ? loaded : undefined;
  const more = variables.at(-1)?.nextReference != null;
  const pending = more && count > 1 && !failed && current?.count !== count;
  const display = current ?? (pending ? loaded : undefined);
  const rows = display?.rows ?? variables;
  const next = rows.at(-1)?.nextReference;
  const busy = pending && canInspect;
  const showBusy = useDelayedBusy(busy);
  useEffect(() => {
    if (!busy) return;
    const controller = new AbortController();
    const { signal } = controller;
    const pages = current ? count - current.count + 1 : count;
    void readVariablePages(current?.rows ?? variables, loadChildren, signal, { pages }).then((rows) => {
      if (!signal.aborted) setLoaded({ first: variables, rows, revision: valueRevision, count });
    }, () => {
      if (!signal.aborted) setError(variables);
    });
    return () => controller.abort();
  }, [busy, current, variables, loadChildren, valueRevision, count]);

  return <>
    <VariableList grouped={grouped} indexed={indexed} variables={next == null ? rows : rows.slice(0, -1)}
      context={display && !current ? { ...context, canInspect: false, valueRevision: display.revision } : context} />
    {failed && <p className="problem-debug-variable__status" role="status">{t("problemDebugVariableLoadFailed")}</p>}
    {next != null && <button type="button" className="problem-debug-variable__more"
      aria-busy={busy || undefined} disabled={!canInspect || busy}
      onClick={() => failed ? setError(undefined) : setCount(count + 1)}>
      {showBusy ? t("problemDebugInspecting") : failed ? t("retry") : t("problemDebugLoadMore", { shown: rows.length - 1 })}
    </button>}
  </>;
}

function VariableList({ variables, context, grouped, indexed }: VariableListProps) {
  return (
    <ul className="problem-debug-variable__list">
      {grouped ? categories.map((category) => {
        const members = variables.filter(({ group }) => group === category);
        return members.length > 0 && <VariableCategory key={category} category={category} variables={members} context={context} />;
      }) : null}
      {variableRows(grouped ? variables.filter(({ group }) => !group) : variables, context, indexed)}
    </ul>
  );
}

function Disclosure({ label, expanded, controls, toggle }: {
  label: string;
  expanded: boolean;
  controls: string;
  toggle(): void;
}) {
  return (
    <button type="button" className="problem-debug-variable__disclosure" aria-expanded={expanded}
      aria-controls={controls} onClick={toggle}>
      <Icon name="chevronRight" size={13} /><span>{label}</span>
    </button>
  );
}

function ScopeGroup({ label, expanded, toggle, children, id }: {
  label: string;
  expanded: boolean;
  toggle(): void;
  children: ReactNode;
  id: string;
}) {
  return (
    <div className="problem-debug-variable__scope">
      <Disclosure label={label} expanded={expanded} controls={id} toggle={toggle} />
      <div id={id} className="problem-debug-variable__branch" hidden={!expanded}>{children}</div>
    </div>
  );
}

function VariableCategory({ category, variables, context }: {
  category: (typeof categories)[number];
  variables: readonly DebugVariable[];
  context: VariableContext;
}) {
  const controls = useId();
  const { expanded, toggle } = useVariableExpansion(context);
  return (
    <li className="problem-debug-variable__category">
      <Disclosure label={t(categoryLabels[category])} expanded={expanded} controls={controls} toggle={toggle} />
      <div id={controls} className="problem-debug-variable__branch" hidden={!expanded}>
        <VariableList variables={variables} context={{ ...context, canInspect: expanded && context.canInspect }} />
      </div>
    </li>
  );
}

interface VariableObservation {
  scope: string;
  revision: number;
  value: string;
  type: string;
  length?: number;
  previous?: { value: string; type: string; length?: number };
}

function VariableRow({ variable, displayName, context }: {
  variable: DebugVariable;
  displayName?: string;
  context: VariableContext;
}) {
  const { reference, attributesReference, value, type, length } = variable;
  const name = displayName ?? variable.name;
  const { scope, valueRevision } = context;
  const [observed, setObserved] = useState<VariableObservation>({ scope, revision: valueRevision, value, type, length });
  if (observed.scope !== scope || observed.revision !== valueRevision) {
    const comparable = observed.scope === scope && observed.revision + 1 === valueRevision;
    const previous = comparable && (observed.value !== value || observed.type !== type || observed.length !== length)
      ? { value: observed.value, type: observed.type, length: observed.length } : undefined;
    setObserved({ scope, revision: valueRevision, value, type, length, previous });
  }
  const previous = variable.previous ?? observed.previous;
  const typeDescription = previous?.type && previous.type !== type ? `${previous.type} → ${type || "?"}` : type;
  const change = previous && [
    `${name} = ${previous.value || '""'} → ${value || '""'}`, typeDescription,
    previous.length !== length ? `len() = ${previous.length ?? "?"} → ${length ?? "?"}` : undefined,
  ].filter(Boolean).join("\n");
  const childrenId = useId();
  const { expanded, toggle } = useVariableExpansion(context);
  const visible = reference != null && expanded;
  const canToggle = reference != null && context.canInspect;
  const toggleRef = useRef<HTMLButtonElement>(null);
  const canPlot = context.canInspect && isGraphContainer(variable);
  const openMenu = useEffectEvent((anchor: HTMLElement, x: number, y: number) => {
    context.openMenu({ target: context.target, anchor, x, y });
  });
  useLayoutEffect(() => {
    const anchor = toggleRef.current;
    if (!canPlot || !anchor) return;
    return registerShortcutScope(anchor, "navigation", {
      "navigation.openContextMenu": () => {
        const { left, bottom } = anchor.getBoundingClientRect();
        openMenu(anchor, left, bottom);
      },
    });
  }, [canPlot, reference != null]);

  return (
    <li className="problem-debug__variable">
      <div className="problem-debug-variable__row" data-expandable={canToggle || undefined}
        onContextMenu={canPlot ? (event) => {
          event.preventDefault();
          context.openMenu({ target: context.target, anchor: toggleRef.current ?? event.currentTarget,
            x: event.clientX, y: event.clientY });
        } : undefined}
        onClick={canToggle ? (event) => {
          const arrow = event.target instanceof Element && event.target.closest("button");
          if (event.detail > 0 && !arrow) {
            const selection = event.currentTarget.ownerDocument.getSelection();
            if (selection && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(event.currentTarget)) return;
          }
          toggle();
        } : undefined}>
        {reference != null ? (
          <button ref={toggleRef} type="button" className="problem-debug-variable__toggle" aria-haspopup={canPlot ? "menu" : undefined}
            aria-label={t("problemDebugToggleVariable", { name })}
            aria-expanded={visible} aria-controls={childrenId} aria-disabled={!canToggle || undefined}>
            <Icon name="chevronRight" size={13} />
          </button>
        ) : <span className="problem-debug-variable__indent" aria-hidden="true" />}
        <span className="problem-debug-variable__text" data-selectable data-variable-text data-variable-type={type || undefined}
          data-variable-change={change}>
          <span className="problem-debug-variable__preview">
            <span className="problem-debug-variable__name">{name}</span>
            {value.length > 0 && <><span className="problem-debug-variable__assignment">{" = "}</span>
              <span className="problem-debug-variable__value" data-kind={valueKind(type, value)}>{value}</span></>}
          </span>
        </span>
      </div>
      {reference != null && (
        <div id={childrenId} className="problem-debug-variable__branch" hidden={!visible}>
          <VariableChildren reference={reference} attributesReference={attributesReference} expanded={visible} context={context}
            length={length} previousLength={previous?.length} indexed={["list", "tuple", "deque", "set", "frozenset"].includes(type)} />
        </div>
      )}
    </li>
  );
}

function VariableChildren({ reference, attributesReference, expanded, context, grouped = true, indexed, length, previousLength }: {
  reference: number;
  attributesReference?: number;
  expanded: boolean;
  context: VariableContext;
  grouped?: boolean;
  indexed?: boolean;
  length?: number;
  previousLength?: number;
}) {
  const { revision, scope, canInspect, loadChildren } = context;
  const [branch, setBranch] = useState<VariableBranch>({ scope });
  if (branch.scope !== scope) setBranch({ scope });
  const result = branch.scope === scope ? branch.result : undefined;
  const children = result?.children;
  const current = result?.revision === revision && result.reference === reference && result.attributesReference === attributesReference;
  const failed = branch.error?.revision === revision && branch.error.reference === reference
    && branch.error.attributesReference === attributesReference;
  const fetchChildren = useEffectEvent(loadChildren);

  useEffect(() => {
    if (!expanded || !canInspect || current || failed) return;
    let active = true;
    const request = { revision, reference, attributesReference };
    queueMicrotask(async () => {
      if (!active) return;
      try {
        const [children, attributes] = await Promise.all([
          fetchChildren(reference), attributesReference == null ? [] : fetchChildren(attributesReference),
        ]);
        if (active) setBranch((previous) => previous.scope === scope
          ? { ...previous, result: { ...request, children, attributes }, error: undefined } : previous);
      } catch {
        if (active) setBranch((previous) => previous.scope === scope ? { ...previous, error: request } : previous);
      }
    });
    return () => { active = false; };
  }, [attributesReference, canInspect, current, expanded, failed, reference, revision, scope]);

  return (
    <div aria-busy={expanded && !current && !failed || undefined}>
      {result && <>
        <VariableList grouped variables={result.attributes}
          context={{ ...context, valueRevision: result.revision, canInspect: expanded && canInspect && current }} />
        <PagedVariableList key={scope} grouped={grouped} indexed={indexed} variables={result.children}
          context={{ ...context, valueRevision: result.revision, canInspect: expanded && canInspect && current }} />
        {length != null && <VariableList variables={[{
          name: "len()", value: String(length), type: "int",
          previous: previousLength != null && previousLength !== length ? { value: String(previousLength), type: "int" } : undefined,
        }]} context={context} />}
      </>}
      {!children && !failed && <p className="problem-debug-variable__status" role="status">{t("problemDebugInspecting")}</p>}
      {current && children?.length === 0 && length == null && result.attributes.length === 0
        && <p className="problem-debug-variable__status">{t("problemDebugVariableEmpty")}</p>}
      {failed && (
        <div className="problem-debug-variable__status">
          <p role="status">{t("problemDebugVariableLoadFailed")}</p>
          <RetryButton disabled={!canInspect} onRetry={() => setBranch((previous) => ({ ...previous, error: undefined }))} />
        </div>
      )}
    </div>
  );
}

interface VariableHover {
  anchor: HTMLElement;
  revision: number;
  scope: string;
  text: string;
}

function VariableTooltip({ hover, close, hold, dismissSoon }: {
  hover: VariableHover;
  close(): void;
  hold(): void;
  dismissSoon(): void;
}) {
  const tooltip = useRef<HTMLDivElement>(null);
  const hoverBridge = useRef<HTMLDivElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    const popup = tooltip.current;
    const bridge = hoverBridge.current;
    if (!popup || !bridge) return;
    const { anchor } = hover;
    const view = anchor.ownerDocument.documentElement;
    const rect = anchor.getBoundingClientRect();
    const inset = 8;
    const gap = 4;
    const below = view.clientHeight - rect.bottom - gap - inset;
    const above = rect.top - gap - inset;
    const preferBelow = below >= popup.offsetHeight || below >= above;
    popup.style.maxBlockSize = `${Math.max(0, preferBelow ? below : above)}px`;
    const left = Math.max(inset, Math.min(rect.left, view.clientWidth - popup.offsetWidth - inset));
    popup.style.left = `${left}px`;
    popup.style.top = `${preferBelow ? rect.bottom + gap : rect.top - gap - popup.offsetHeight}px`;
    popup.style.transformOrigin = preferBelow ? "left top" : "left bottom";

    const bridgeLeft = Math.max(0, Math.min(rect.left, left));
    const bridgeRight = Math.min(view.clientWidth, Math.max(rect.right, left + popup.offsetWidth));
    bridge.style.left = `${bridgeLeft}px`;
    bridge.style.top = `${preferBelow ? rect.bottom : rect.top - gap}px`;
    bridge.style.width = `${bridgeRight - bridgeLeft}px`;
    bridge.style.height = `${gap}px`;
    anchor.setAttribute("aria-describedby", id);
    return () => anchor.removeAttribute("aria-describedby");
  }, [hover, id]);

  useEffect(() => {
    const view = hover.anchor.ownerDocument.defaultView;
    if (!view) return;
    function closeOnScroll(event: Event) {
      if (!(event.target instanceof Node && tooltip.current?.contains(event.target))) close();
    }
    function closeOnEscape(event: KeyboardEvent) { if (event.key === "Escape") close(); }
    view.addEventListener("scroll", closeOnScroll, true);
    view.addEventListener("resize", close);
    view.addEventListener("keydown", closeOnEscape);
    return () => {
      view.removeEventListener("scroll", closeOnScroll, true);
      view.removeEventListener("resize", close);
      view.removeEventListener("keydown", closeOnEscape);
    };
  }, [hover, close]);

  return createPortal(
    <>
      <div ref={hoverBridge} className="problem-debug-variable-tooltip-bridge" aria-hidden="true"
        onPointerEnter={hold} onPointerLeave={dismissSoon} />
      <ScrollArea ref={tooltip} id={id} className="floating-surface problem-debug-variable-tooltip" orientation="vertical"
        role="tooltip" onPointerEnter={hold} onPointerLeave={dismissSoon}>
        <pre data-selectable>{hover.text}</pre>
      </ScrollArea>
    </>,
    hover.anchor.ownerDocument.body,
  );
}

export function ProblemDebugVariables({ state, busy }: { state: LocalDebug; busy?: boolean }) {
  const { variables, globalsReference, variableRevision: revision, loadVariableChildren: loadChildren } = state;
  const canInspect = canLoadDebugVariables(state);
  const scope = debugVariableScope(state);
  const globalScope = debugVariableScope(state, true);
  const controls = useId();
  const [expanded, setExpanded] = useState(true);
  const [localsOpen, setLocalsOpen] = useState(true);
  const [globalsOpen, setGlobalsOpen] = useState(false);
  const [collapsedAt, setCollapsedAt] = useState(0);
  const [hover, setHover] = useState<VariableHover>();
  const [menu, setMenu] = useState<VariableMenu>();
  const timer = useRef<number | undefined>(undefined);
  const hold = useCallback(() => window.clearTimeout(timer.current), []);
  const close = useCallback(() => { hold(); setHover(undefined); }, [hold]);
  const dismissSoon = useCallback(() => {
    hold();
    timer.current = window.setTimeout(close, 140);
  }, [close, hold]);
  useEffect(() => hold, [hold]);
  useEffect(() => { setMenu(undefined); }, [revision, scope, canInspect]);

  function startHover(event: PointerEvent<HTMLDivElement>) {
    if (menu || event.pointerType === "touch" || !(event.target instanceof HTMLElement)) return;
    const anchor = event.target.closest<HTMLElement>("[data-variable-text]");
    if (!anchor) return;
    if (hover?.anchor === anchor && hover.revision === revision && hover.scope === scope) {
      hold();
      return;
    }
    close();
    const value = anchor.textContent ?? "";
    const type = anchor.dataset.variableType;
    if (!anchor.dataset.variableChange && !type && !/[\r\n]/.test(value) && anchor.scrollWidth <= anchor.clientWidth) return;
    timer.current = window.setTimeout(() => {
      const rect = anchor.getBoundingClientRect();
      if (anchor.isConnected && rect.bottom > 0 && rect.top < anchor.ownerDocument.documentElement.clientHeight) {
        const text = anchor.dataset.variableChange ?? [anchor.textContent, anchor.dataset.variableType].filter(Boolean).join("\n");
        setHover({ anchor, revision, scope, text });
      }
    }, 300);
  }

  function endHover(event: PointerEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLElement && event.target.closest("[data-variable-text]")) dismissSoon();
  }

  const context: VariableContext = {
    revision, valueRevision: revision, scope, collapsedAt, canInspect: expanded && canInspect, loadChildren,
    target: { global: scope === globalScope, path: [] },
    openMenu(menu) { close(); setMenu(menu); },
  };

  function collapseAll() {
    close();
    setLocalsOpen(false);
    setGlobalsOpen(false);
    setCollapsedAt((previous) => previous + 1);
  }

  return (
    <SidebarPane className="problem-debug__variables" label={t("problemDebugVariables")} aria-busy={busy || undefined}
      expanded={expanded} onExpandedChange={open => { close(); setExpanded(open); }} actions={
        <button type="button" className="problem-debug-variable__collapse" title={t("problemDebugVariableCollapseAll")}
          aria-label={t("problemDebugVariableCollapseAll")} onClick={collapseAll}>
          <Icon name="collapseAll" size={14} />
        </button>
      }>
      <div className="problem-debug-variable__scopes" onPointerOver={startHover} onPointerOut={endHover}>
        <ScopeGroup label={t("problemDebugVariableLocals")} expanded={localsOpen} id={`${controls}-locals`}
          toggle={() => { close(); setLocalsOpen(!localsOpen); }}>
          {variables && <PagedVariableList key={scope} grouped variables={variables} context={{ ...context, canInspect: context.canInspect && localsOpen }} />}
          {variables?.length === 0 && <p className="problem-debug-variable__status">{t("problemDebugNoVariables")}</p>}
        </ScopeGroup>
        {globalsReference != null && (
          <ScopeGroup label={t("problemDebugVariableGlobals")} expanded={globalsOpen} id={`${controls}-globals`}
            toggle={() => { close(); setGlobalsOpen(!globalsOpen); }}>
            <VariableChildren grouped reference={globalsReference} expanded={globalsOpen}
              context={{ ...context, scope: globalScope, target: { global: true, path: [] } }} />
          </ScopeGroup>
        )}
      </div>
      {hover?.revision === revision && hover.scope === scope && hover.anchor.isConnected && (
        <VariableTooltip hover={hover} close={close} hold={hold} dismissSoon={dismissSoon} />
      )}
      {menu && canInspect && <ContextMenu x={menu.x} y={menu.y} anchor={menu.anchor} label={t("debugGraphInterpret")}
        entries={graphFormats.map(({ value, menuKey }) => ({
          id: value, label: t(menuKey),
          run: () => openWorkspaceTarget(graphWorkspaceTarget(menu.target.global ? globalScope : scope, menu.target, value),
            debugSourceTarget(state.problemId)),
        }))}
        onDismiss={(restore) => { if (restore) menu.anchor.focus(); setMenu(undefined); }} />}
    </SidebarPane>
  );
}
