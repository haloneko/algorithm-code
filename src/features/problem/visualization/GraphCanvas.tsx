import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { t } from "../../../i18n";
import { Icon } from "../../../shared/Icon";
import { nodeRadius, routeEdges } from "./edges";
import type { GraphData } from "./graphData";
import { badgeOffset, interpolatePointer, placePointers, spaceVertices,
  type GraphPointer, type Marker, type PointerPose } from "./graphGeometry";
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
  const left = Math.min(...xs), right = Math.max(...xs);
  const top = Math.min(...ys), bottom = Math.max(...ys);
  const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const padding = loops ? 34 : 0;
  return {
    center, x: center.x, y: center.y - padding / 2,
    width: Math.max(410, right - left + 100),
    height: Math.max(250, bottom - top + padding + 100),
  };
}

function fitView(points: Map<number, Point>, loops: boolean, spacing: number) {
  if (spacing <= 1) return initialView;
  const base = bounds(points, loops);
  const enlarged = bounds(spaceVertices(points, base.center, spacing), loops);
  return { ...initialView, zoom: Math.min(1, base.width / enlarged.width, base.height / enlarged.height) };
}

interface Drag {
  id?: number;
  scale: number;
  start: Point;
  origin: Point;
}

interface GraphCanvasProps {
  graph: GraphData;
  spacing?: number;
  pointers?: readonly GraphPointer[];
  colors?: ReadonlyMap<string, string>;
}

function PointerMarker({ marker, node }: { marker: Marker; node: Point }) {
  const { pointer: { name, vertex, color }, angle, label, width, height } = marker;
  const arrow = useRef<SVGPathElement>(null);
  const badge = useRef<SVGGElement>(null);
  const displayed = useRef<PointerPose>(undefined);
  const description = `${name} → ${vertex}`;

  // Only these two transforms move. Keep the last painted pose when another
  // step arrives before the current animation has finished.
  useLayoutEffect(() => {
    const from = displayed.current;
    const to = { x: node.x, y: node.y, angle, vertex };
    function draw(pose: PointerPose) {
      displayed.current = pose;
      const offset = badgeOffset(pose.angle, width, height);
      arrow.current!.setAttribute("transform", `translate(${pose.x} ${pose.y}) rotate(${pose.angle})`);
      badge.current!.setAttribute("transform", `translate(${pose.x + offset.x} ${pose.y + offset.y})`);
    }
    if (!from || from.vertex === vertex || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      draw(to);
      return;
    }
    const start = performance.now();
    let frame: number;
    const tick = (now: number) => {
      const progress = Math.max(0, (now - start) / 165);
      draw(interpolatePointer(from, to, progress));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [vertex, node.x, node.y, angle, width, height]);

  return (
    <g role="img" aria-label={description} style={{ color }}>
      <title>{description}</title>
      <path ref={arrow} d="M20 0 L29 -5 V-1.5 H41 V1.5 H29 V5 Z" />
      <g ref={badge}>
        <rect x={-width / 2} y={-height / 2} width={width} height={height} rx={5} />
        <text>{label}</text>
      </g>
    </g>
  );
}

export const GraphCanvas = memo(function GraphCanvas({ graph, spacing = 1, pointers = [], colors }: GraphCanvasProps) {
  const svg = useRef<SVGSVGElement>(null);
  const arrow = useId();
  const markers = useMemo(() => {
    const ids = new Map<string, string>();
    if (graph.directed) {
      ids.set("var(--accent-color)", arrow);
      for (const color of colors?.values() ?? []) {
        if (!ids.has(color)) ids.set(color, arrow + "-" + ids.size);
      }
    }
    return ids;
  }, [arrow, graph.directed, colors]);
  const drag = useRef<Drag | null>(null);
  const [focus, setFocus] = useState<number>();
  // Keep node positions and the camera stable across steps with the same vertices.
  const [layout, setLayout] = useState(() => layoutGraph(graph));
  const [moved, setMoved] = useState<Map<number, Point>>();
  const loops = graph.edges.some(({ from, to }) => from === to);
  const box = useMemo(() => bounds(layout, loops), [layout, loops]);
  const positions = useMemo(() => spaceVertices(moved ?? layout, box.center, spacing), [layout, moved, box, spacing]);
  const edges = useMemo(() => routeEdges(graph.edges, positions), [graph, positions]);
  // Leave room for the outer vertices when spacing increases, unless the user
  // has explicitly chosen a camera by panning or zooming.
  const fitted = useMemo(() => fitView(layout, loops, spacing), [layout, loops, spacing]);
  const [camera, setView] = useState<Camera>();
  const view = camera ?? fitted;
  const width = box.width / view.zoom;
  const height = box.height / view.zoom;
  const viewport = { x: box.x + view.x, y: box.y + view.y, width, height };
  const previousLabels = useRef<Marker[]>([]);
  const labels = placePointers(pointers, positions, viewport, edges, previousLabels.current);
  useLayoutEffect(() => { previousLabels.current = labels; }, [labels]);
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
      setView((current) => {
        const v = current ?? fitted;
        return zoomAt(v, Math.exp(-event.deltaY * 0.0015), { x: v.x + dx, y: v.y + dy });
      });
    }
    canvas.addEventListener("wheel", zoom, { passive: false });
    return () => canvas.removeEventListener("wheel", zoom);
  }, [fitted]);

  function start(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    const canvas = event.currentTarget;
    const node = (event.target as Element).closest("[data-vertex]");
    const id = node ? Number(node.getAttribute("data-vertex")) : undefined;
    drag.current = {
      id, scale: canvas.getScreenCTM()?.a ?? 1, start: { x: event.clientX, y: event.clientY },
      origin: id === undefined ? view : (moved ?? layout).get(id)!,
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
    else setMoved(new Map(moved ?? layout).set(id, { x: origin.x + dx / spacing, y: origin.y + dy / spacing }));
  }

  function reset() {
    const next = layoutGraph(graph);
    setView(undefined);
    setMoved(undefined);
    setLayout(next);
    setFocus(undefined);
  }

  const dense = edges.length > 200;
  const colorLabel = t("debugGraphColor");
  return (
    <>
      <svg ref={svg} className="variable-graph__canvas" role="group" aria-label={title} tabIndex={0}
        viewBox={`${viewport.x - width / 2} ${viewport.y - height / 2} ${width} ${height}`}
        onPointerDown={start} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}
        onPointerLeave={() => { if (!drag.current) setFocus(undefined); }}>
        <defs>
          {Array.from(markers, ([color, id]) => (
            <marker key={id} id={id} viewBox="0 0 8 8" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse"
              refX="8" refY="4" orient="auto">
              <path d="M0 0 L8 4 L0 8 L1.6 4Z" fill={color} />
            </marker>
          ))}
        </defs>
        <g className="variable-graph__edges" markerEnd={graph.directed ? `url(#${arrow})` : undefined}>
          {edges.map(({ path, edge }, i) => {
            const active = focus === edge.from || focus === edge.to;
            const color = edge.color === undefined ? undefined : colors?.get(edge.color);
            return <path key={i} d={path} data-active={active || undefined} style={color ? { stroke: color } : undefined}
              markerEnd={graph.directed && color ? `url(#${markers.get(color)})` : undefined}
              opacity={active ? 1 : focus !== undefined ? 0.12 : dense ? 0.28 : 0.9}>
              {edge.color !== undefined && <title>{edge.from} {graph.directed ? "→" : "—"} {edge.to} · {colorLabel} {edge.color}</title>}
            </path>;
          })}
        </g>
        {graph.weighted && <g className="variable-graph__weights">
          {edges.map(({ edge, x, y }, i) => {
            const active = focus === edge.from || focus === edge.to;
            if (!active && (dense || focus !== undefined)) return null;
            return <text key={i} x={x} y={y}>{edge.weight}</text>;
          })}
        </g>}
        {labels.length > 0 && <g className="variable-graph__pointers">
          {labels.map((marker) => <PointerMarker key={marker.pointer.key ?? marker.pointer.name}
            marker={marker} node={positions.get(marker.pointer.vertex)!} />)}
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
