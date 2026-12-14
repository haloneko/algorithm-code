import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { t, type MessageKey } from "../../../i18n";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import type { ResolveScope } from "../debugScopes";
import { visibleRange } from "./arrayModel";
import { bindingName, boundVariable, stateLabel, stateTextColor,
  type GridOptions, type PointerVariable, type VertexStates } from "./graphOptions";
import { gridStats, heatLevel, type Point } from "./gridModel";
import "./grid-canvas.css";

interface Props {
  grid: string[][];
  previous?: string[][];
  options: GridOptions;
  variables: PointerVariable[];
  resolveScope?: ResolveScope;
  states?: VertexStates;
  priorStates?: VertexStates;
  stateError?: MessageKey;
  stateColors: ReadonlyMap<number, string>;
  showStateValues: boolean;
  path?: Point[];
  pathError?: MessageKey;
}

const gutter = 42;
const head = 30;
const initialSize = 48;

function reveal(start: number, index: number | undefined, size: number, span: number) {
  if (index == null || span <= 0) return start;
  const pos = index * size;
  return pos < start || pos + size > start + span ? Math.max(0, pos - (span - size) / 2) : start;
}

export function GridCanvas({ grid, previous, options, variables, resolveScope, states, priorStates, stateError, stateColors,
  showStateValues, path, pathError }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(initialSize);
  const [view, setView] = useState({ width: 0, height: 0, x: 0, y: 0 });
  const [hover, setHover] = useState<Point>();
  const { min, max, columns, count } = useMemo(() => gridStats(grid), [grid]);
  const previousColumns = useMemo(() => previous?.reduce((n, cells) => Math.max(n, cells.length), 0), [previous]);
  const row = options.row && boundVariable(options.row, variables, resolveScope)?.vertex;
  const column = options.column && boundVariable(options.column, variables, resolveScope)?.vertex;
  const missing = (options.row && row == null) || (options.column && column == null);
  const outside = (row != null && !grid[row]) ||
    (column != null && (column < 0 || column >= (row == null ? columns : grid[row]?.length)));
  const focusRow = missing || outside ? undefined : row;
  const focusColumn = missing || outside ? undefined : column;
  const heat = options.heat && min <= max;
  const trail = useMemo(() => path?.map(p => (p.column + 0.5) + "," + (p.row + 0.5)).join(" "), [path]);
  const last = path?.at(-1);

  useLayoutEffect(() => {
    const el = ref.current!;
    function measure() {
      setView({ width: el.clientWidth, height: el.clientHeight, x: el.scrollLeft, y: el.scrollTop });
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const scroll = () => { setHover(undefined); measure(); };
    el.addEventListener("scroll", scroll);
    measure();
    return () => { observer.disconnect(); el.removeEventListener("scroll", scroll); };
  }, []);

  useLayoutEffect(() => {
    const el = ref.current!;
    el.scrollLeft = reveal(el.scrollLeft, focusColumn, size, el.clientWidth - gutter);
    el.scrollTop = reveal(el.scrollTop, focusRow, size, el.clientHeight - head);
  }, [focusRow, focusColumn, size, view.width, view.height]);

  const visibleRows = visibleRange(grid.length, view.height, view.y, size);
  const visibleColumns = visibleRange(columns, view.width, view.x, size);
  const left = (c: number) => gutter + c * size;
  const top = (r: number) => head + r * size;

  function detail(r: number, c: number) {
    const old = options.changes ? previous?.[r]?.[c] : undefined;
    const value = grid[r]?.[c];
    const code = states?.values.get(r * columns + c);
    const label = code != null && states ? stateLabel(code, states.boolean) : undefined;
    const oldCode = options.changes && previousColumns ? priorStates?.values.get(r * previousColumns + c) : undefined;
    const valueChanged = old !== undefined && value !== old;
    const stateChanged = oldCode != null && code != null && oldCode !== code;
    const before = stateChanged ? stateLabel(oldCode, !!priorStates?.boolean) + " → " : "";
    const changed = valueChanged || stateChanged;
    const text = "[" + r + "][" + c + "] = " + (valueChanged ? old + " → " : "") + value +
      (options.vis && label != null ? " · " + bindingName(options.vis) + " = " + before + label : "");
    return { changed, text, value, label, color: code == null ? undefined : stateColors.get(code) };
  }

  function cell(r: number, c: number) {
    if (c >= grid[r].length) return null;
    const { value, text, color, label, changed } = detail(r, c);
    const level = heat ? heatLevel(value, min, max) : undefined;
    const background = color ?? (level != null ?
      `color-mix(in srgb, var(--workbench-accent) ${8 + level * 48}%, var(--graph-surface))` : undefined);
    return <div key={r + ":" + c} className="grid-cell" title={text}
      data-changed={changed || undefined} data-axis={r === focusRow || c === focusColumn || undefined}
      data-current={(r === focusRow && c === focusColumn) || undefined}
      onMouseEnter={() => setHover({ row: r, column: c })}
      style={{ left: left(c), top: top(r), width: size - 3, height: size - 3,
        background, color: color && stateTextColor(color) }}>
      <span>{value}</span>
      {showStateValues && label != null && <small>{label}</small>}
    </div>;
  }

  const selected = hover && grid[hover.row]?.[hover.column] != null ? hover :
    focusRow != null && focusColumn != null ? { row: focusRow, column: focusColumn } : undefined;
  const info = selected && detail(selected.row, selected.column).text;
  const cursor = [[options.row, row], [options.column, column]] as const;
  return <>
    <div className="grid-view">
      <div className="grid-summary">
        <strong>{grid.length} × {columns}</strong>
        {cursor.map(([binding, value], i) => binding &&
          <code key={i} data-warning={missing || outside || undefined}>{bindingName(binding)} = {value ?? "?"}</code>)}
        {heat && <span className="grid-scale">{min}<i />{max}</span>}
        {options.path && path && <code className="grid-trail-key">{bindingName(options.path)} · {path.length}</code>}
        {stateError && <span role="status">{t(stateError)}</span>}
        {pathError && <span role="status">{t(pathError)}</span>}
      </div>
      <ScrollArea viewportRef={ref} className="grid-scroll" onMouseLeave={() => setHover(undefined)}>
        {!count ? <p>{t("debugArrayEmpty")}</p> :
          <div className="grid-board" style={{ width: left(columns), height: top(grid.length), fontSize: Math.min(15, size * 0.34) }}>
            {visibleRows.map(r => visibleColumns.map(c => cell(r, c)))}
            {trail && last && <svg className="grid-trail" aria-hidden="true"
              style={{ left: view.x + gutter, top: view.y + head }}
              width={Math.max(0, Math.min(columns * size, view.width - gutter))}
              height={Math.max(0, Math.min(grid.length * size, view.height - head))}>
              <g transform={`translate(${-view.x - 1.5} ${-view.y - 1.5}) scale(${size})`}>
                <polyline points={trail} />
                <circle cx={last.column + 0.5} cy={last.row + 0.5} r=".12" />
              </g>
            </svg>}
            {visibleRows.map(r => <div key={"r" + r} className="grid-axis" data-active={r === focusRow || undefined}
              style={{ left: view.x, top: top(r), height: size, width: gutter }}>{r}</div>)}
            {visibleColumns.map(c => <div key={"c" + c} className="grid-axis" data-active={c === focusColumn || undefined}
              style={{ left: left(c), top: view.y, width: size, height: head }}>{c}</div>)}
            <div className="grid-axis" style={{ left: view.x, top: view.y, width: gutter, height: head }} />
          </div>}
      </ScrollArea>
    </div>
    <footer>
      <div className="variable-graph__details"><code title={info}>{info}</code></div>
      <button className="ui-icon-button" aria-label={t("debugGraphZoomOut")} disabled={size <= 32}
        onClick={() => setSize(size - 8)}>−</button>
      <button className="variable-graph__reset" title={t("debugGraphReset")} onClick={() => setSize(initialSize)}>
        {Math.round(size / initialSize * 100)}%
      </button>
      <button className="ui-icon-button" aria-label={t("debugGraphZoomIn")} disabled={size >= 128}
        onClick={() => setSize(size + 8)}>+</button>
    </footer>
  </>;
}
