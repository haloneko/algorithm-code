import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { locale, t } from "../../../i18n";
import { Icon } from "../../../shared/Icon";
import { arrowSize, nodeRadius, routeEdges } from "./edges";
import type { GraphData } from "./graphData";
import { stateLabel, stateTextColor, type VertexStates } from "./graphOptions";
import { badgeOffset, interpolatePointer, placePointers, spaceVertices,
  type GraphPointer, type Marker, type PointerPose } from "./graphGeometry";
import { prepareLayout, pointBounds, type Point } from "./layout";

const initialView = { x: 0, y: 0, zoom: 1 };
type Camera = typeof initialView;

function zoomAt(view: Camera, factor: number, maxZoom: number, pivot: Point = view) {
  const zoom = Math.max(0.25, Math.min(maxZoom, view.zoom * factor));
  const ratio = 1 - view.zoom / zoom;
  return { x: view.x + (pivot.x - view.x) * ratio, y: view.y + (pivot.y - view.y) * ratio, zoom };
}

function bounds(points: Map<number, Point>, loops: boolean, spacing: number) {
  const { left, right, top, bottom } = pointBounds(points);
  const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const padding = loops ? 34 : 0;
  const width = Math.max(410, right - left + 100);
  const height = Math.max(250, bottom - top + padding + 100);
  return {
    center, x: center.x, y: center.y - padding / 2, width, height,
    fit: Math.min(1, width / ((right - left) * spacing + 100), height / ((bottom - top) * spacing + padding + 100)),
    // Allow zooming down to a handful of vertices even on a very long tree.
    maxZoom: Math.max(12, width / 180, height / 120),
  };
}

interface Drag {
  id?: number;
  scale: number;
  start: Point;
  origin: Point;
}

interface GraphCanvasProps {
  graph: GraphData;
  states?: VertexStates;
  stateName?: string;
  showStateValues?: boolean;
  stateColors?: ReadonlyMap<number, string>;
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

export const GraphCanvas = memo(function GraphCanvas({ graph, spacing = 1, pointers = [], colors,
  states, stateName, stateColors, showStateValues = false }: GraphCanvasProps) {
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
  const [layout, setLayout] = useState(() => prepareLayout(graph));
  const [moved, setMoved] = useState<Map<number, Point>>();
  const loops = useMemo(() => graph.edges.some(({ from, to }) => from === to), [graph.edges]);
  const box = useMemo(() => bounds(layout.points, loops, spacing), [layout, loops, spacing]);
  const points = useMemo(() => layout.atSpacing(spacing), [layout, spacing]);
  const positions = useMemo(() => spaceVertices(points, box.center, spacing, moved), [points, moved, box, spacing]);
  const edges = useMemo(() => routeEdges(graph.edges, positions, spacing < 0.65 ? box.center : undefined, graph.directed),
    [graph.edges, graph.directed, positions, box, spacing]);
  // Leave room for the outer vertices when spacing increases, unless the user
  // has explicitly chosen a camera by panning or zooming.
  const fitted = useMemo(() => ({ ...initialView, zoom: box.fit }), [box.fit]);
  const [camera, setView] = useState<Camera>();
  const view = camera ?? fitted;
  const width = box.width / view.zoom;
  const height = box.height / view.zoom;
  const viewport = { x: box.x + view.x, y: box.y + view.y, width, height };
  const previousLabels = useRef<Marker[]>([]);
  const labels = placePointers(pointers, positions, viewport, edges, previousLabels.current);
  useLayoutEffect(() => { previousLabels.current = labels; }, [labels]);
  const title = t("debugGraphSummary", { nodes: graph.nodes.length, edges: edges.length });
  const { neighbors, incoming, outgoing } = useMemo(() => {
    const neighbors = new Set<number>();
    let incoming = 0, outgoing = 0;
    if (focus !== undefined) {
      for (const { from, to } of graph.edges) {
        if (from === focus) { neighbors.add(to); outgoing++; }
        if (to === focus) { neighbors.add(from); incoming++; }
      }
    }
    return { neighbors, incoming, outgoing };
  }, [focus, graph.edges]);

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
        return zoomAt(v, Math.exp(-event.deltaY * 0.0015), box.maxZoom, { x: v.x + dx, y: v.y + dy });
      });
    }
    canvas.addEventListener("wheel", zoom, { passive: false });
    return () => canvas.removeEventListener("wheel", zoom);
  }, [fitted, box.maxZoom]);

  function start(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    const canvas = event.currentTarget;
    const node = (event.target as Element).closest("[data-vertex]");
    const id = node ? Number(node.getAttribute("data-vertex")) : undefined;
    drag.current = {
      id, scale: canvas.getScreenCTM()?.a ?? 1, start: { x: event.clientX, y: event.clientY },
      origin: id === undefined ? view : moved?.get(id) ?? points.get(id)!,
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
    else setMoved(new Map(moved).set(id, { x: origin.x + dx / spacing, y: origin.y + dy / spacing }));
  }

  function reset() {
    const next = prepareLayout(graph);
    setView(undefined);
    setMoved(undefined);
    setLayout(next);
    setFocus(undefined);
  }

  // Pan and zoom only change the viewBox and pointer placement. Reuse the
  // complete SVG layers instead of reconciling every node and edge per tick.
  const dense = edges.length > 200;
  const colorLabel = t("debugGraphColor");
  const edgeLayer = useMemo(() => (
    <>
      <defs>
        {Array.from(markers, ([color, id]) => (
          <marker key={id} id={id} viewBox="0 0 8 8" markerWidth={arrowSize} markerHeight={arrowSize} markerUnits="userSpaceOnUse"
            refX="4" refY="4" orient="auto">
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
      {graph.weighted && (!dense || focus !== undefined) && <g className="variable-graph__weights">
        {edges.map(({ edge, x, y }, i) => {
          const active = focus === edge.from || focus === edge.to;
          if (!active && (dense || focus !== undefined)) return null;
          return <text key={i} x={x} y={y}>{edge.weight}</text>;
        })}
      </g>}
    </>
  ), [markers, graph.directed, graph.weighted, arrow, edges, focus, colors, dense, colorLabel]);
  const stateStyles = useMemo(() => {
    const styles = new Map<number, { fill: string; text: string }>();
    stateColors?.forEach((fill, code) => styles.set(code, { fill, text: stateTextColor(fill) }));
    return styles;
  }, [stateColors]);
  const focusedValue = focus === undefined ? undefined : states?.values.get(focus);
  const vertices = useMemo(() => graph.nodes.map((id) => {
    const { x, y } = positions.get(id)!;
    const code = states?.values.get(id);
    const paint = code === undefined ? undefined : stateStyles.get(code);
    const label = t("debugGraphVertex", { id });
    const value = states && code !== undefined ? stateLabel(code, states.boolean) : undefined;
    const visibleValue = showStateValues ? value : undefined;
    const textStyle = paint && { fill: paint.text };
    return <g key={id} data-vertex={id} data-visit={code} transform={`translate(${x} ${y})`}
      data-state={focus === id ? "active" : neighbors.has(id) ? "neighbor" : undefined}
      tabIndex={0} role="img" aria-label={value === undefined ? label : `${label} · ${stateName}[${id}] = ${value}`}
      onPointerEnter={() => { if (!drag.current) setFocus(id); }}
      onPointerLeave={() => { if (!drag.current) setFocus(undefined); }}
      onFocus={() => setFocus(id)} onBlur={() => setFocus(undefined)}>
      <circle r={nodeRadius} style={paint && { fill: paint.fill, color: paint.fill }} />
      <text style={textStyle} y={visibleValue === undefined ? 0 : -6}
        textLength={String(id).length > 3 ? (visibleValue === undefined ? 28 : 24) : undefined}
        lengthAdjust="spacingAndGlyphs">{id}</text>
      {visibleValue !== undefined && <text className="variable-graph__state-value" style={textStyle} y={7}
        textLength={visibleValue.length > 4 ? 25 : undefined} lengthAdjust="spacingAndGlyphs">{visibleValue}</text>}
    </g>;
  }), [graph.nodes, positions, focus, neighbors, locale, states, stateName, stateStyles, showStateValues]);

  return (
    <>
      <svg ref={svg} className="variable-graph__canvas" role="group" aria-label={title} tabIndex={0}
        viewBox={`${viewport.x - width / 2} ${viewport.y - height / 2} ${width} ${height}`}
        onPointerDown={start} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}
        onPointerLeave={() => { if (!drag.current) setFocus(undefined); }}>
        {edgeLayer}
        {labels.length > 0 && <g className="variable-graph__pointers">
          {labels.map((marker) => <PointerMarker key={marker.pointer.key ?? marker.pointer.name}
            marker={marker} node={positions.get(marker.pointer.vertex)!} />)}
        </g>}
        {vertices}
      </svg>
      <footer>
        <div className="variable-graph__details">
          <strong>{focus === undefined ? t(graph.directed ? "debugGraphDirected" : "debugGraphUndirected")
            : t("debugGraphVertex", { id: focus })}</strong>
          {states && focusedValue !== undefined && <code>{stateName}[{focus}] = {stateLabel(focusedValue, states.boolean)}</code>}
          <span>{focus === undefined ? title : graph.directed ? t("debugGraphDegrees", { incoming, outgoing })
            : t("debugGraphDegree", { degree: incoming + outgoing })}</span>
        </div>
        <button className="ui-icon-button" type="button" aria-label={t("debugGraphZoomOut")} title={t("debugGraphZoomOut")}
          disabled={view.zoom <= 0.25} onClick={() => setView(zoomAt(view, 0.8, box.maxZoom))}>−</button>
        <button className="variable-graph__reset" type="button" aria-label={t("debugGraphReset")} title={t("debugGraphReset")}
          onClick={reset}>{Math.round(view.zoom * 100)}%</button>
        <button className="ui-icon-button" type="button" aria-label={t("debugGraphZoomIn")} title={t("debugGraphZoomIn")}
          disabled={view.zoom >= box.maxZoom} onClick={() => setView(zoomAt(view, 1.25, box.maxZoom))}><Icon name="plus" size={15} /></button>
      </footer>
    </>
  );
});
