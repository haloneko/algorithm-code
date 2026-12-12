import { memo, useEffect, useId, useMemo, useRef, useState, type PointerEvent } from "react";
import { t } from "../../../i18n";
import { Icon } from "../../../shared/Icon";
import { nodeRadius, routeEdges } from "./edges";
import type { GraphData } from "./graphData";
import { layoutGraph, type Point } from "./layout";

const initialView = { x: 0, y: 0, zoom: 1 };
type Camera = typeof initialView;

function zoomAt(view: Camera, factor: number, pivot: Point = view) {
  const zoom = Math.max(0.25, Math.min(12, view.zoom * factor));
  const ratio = 1 - view.zoom / zoom;
  return { x: view.x + (pivot.x - view.x) * ratio, y: view.y + (pivot.y - view.y) * ratio, zoom };
}

function bounds(points: Map<number, Point>, loops: boolean) {
  const xs = [...points.values()].map(({ x }) => x);
  const ys = [...points.values()].map(({ y }) => y);
  const top = Math.min(...ys) - (loops ? 34 : 0);
  return {
    x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (top + Math.max(...ys)) / 2,
    width: Math.max(410, Math.max(...xs) - Math.min(...xs) + 100),
    height: Math.max(250, Math.max(...ys) - top + 100),
  };
}

interface Drag {
  id?: number;
  scale: number;
  start: Point;
  origin: Point;
}

export const GraphCanvas = memo(function GraphCanvas({ graph }: { graph: GraphData }) {
  const svg = useRef<SVGSVGElement>(null);
  const arrow = useId();
  const drag = useRef<Drag | null>(null);
  const [focus, setFocus] = useState<number>();
  // Keep node positions and the camera stable across steps with the same vertices.
  const [layout, setLayout] = useState(() => layoutGraph(graph));
  const [moved, setMoved] = useState<Map<number, Point>>();
  const positions = moved ?? layout;
  const edges = useMemo(() => routeEdges(graph.edges, positions), [graph, positions]);
  const [view, setView] = useState(initialView);
  const box = bounds(layout, graph.edges.some(({ from, to }) => from === to));
  const width = box.width / view.zoom;
  const height = box.height / view.zoom;
  const title = t("debugGraphSummary", { nodes: graph.nodes.length, edges: edges.length });
  const neighbors = new Set<number>();
  let incoming = 0, outgoing = 0;
  if (focus !== undefined) {
    for (const { from, to } of graph.edges) {
      if (from === focus) { neighbors.add(to); outgoing++; }
      if (to === focus) { neighbors.add(from); incoming++; }
    }
  }

  useEffect(() => {
    const canvas = svg.current!;
    function zoom(event: WheelEvent) {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const scale = canvas.getScreenCTM()?.a ?? 1;
      const dx = (event.clientX - rect.left - rect.width / 2) / scale;
      const dy = (event.clientY - rect.top - rect.height / 2) / scale;
      setView((v) => zoomAt(v, Math.exp(-event.deltaY * 0.0015), { x: v.x + dx, y: v.y + dy }));
    }
    canvas.addEventListener("wheel", zoom, { passive: false });
    return () => canvas.removeEventListener("wheel", zoom);
  }, []);

  function start(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    const canvas = event.currentTarget;
    const node = (event.target as Element).closest("[data-vertex]");
    const id = node ? Number(node.getAttribute("data-vertex")) : undefined;
    drag.current = {
      id, scale: canvas.getScreenCTM()?.a ?? 1, start: { x: event.clientX, y: event.clientY },
      origin: id === undefined ? view : positions.get(id)!,
    };
    canvas.setPointerCapture(event.pointerId);
    canvas.focus({ preventScroll: true });
    setFocus(id);
  }

  function move(event: PointerEvent<SVGSVGElement>) {
    if (!drag.current) return;
    const { start, origin, scale, id } = drag.current;
    const dx = (event.clientX - start.x) / scale;
    const dy = (event.clientY - start.y) / scale;
    if (id === undefined) setView({ ...view, x: origin.x - dx, y: origin.y - dy });
    else setMoved(new Map(positions).set(id, { x: origin.x + dx, y: origin.y + dy }));
  }

  function reset() {
    setView(initialView);
    setMoved(undefined);
    setLayout(layoutGraph(graph));
    setFocus(undefined);
  }

  const dense = edges.length > 200;
  return (
    <>
      <svg ref={svg} className="variable-graph__canvas" role="group" aria-label={title} tabIndex={0}
        viewBox={`${box.x + view.x - width / 2} ${box.y + view.y - height / 2} ${width} ${height}`}
        onPointerDown={start} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}
        onPointerLeave={() => { if (!drag.current) setFocus(undefined); }}>
        <defs>
          <marker id={arrow} viewBox="0 0 8 8" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse"
            refX="8" refY="4" orient="auto">
            <path d="M0 0 L8 4 L0 8 L1.6 4Z" fill="var(--accent-color)" />
          </marker>
        </defs>
        <g className="variable-graph__edges" markerEnd={graph.directed ? `url(#${arrow})` : undefined}>
          {edges.map(({ path, edge }, i) => {
            const active = focus === edge.from || focus === edge.to;
            return <path key={i} d={path} data-active={active || undefined}
              opacity={active ? 1 : focus !== undefined ? 0.12 : dense ? 0.28 : 0.9} />;
          })}
        </g>
        {graph.weighted && <g className="variable-graph__weights">
          {edges.map(({ edge, x, y }, i) => {
            const active = focus === edge.from || focus === edge.to;
            if (!active && (dense || focus !== undefined)) return null;
            return <text key={i} x={x} y={y}>{edge.weight}</text>;
          })}
        </g>}
        {graph.nodes.map((id) => {
          const { x, y } = positions.get(id)!;
          return <g key={id} data-vertex={id} transform={`translate(${x} ${y})`}
            data-state={focus === id ? "active" : neighbors.has(id) ? "neighbor" : undefined}
            tabIndex={0} role="img" aria-label={t("debugGraphVertex", { id })}
            onPointerEnter={() => { if (!drag.current) setFocus(id); }}
            onPointerLeave={() => { if (!drag.current) setFocus(undefined); }}
            onFocus={() => setFocus(id)} onBlur={() => setFocus(undefined)}>
            <circle r={nodeRadius} />
            <text textLength={String(id).length > 3 ? 28 : undefined} lengthAdjust="spacingAndGlyphs">{id}</text>
          </g>;
        })}
      </svg>
      <footer>
        <div className="variable-graph__details">
          <strong>{focus === undefined ? t(graph.directed ? "debugGraphDirected" : "debugGraphUndirected")
            : t("debugGraphVertex", { id: focus })}</strong>
          <span>{focus === undefined ? title : graph.directed ? t("debugGraphDegrees", { incoming, outgoing })
            : t("debugGraphDegree", { degree: incoming + outgoing })}</span>
        </div>
        <button className="ui-icon-button" type="button" aria-label={t("debugGraphZoomOut")} title={t("debugGraphZoomOut")}
          disabled={view.zoom <= 0.25} onClick={() => setView(zoomAt(view, 0.8))}>−</button>
        <button className="variable-graph__reset" type="button" aria-label={t("debugGraphReset")} title={t("debugGraphReset")}
          onClick={reset}>{Math.round(view.zoom * 100)}%</button>
        <button className="ui-icon-button" type="button" aria-label={t("debugGraphZoomIn")} title={t("debugGraphZoomIn")}
          disabled={view.zoom >= 12} onClick={() => setView(zoomAt(view, 1.25))}><Icon name="plus" size={15} /></button>
      </footer>
    </>
  );
});
