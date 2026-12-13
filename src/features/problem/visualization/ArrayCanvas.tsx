import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { t, type MessageKey } from "../../../i18n";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import type { ResolveScope } from "../debugScopes";
import { arrayBounds, arrayEntries, visibleRange } from "./arrayModel";
import { bindingName, stateLabel, stateTextColor, type ArrayOptions, type PointerVariable, type VertexStates } from "./graphOptions";
import "./array-canvas.css";

interface Marker { key: string; name: string; color: string; vertex: number }
interface Props {
  cells: string[];
  options: ArrayOptions;
  variables: PointerVariable[];
  resolveScope?: ResolveScope;
  pointers: Marker[];
  auxiliary?: string[];
  auxiliaryError?: MessageKey;
  states?: VertexStates;
  stateColors: ReadonlyMap<number, string>;
  showStateValues: boolean;
}

function Strip({ total, focus, stride, render, markers = [] }: {
  total: number; focus?: number; stride: number; render(index: number): ReactNode; markers?: Marker[];
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ width: 0, offset: 0 });
  useLayoutEffect(() => {
    const el = viewport.current!;
    const measure = () => setView({ width: el.clientWidth, offset: el.scrollLeft });
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY) return;
      const before = el.scrollLeft;
      el.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : 1);
      if (el.scrollLeft !== before) event.preventDefault();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("scroll", measure);
    measure();
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
      el.removeEventListener("wheel", wheel);
    };
  }, []);
  useLayoutEffect(() => {
    const el = viewport.current!;
    if (focus == null || !el.clientWidth) return;
    const x = focus * stride;
    if (x < el.scrollLeft || x + stride > el.scrollLeft + el.clientWidth) {
      el.scrollLeft = Math.max(0, x - (el.clientWidth - stride) / 2);
    }
  }, [focus, stride, view.width]);
  const indices = visibleRange(total, view.width, view.offset, stride);
  return <ScrollArea className="array-strip" orientation="horizontal" viewportRef={viewport}>
    <div className="array-track" style={{ width: total * stride, height: 96 + markers.length * 22 }}>
      {indices.map(i => <div key={i} className="array-slot" style={{ left: i * stride, width: stride }}>
        {render(i)}
      </div>)}
      {markers.map(({ key, name, vertex, color }, i) =>
        <span className="array-marker" key={key} title={name + " = " + vertex}
          style={{ left: vertex * stride, color, top: 78 + i * 22, width: stride }}>
          <b>↑</b> {name}
        </span>)}
    </div>
  </ScrollArea>;
}

export function ArrayCanvas({ cells, options, variables, resolveScope, pointers, auxiliary, auxiliaryError,
  states, stateColors, showStateValues }: Props) {
  const { window, length } = arrayBounds(cells.length, options, variables, resolveScope);
  const count = options.length ? length : auxiliary?.length;
  const valid = auxiliary && count != null && count >= 0 && count <= auxiliary.length;
  const stack = useMemo(() => valid ? arrayEntries(auxiliary, cells, options.indices, count) : undefined,
    [valid, auxiliary, cells, options.indices, count]);
  const queue = options.structure === "queue";
  const top = stack?.entries.at(-1);
  const [stride, setStride] = useState(64);
  const focus = window ? Math.min(cells.length - 1, Math.max(0, window.right ? window.end - 1 : window.first))
    : pointers[0]?.vertex ?? top?.index;
  const active = (i: number) => window && i >= window.first && i < window.end;
  const extent = window ? Math.max(0, Math.min(cells.length, window.end) - Math.max(0, window.first)) : 0;
  const invalidCount = useMemo(() => stack?.entries.filter(entry => entry.value === undefined).length, [stack]);
  return <>
    <ScrollArea className="array-view" orientation="vertical">
      <div className="array-content">
        <section>
          <div className="array-caption">
            <strong>{t("debugArray")}</strong><code>n = {cells.length}</code>
            {window && <span className="array-window">
              {t("debugArrayWindow")} <code>[{window.first}, {window.last}{options.exclusive ? ")" : "]"}</code>
              {" · "}{t("debugArraySize", { count: extent })}
            </span>}
            {!window && (options.left || options.right) &&
              <span role="status">{t("debugArrayWindow")} · {t("debugGraphUnavailable")}</span>}
          </div>
          {cells.length === 0 ? <p>{t("debugArrayEmpty")}</p> :
            <Strip total={cells.length} stride={stride} markers={pointers} focus={focus} render={i => {
              const state = states?.values.get(i);
              const color = state == null ? undefined : stateColors.get(state);
              const label = state != null && states ? stateLabel(state, states.boolean) : undefined;
              const ends = [window?.first === i && window.left, window?.last === i && window.right].filter(Boolean).join(" · ");
              return <>
                <code className="array-index" title={ends}>{i}{ends && <b> {ends}</b>}</code>
                <div className="array-cell" data-window={active(i) || undefined} data-member={stack?.members.has(i) || undefined}
                  data-top={top?.index === i || undefined} title={"[" + i + "] = " + cells[i] + (label ? " · " + label : "")}
                  style={color ? { background: color, color: stateTextColor(color) } : undefined}>
                  <code>{cells[i]}</code>
                  {showStateValues && label && <small>{label}</small>}
                </div>
              </>;
            }} />}
        </section>
        {options.auxiliary && <section>
          <div className="array-caption">
            <strong>{t(queue ? "debugArrayQueue" : "debugArrayStack")}</strong>
            <code>{bindingName(options.auxiliary)}{stack && " · " + stack.entries.length}</code>
            {options.indices && <span className="array-key">{t("debugArrayIndices")}</span>}
          </div>
          {auxiliaryError ? <p role="status">{t(auxiliaryError)}</p> :
            auxiliary && !stack ? <p role="status">{t(options.length && length == null ? "debugGraphUnavailable" : "debugArrayBadLength")}</p> :
            stack && (stack.entries.length === 0 ? <p>{t("debugArrayEmpty")}</p> :
              <Strip total={stack.entries.length} stride={stride} focus={stack.entries.length - 1} render={i => {
                const entry = stack.entries[i];
                const last = i === stack.entries.length - 1;
                const end = [queue && i === 0 && t("debugArrayFront"), last && t(queue ? "debugArrayBack" : "debugArrayTop")]
                  .filter(Boolean).join(" · ");
                return <>
                  <code className="array-index">{options.indices ? "[" + entry.raw + "]" : i}</code>
                  <div className="array-cell" data-top={last || undefined} data-invalid={entry.value === undefined || undefined}
                    title={entry.value ?? t("debugArrayOutside", { id: entry.raw })}><code>{entry.value ?? "—"}</code></div>
                  <div className="array-end" title={end}>{end}</div>
                </>;
              }} />)}
          {!!invalidCount && <p role="status">{t("debugArrayInvalidIndices", { count: invalidCount })}</p>}
        </section>}
      </div>
    </ScrollArea>
    <footer>
      <div className="variable-graph__details">
        {pointers.map(p => <code key={p.key} style={{ color: p.color }}>{p.name} = {p.vertex}</code>)}
      </div>
      <button className="ui-icon-button" aria-label={t("debugGraphZoomOut")} disabled={stride <= 40}
        onClick={() => setStride(stride - 8)}>−</button>
      <button className="variable-graph__reset" title={t("debugGraphReset")} onClick={() => setStride(64)}>
        {Math.round(stride / 64 * 100)}%
      </button>
      <button className="ui-icon-button" aria-label={t("debugGraphZoomIn")} disabled={stride >= 160}
        onClick={() => setStride(stride + 8)}>+</button>
    </footer>
  </>;
}
