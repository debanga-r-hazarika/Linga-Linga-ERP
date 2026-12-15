import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Maximize2,
  Minimize2,
  RotateCcw,
  Search,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Button } from "../components/ui";

export type GraphCanvasNode = {
  id: string;
  label: string;
  subtitle?: string;
  badge?: string;
  tone?: "primary" | "success" | "warning" | "danger" | "neutral";
  column: number;
  row?: number;
  expanded?: boolean;
  expandable?: boolean;
  onToggleExpand?: () => void;
  icon?: ReactNode;
};

export type GraphCanvasEdge = {
  id: string;
  from: string;
  to: string;
  label?: string;
  active?: boolean;
};

export function GraphZoomControls({
  zoom,
  onZoomChange,
  onFit,
  fullscreen,
  onToggleFullscreen,
  extra,
}: {
  zoom: number;
  onZoomChange: (next: number) => void;
  onFit: () => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  extra?: ReactNode;
}) {
  return (
    <div className="bulk-actions">
      <Button
        aria-label="Zoom out"
        onClick={() =>
          onZoomChange(Math.max(0.35, Number((zoom - 0.15).toFixed(2))))
        }
      >
        <ZoomOut size={14} aria-hidden="true" />
      </Button>
      <span className="iam-muted iam-tabular">{Math.round(zoom * 100)}%</span>
      <Button
        aria-label="Zoom in"
        onClick={() =>
          onZoomChange(Math.min(1.6, Number((zoom + 0.15).toFixed(2))))
        }
      >
        <ZoomIn size={14} aria-hidden="true" />
      </Button>
      <Button aria-label="Fit graph to screen" onClick={onFit}>
        <RotateCcw size={14} aria-hidden="true" />
        <span>Fit</span>
      </Button>
      <Button
        aria-label={fullscreen ? "Exit full screen" : "Full screen graph"}
        onClick={onToggleFullscreen}
      >
        {fullscreen ? (
          <Minimize2 size={14} aria-hidden="true" />
        ) : (
          <Maximize2 size={14} aria-hidden="true" />
        )}
      </Button>
      {extra}
    </div>
  );
}

export function InteractiveGraphCanvas({
  nodes,
  edges,
  direction = "lr",
  selectedId,
  onSelect,
  ariaLabel,
  emptyLabel = "No connected nodes to display.",
  showListToggle = true,
  showSearch = true,
  showToolbar = true,
  zoom: controlledZoom,
  onZoomChange,
  fullscreen: controlledFullscreen,
  onFullscreenChange,
  fitSignal = 0,
}: {
  nodes: GraphCanvasNode[];
  edges: GraphCanvasEdge[];
  direction?: "lr" | "tb";
  selectedId?: string;
  onSelect?: (id: string) => void;
  ariaLabel: string;
  emptyLabel?: string;
  showListToggle?: boolean;
  showSearch?: boolean;
  showToolbar?: boolean;
  zoom?: number;
  onZoomChange?: (next: number) => void;
  fullscreen?: boolean;
  onFullscreenChange?: (next: boolean) => void;
  fitSignal?: number;
}) {
  const [internalZoom, setInternalZoom] = useState(1);
  const [pan, setPan] = useState({ x: 24, y: 24 });
  const [internalFullscreen, setInternalFullscreen] = useState(false);
  const [tableView, setTableView] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const zoom = controlledZoom ?? internalZoom;
  const setZoom = (next: number | ((prev: number) => number)) => {
    const resolved = typeof next === "function" ? next(zoom) : next;
    setInternalZoom(resolved);
    onZoomChange?.(resolved);
  };
  const fullscreen = controlledFullscreen ?? internalFullscreen;
  const setFullscreen = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === "function" ? next(fullscreen) : next;
    setInternalFullscreen(resolved);
    onFullscreenChange?.(resolved);
  };
  const dragging = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const nodeWidth = 224;
  const nodeHeight = 76;
  const colGap = direction === "lr" ? 286 : 254;
  const rowGap = direction === "lr" ? 96 : 126;

  const layout = useMemo(() => {
    const columns = new Map<number, GraphCanvasNode[]>();
    for (const node of nodes) {
      const list = columns.get(node.column) ?? [];
      list.push(node);
      columns.set(node.column, list);
    }
    const sortedCols = [...columns.keys()].sort((a, b) => a - b);
    const maxItems = Math.max(
      1,
      ...[...columns.values()].map((list) => list.length),
    );
    const positions = new Map<
      string,
      { x: number; y: number; node: GraphCanvasNode }
    >();
    sortedCols.forEach((colKey, colIndex) => {
      const list = columns.get(colKey)!;
      const offset =
        ((maxItems - list.length) * (direction === "lr" ? rowGap : colGap)) / 2;
      list.forEach((node, idx) => {
        const x =
          direction === "lr" ? colIndex * colGap : offset + idx * colGap;
        const y =
          direction === "lr" ? offset + idx * rowGap : colIndex * rowGap;
        positions.set(node.id, { x, y, node });
      });
    });
    const maxX = Math.max(
      420,
      ...[...positions.values()].map((p) => p.x + nodeWidth + 40),
    );
    const maxY = Math.max(
      260,
      ...[...positions.values()].map((p) => p.y + nodeHeight + 40),
    );
    return { positions, width: maxX, height: maxY };
  }, [nodes, direction, colGap, rowGap]);

  function fitToScreen() {
    const el = containerRef.current;
    if (!el) {
      setZoom(1);
      setPan({ x: 24, y: 24 });
      return;
    }
    const rect = el.getBoundingClientRect();
    const scaleX = (rect.width - 48) / layout.width;
    const scaleY = (rect.height - 48) / layout.height;
    const nextZoom = Math.min(1, Math.max(0.65, Math.min(scaleX, scaleY)));
    setZoom(Number(nextZoom.toFixed(2)));
    setPan({ x: 24, y: 24 });
  }

  useEffect(() => {
    fitToScreen();
  }, [nodes.length, direction, fitSignal]);

  const matches = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return new Set<string>();
    return new Set(
      nodes
        .filter(
          (n) =>
            n.label.toLowerCase().includes(trimmed) ||
            (n.subtitle ?? "").toLowerCase().includes(trimmed),
        )
        .map((n) => n.id),
    );
  }, [nodes, query]);

  function jumpToFirstMatch() {
    const first = [...matches][0];
    if (!first) return;
    const pos = layout.positions.get(first);
    if (!pos) return;
    onSelect?.(first);
    setZoom(0.95);
    setPan({
      x: Math.max(-pos.x + 80, 24 - pos.x * 0.95),
      y: Math.max(-pos.y + 80, 24 - pos.y * 0.95),
    });
  }

  if (!nodes.length) return <p className="iam-muted">{emptyLabel}</p>;

  return (
    <div
      className={
        fullscreen ? "iam-graph-shell iam-graph-fullscreen" : "iam-graph-shell"
      }
    >
      {showToolbar && (
        <div className="iam-graph-toolbar">
          {showSearch && (
            <label className="iam-graph-search">
              <Search size={14} strokeWidth={1.75} aria-hidden="true" />
              <span className="sr-only">Find node in graph</span>
              <input
                type="search"
                placeholder="Find node…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    jumpToFirstMatch();
                  }
                }}
              />
            </label>
          )}
          {showSearch && matches.size > 0 && (
            <Button onClick={jumpToFirstMatch}>
              Focus match ({matches.size})
            </Button>
          )}
          <GraphZoomControls
            zoom={zoom}
            onZoomChange={(next) => setZoom(next)}
            onFit={fitToScreen}
            fullscreen={fullscreen}
            onToggleFullscreen={() => setFullscreen((value) => !value)}
            extra={
              showListToggle ? (
                <Button onClick={() => setTableView((value) => !value)}>
                  {tableView ? "Visual graph" : "Accessible list"}
                </Button>
              ) : undefined
            }
          />
        </div>
      )}

      {tableView ? (
        <div className="iam-workspace-scroll">
          <table className="iam-table">
            <thead>
              <tr>
                <th>Node</th>
                <th>Details</th>
                <th>Status / Type</th>
                <th>Connections</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {nodes.map((node) => {
                const connected = edges.filter(
                  (e) => e.from === node.id || e.to === node.id,
                ).length;
                return (
                  <tr
                    key={node.id}
                    data-selected={selectedId === node.id ? "true" : undefined}
                  >
                    <th scope="row">{node.label}</th>
                    <td className="iam-muted">{node.subtitle ?? "—"}</td>
                    <td>{node.badge ?? "—"}</td>
                    <td className="iam-tabular">{connected}</td>
                    <td>
                      <Button onClick={() => onSelect?.(node.id)}>
                        Inspect
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          ref={containerRef}
          className="iam-graph-viewport"
          role="region"
          aria-label={ariaLabel}
          onPointerDown={(event) => {
            if (
              (event.target as HTMLElement).closest(
                "button, a, input, [data-graph-node]",
              )
            )
              return;
            dragging.current = {
              startX: event.clientX,
              startY: event.clientY,
              origX: pan.x,
              origY: pan.y,
            };
          }}
          onPointerMove={(event) => {
            if (!dragging.current) return;
            setPan({
              x:
                dragging.current.origX +
                (event.clientX - dragging.current.startX),
              y:
                dragging.current.origY +
                (event.clientY - dragging.current.startY),
            });
          }}
          onPointerUp={() => {
            dragging.current = null;
          }}
          onPointerLeave={() => {
            dragging.current = null;
          }}
        >
          <div
            className="iam-graph-stage"
            style={{
              width: layout.width,
              height: layout.height,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: "0 0",
            }}
          >
            <svg
              className="iam-graph-edges"
              width={layout.width}
              height={layout.height}
              aria-hidden="true"
            >
              {edges.map((edge) => {
                const fromPos = layout.positions.get(edge.from);
                const toPos = layout.positions.get(edge.to);
                if (!fromPos || !toPos) return null;
                const x1 =
                  direction === "lr"
                    ? fromPos.x + nodeWidth
                    : fromPos.x + nodeWidth / 2;
                const y1 =
                  direction === "lr"
                    ? fromPos.y + nodeHeight / 2
                    : fromPos.y + nodeHeight;
                const x2 =
                  direction === "lr" ? toPos.x : toPos.x + nodeWidth / 2;
                const y2 =
                  direction === "lr" ? toPos.y + nodeHeight / 2 : toPos.y;
                const d =
                  direction === "lr"
                    ? `M ${x1} ${y1} C ${(x1 + x2) / 2} ${y1}, ${(x1 + x2) / 2} ${y2}, ${x2} ${y2}`
                    : `M ${x1} ${y1} C ${x1} ${(y1 + y2) / 2}, ${x2} ${(y1 + y2) / 2}, ${x2} ${y2}`;
                return (
                  <path
                    key={edge.id}
                    d={d}
                    fill="none"
                    stroke={
                      edge.active === false
                        ? "var(--outline-variant)"
                        : "var(--primary)"
                    }
                    strokeWidth={edge.active === false ? "1.25" : "1.75"}
                    strokeDasharray={edge.active === false ? "4 4" : undefined}
                    opacity={edge.active === false ? 0.65 : 0.72}
                  />
                );
              })}
            </svg>
            {nodes.map((node) => {
              const pos = layout.positions.get(node.id);
              if (!pos) return null;
              const isSelected = selectedId === node.id;
              const isMatch = matches.has(node.id);
              return (
                <div
                  key={node.id}
                  data-graph-node="true"
                  data-selected={isSelected ? "true" : undefined}
                  data-match={isMatch ? "true" : undefined}
                  data-tone={node.tone ?? "neutral"}
                  className="iam-graph-node"
                  style={{
                    left: pos.x,
                    top: pos.y,
                    width: nodeWidth,
                    minHeight: nodeHeight,
                  }}
                >
                  <button
                    type="button"
                    className="iam-graph-node-trigger"
                    onClick={() => onSelect?.(node.id)}
                  >
                    <div className="iam-graph-node-top">
                      <span className="iam-graph-node-title">
                        {node.icon}
                        <span>{node.label}</span>
                      </span>
                      {node.badge && (
                        <span className="iam-graph-node-badge">
                          {node.badge}
                        </span>
                      )}
                    </div>
                    {node.subtitle && (
                      <span className="iam-graph-node-sub">
                        {node.subtitle}
                      </span>
                    )}
                  </button>
                  {node.expandable && node.onToggleExpand && (
                    <button
                      type="button"
                      className="iam-graph-node-expand"
                      aria-label={
                        (node.expanded ? "Collapse " : "Expand ") + node.label
                      }
                      onClick={(event) => {
                        event.stopPropagation();
                        node.onToggleExpand!();
                      }}
                    >
                      {node.expanded ? "−" : "+"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
