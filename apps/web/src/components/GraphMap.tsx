import { useQuery, useQueryClient } from '@tanstack/react-query';
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force';
import { Check, Expand, LocateFixed, Minus, Plus, RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useT } from '../i18n';
import { draggedNode, NODE_MIME, setDropHint, type DragNode } from '../lib/dnd';
import { edgeLabel, typeLabel } from '../lib/format';
import { useDropActions } from './drop';
import { iconFor, useToast } from './ui';

/**
 * The connection map: the neighbourhood of a node as a force layout you can rearrange. Nodes are
 * index slips coloured by type; edges are threads (dashed while unreviewed). Drag a node to pin
 * it, drag from its handle to another node to link them, double-click to expand, click or Enter
 * to open. Files dropped on a node are uploaded and linked to it. Pinned positions are kept per
 * map in localStorage.
 */

interface GNode {
  id: string;
  type: string;
  title: string | null;
  depth: number;
}
interface GEdge {
  id: string;
  src: string;
  dst: string;
  kind: string;
  review: string;
  confidence: number;
}
interface SimNode extends SimulationNodeDatum {
  id: string;
  w: number;
}
type SimLink = SimulationLinkDatum<SimNode> & { id: string };

const NODE_H = 36;
const TYPES = ['document', 'email', 'note', 'event', 'person', 'org', 'topic', 'tag', 'task', 'domain'] as const;

function nodeWidth(n: GNode, root: boolean): number {
  const len = Math.min((n.title ?? '').length, 26);
  // The root label is bold and slightly larger, so it gets a wider estimate per character.
  return Math.max(root ? 120 : 96, Math.min(root ? 250 : 220, 52 + len * (root ? 8 : 7)));
}

function shortTitle(s: string | null, fallback: string): string {
  const v = s ?? fallback;
  // Cut in the middle: "Telekom Deutschland GmbH · MM-2024-991" keeps its distinguishing end.
  return v.length > 26 ? `${v.slice(0, 15).trimEnd()}…${v.slice(-10).trimStart()}` : v;
}

/** Edge tone by kind: structure, people, attachments/notes, everything else is a plain link. */
function edgeTone(kind: string): string {
  if (['about_topic', 'tagged_with', 'in_domain', 'child_of', 'part_of'].includes(kind)) return 'struct';
  if (['sender', 'recipient', 'participant'].includes(kind)) return 'people';
  if (['notes_of', 'invitation_for', 'attachment_of', 'derived_from', 'transcript_of'].includes(kind)) return 'attach';
  return 'link';
}

function readPins(key: string): Record<string, [number, number]> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, [number, number]>;
  } catch {
    return {};
  }
}
function writePins(key: string, pins: Record<string, [number, number]>) {
  try {
    localStorage.setItem(key, JSON.stringify(pins));
  } catch {
    /* storage blocked */
  }
}

export function GraphMap({ rootId, mapKey, className = '' }: { rootId: string; mapKey: string; className?: string }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const actions = useDropActions();
  const storageKey = `zettra.map.${mapKey}`;
  const [depth, setDepth] = useState(1);
  const [expanded, setExpanded] = useState<string[]>([]);
  useEffect(() => setExpanded([]), [rootId]);

  const graph = useQuery({
    queryKey: ['graph', rootId, depth, expanded],
    queryFn: async () => {
      const parts = await Promise.all([api.neighbors(rootId, depth), ...expanded.map((id) => api.neighbors(id, 1))]);
      const nodes = new Map<string, GNode>();
      const edges = new Map<string, GEdge>();
      for (const p of parts) {
        for (const n of p.nodes) {
          const prev = nodes.get(n.id);
          nodes.set(n.id, { id: n.id, type: n.type, title: n.title, depth: Math.min(prev?.depth ?? 9, n.depth) });
        }
        for (const e of p.edges) if (e.review !== 'rejected') edges.set(e.id, e);
      }
      return { nodes: [...nodes.values()], edges: [...edges.values()] };
    },
    placeholderData: (prev) => prev,
  });

  // ---- simulation ------------------------------------------------------------------------
  const sim = useRef<Simulation<SimNode, SimLink> | null>(null);
  const simNodes = useRef(new Map<string, SimNode>());
  const [, setFrame] = useState(0);
  const raf = useRef(0);
  const pins = useRef<Record<string, [number, number]>>(readPins(storageKey));
  useEffect(() => {
    pins.current = readPins(storageKey);
    simNodes.current = new Map();
  }, [storageKey]);

  const data = graph.data;
  const nodeById = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n])), [data]);

  const fitRef = useRef<() => void>(() => {});
  const lastRoot = useRef<string | null>(null);
  /** Runs the layout to rest off-screen and fits it, so the first paint is already settled. */
  const settle = () => {
    const s = sim.current;
    if (!s) return;
    s.stop();
    s.alpha(1);
    for (let i = 0; i < 300 && s.alpha() > 0.02; i++) s.tick();
    touched.current = false;
    fitRef.current();
    setFrame((f) => f + 1);
  };

  useEffect(() => {
    if (!data) return;
    const map = simNodes.current;
    const fresh = map.size === 0 || lastRoot.current !== rootId;
    lastRoot.current = rootId;
    const keep = new Set(data.nodes.map((n) => n.id));
    for (const id of [...map.keys()]) if (!keep.has(id)) map.delete(id);
    for (const n of data.nodes) {
      let s = map.get(n.id);
      if (!s) {
        const pin = pins.current[n.id];
        // New nodes start next to a neighbour already on the map, so expansions grow outward.
        const anchorEdge = data.edges.find((e) => (e.src === n.id && map.has(e.dst)) || (e.dst === n.id && map.has(e.src)));
        const anchor = anchorEdge ? map.get(anchorEdge.src === n.id ? anchorEdge.dst : anchorEdge.src) : undefined;
        const angle = Math.random() * Math.PI * 2;
        s = {
          id: n.id,
          w: nodeWidth(n, n.id === rootId),
          x: pin ? pin[0] : (anchor?.x ?? 0) + Math.cos(angle) * 90,
          y: pin ? pin[1] : (anchor?.y ?? 0) + Math.sin(angle) * 90,
        };
        if (pin) {
          s.fx = pin[0];
          s.fy = pin[1];
        } else if (n.id === rootId && map.size === 0) {
          s.x = 0;
          s.y = 0;
        }
        map.set(n.id, s);
      }
      s.w = nodeWidth(n, n.id === rootId);
    }
    const nodes = [...map.values()];
    const links: SimLink[] = data.edges.filter((e) => map.has(e.src) && map.has(e.dst)).map((e) => ({ id: e.id, source: e.src, target: e.dst }));
    if (!sim.current) {
      sim.current = forceSimulation<SimNode, SimLink>()
        .force('charge', forceManyBody<SimNode>().strength(-520).distanceMax(600))
        .force('collide', forceCollide<SimNode>().radius((d) => d.w / 2 + 10).strength(0.9))
        .force('x', forceX<SimNode>(0).strength(0.035))
        .force('y', forceY<SimNode>(0).strength(0.05))
        .alphaDecay(0.035)
        .on('tick', () => {
          cancelAnimationFrame(raf.current);
          raf.current = requestAnimationFrame(() => setFrame((f) => f + 1));
        });
    }
    sim.current.nodes(nodes);
    sim.current.force('link', forceLink<SimNode, SimLink>(links).id((d) => d.id).distance(130).strength(0.5));
    // A new map settles before it is shown; expansions only nudge the existing layout.
    if (fresh) settle();
    else sim.current.alpha(0.3).restart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, rootId]);

  useEffect(
    () => () => {
      sim.current?.stop();
      cancelAnimationFrame(raf.current);
    },
    [],
  );

  // ---- viewport --------------------------------------------------------------------------
  const wrap = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 800, h: 560 });
  const [view, setView] = useState({ x: 400, y: 280, k: 1 });
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const fit = useCallback(() => {
    const nodes = [...simNodes.current.values()];
    if (nodes.length === 0) return;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const n of nodes) {
      x0 = Math.min(x0, (n.x ?? 0) - n.w / 2);
      x1 = Math.max(x1, (n.x ?? 0) + n.w / 2);
      y0 = Math.min(y0, (n.y ?? 0) - NODE_H / 2);
      y1 = Math.max(y1, (n.y ?? 0) + NODE_H / 2);
    }
    const pad = 48;
    const k = Math.max(0.25, Math.min(1.4, (size.w - pad * 2) / Math.max(1, x1 - x0), (size.h - pad * 2) / Math.max(1, y1 - y0)));
    setView({ k, x: size.w / 2 - ((x0 + x1) / 2) * k, y: size.h / 2 - ((y0 + y1) / 2) * k });
  }, [size]);
  fitRef.current = fit;
  // The real size arrives after the first layout pass: refit an untouched view once it does.
  const touched = useRef(false);
  useEffect(() => {
    if (!touched.current) fit();
  }, [fit]);

  const zoomBy = (factor: number, cx = size.w / 2, cy = size.h / 2) => {
    touched.current = true;
    setView((v) => {
      const k = Math.max(0.2, Math.min(3, v.k * factor));
      return { k, x: cx - ((cx - v.x) * k) / v.k, y: cy - ((cy - v.y) * k) / v.k };
    });
  };
  const zoomRef = useRef(zoomBy);
  zoomRef.current = zoomBy;

  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    // Wheel events are coalesced into one zoom step per animation frame.
    let factor = 1;
    let at = { x: 0, y: 0 };
    let frame = 0;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      factor *= Math.exp(-e.deltaY * 0.0015);
      at = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (!frame)
        frame = requestAnimationFrame(() => {
          zoomRef.current(factor, at.x, at.y);
          factor = 1;
          frame = 0;
        });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      cancelAnimationFrame(frame);
    };
  }, []);

  const toGraph = (clientX: number, clientY: number) => {
    const r = svg.current!.getBoundingClientRect();
    return { x: (clientX - r.left - view.x) / view.k, y: (clientY - r.top - view.y) / view.k };
  };
  const hitNode = (gx: number, gy: number): SimNode | undefined =>
    [...simNodes.current.values()].find((n) => Math.abs(gx - (n.x ?? 0)) <= n.w / 2 + 4 && Math.abs(gy - (n.y ?? 0)) <= NODE_H / 2 + 4);

  // ---- pointer gestures: pan, drag node, pull a link ---------------------------------------
  type Gesture =
    | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
    | { kind: 'node'; id: string; sx: number; sy: number; moved: boolean }
    | { kind: 'link'; from: string };
  const gesture = useRef<Gesture | null>(null);
  const [linkLine, setLinkLine] = useState<{ from: string; x: number; y: number; over?: string } | null>(null);
  const [picker, setPicker] = useState<{ src: string; dst: string; x: number; y: number } | null>(null);
  const [edgeSel, setEdgeSel] = useState<{ id: string; x: number; y: number } | null>(null);
  const clickTimer = useRef<number | undefined>(undefined);
  const lastClick = useRef<{ id: string; at: number } | null>(null);

  const open = (id: string) => navigate(nodeById.get(id)?.type === 'case' ? `/case/${id}` : `/n/${id}`);
  const expand = (id: string) => {
    if (id === rootId) setDepth((d) => Math.min(3, d + 1));
    else setExpanded((xs) => (xs.includes(id) ? xs : [...xs, id]));
  };

  const savePin = (n: SimNode) => {
    pins.current = { ...pins.current, [n.id]: [Math.round(n.x ?? 0), Math.round(n.y ?? 0)] };
    writePins(storageKey, pins.current);
  };

  const onPointerDown = (e: RPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const target = e.target as Element;
    const handle = target.closest('[data-handle]');
    const nodeEl = target.closest('[data-node]');
    setEdgeSel(null);
    setPicker(null);
    if (handle) {
      const from = handle.getAttribute('data-handle')!;
      gesture.current = { kind: 'link', from };
      const g = toGraph(e.clientX, e.clientY);
      setLinkLine({ from, x: g.x, y: g.y });
    } else if (nodeEl) {
      gesture.current = { kind: 'node', id: nodeEl.getAttribute('data-node')!, sx: e.clientX, sy: e.clientY, moved: false };
    } else if (!target.closest('[data-edge]')) {
      gesture.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
    } else return;
    svg.current?.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: RPointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    if (!g) return;
    if (g.kind === 'pan') {
      touched.current = true;
      setView((v) => ({ ...v, x: g.vx + e.clientX - g.sx, y: g.vy + e.clientY - g.sy }));
    } else if (g.kind === 'node') {
      if (!g.moved && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < 4) return;
      g.moved = true;
      const n = simNodes.current.get(g.id);
      if (!n) return;
      const p = toGraph(e.clientX, e.clientY);
      n.fx = p.x;
      n.fy = p.y;
      sim.current?.alphaTarget(0.25).restart();
    } else {
      const p = toGraph(e.clientX, e.clientY);
      const over = hitNode(p.x, p.y);
      setLinkLine({ from: g.from, x: p.x, y: p.y, ...(over && over.id !== g.from ? { over: over.id } : {}) });
    }
  };

  const onPointerUp = (e: RPointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    if (g.kind === 'node') {
      sim.current?.alphaTarget(0);
      const n = simNodes.current.get(g.id);
      if (g.moved && n) savePin(n);
      else if (!g.moved) {
        // A click opens the node, unless a second click on it makes a double-click (expand).
        // Pointer capture retargets the native dblclick to the <svg>, so it is detected here.
        window.clearTimeout(clickTimer.current);
        const now = Date.now();
        if (lastClick.current && lastClick.current.id === g.id && now - lastClick.current.at < 320) {
          lastClick.current = null;
          expand(g.id);
        } else {
          lastClick.current = { id: g.id, at: now };
          clickTimer.current = window.setTimeout(() => open(g.id), 320);
        }
      }
    } else if (g.kind === 'link') {
      const p = toGraph(e.clientX, e.clientY);
      const over = hitNode(p.x, p.y);
      setLinkLine(null);
      if (over && over.id !== g.from) {
        const r = svg.current!.getBoundingClientRect();
        setPicker({ src: g.from, dst: over.id, x: e.clientX - r.left, y: e.clientY - r.top });
      }
    }
  };

  // ---- link & review -------------------------------------------------------------------
  const refresh = () => void qc.invalidateQueries();
  const createLink = (src: string, dst: string, kind: string) => {
    setPicker(null);
    const a = nodeById.get(src);
    const b = nodeById.get(dst);
    api
      .addEdge(src, dst, kind)
      .then(() => {
        toast(t('dnd.toast.linked', { a: a?.title ?? t('common.untitled'), b: b?.title ?? t('common.untitled') }));
        refresh();
      })
      .catch((err: Error) => toast(t('common.error', { message: err.message })));
  };
  const review = (id: string, verdict: 'confirmed' | 'rejected') => {
    setEdgeSel(null);
    api
      .reviewEdge(id, verdict)
      .then(() => {
        toast(verdict === 'confirmed' ? t('node.confirmedToast') : t('node.removedToast'));
        refresh();
      })
      .catch((err: Error) => toast(t('common.error', { message: err.message })));
  };

  const kindsFor = (dst: GNode | undefined): string[] => {
    const first = dst?.type === 'event' ? 'notes_of' : dst?.type === 'topic' ? 'about_topic' : dst?.type === 'tag' ? 'tagged_with' : 'related';
    return [...new Set([first, 'related', 'part_of', 'follows_up'])];
  };

  // ---- drops from outside: files or a dragged node onto a map node -----------------------
  const [dropOn, setDropOn] = useState<string | null>(null);
  const dropFor = (e: React.DragEvent) => {
    const p = toGraph(e.clientX, e.clientY);
    const hit = hitNode(p.x, p.y);
    if (!hit) return null;
    const n = nodeById.get(hit.id);
    if (!n) return null;
    const spec = actions.ontoNode(n);
    if ([...e.dataTransfer.types].includes('Files')) return { id: n.id, label: spec.files!.label, spec };
    const dn = draggedNode();
    if ([...e.dataTransfer.types].includes(NODE_MIME) && dn) {
      const a = spec.node!(dn);
      if (a) return { id: n.id, label: a.label, spec };
    }
    return null;
  };
  const onDragOver = (e: React.DragEvent) => {
    const d = dropFor(e);
    if (!d) {
      if (dropOn) setDropOn(null);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (dropOn !== d.id) setDropOn(d.id);
    setDropHint(d.label);
  };
  const onDrop = (e: React.DragEvent) => {
    const d = dropFor(e);
    setDropOn(null);
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    setDropHint(null);
    if ([...e.dataTransfer.types].includes('Files')) void d.spec.files!.run([...e.dataTransfer.files]);
    else {
      let dn: DragNode | null = draggedNode();
      try {
        const raw = e.dataTransfer.getData(NODE_MIME);
        if (raw) dn = JSON.parse(raw) as DragNode;
      } catch {
        /* keep */
      }
      if (dn) void d.spec.node!(dn)?.run();
    }
  };

  // ---- render ------------------------------------------------------------------------------
  const nodes = data?.nodes ?? [];
  const edges = (data?.edges ?? []).filter((e) => simNodes.current.has(e.src) && simNodes.current.has(e.dst));
  const pos = (id: string) => simNodes.current.get(id);
  const sel = edgeSel ? edges.find((e) => e.id === edgeSel.id) : undefined;

  return (
    <div className={`map ${className}`} ref={wrap} onDragOver={onDragOver} onDragLeave={() => setDropOn(null)} onDrop={onDrop}>
      <svg
        ref={svg}
        className="map-svg"
        width={size.w}
        height={size.h}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        role="application"
        aria-label={t('map.aria')}
      >
        <defs>
          <pattern id="map-dots" width="24" height="24" patternUnits="userSpaceOnUse" patternTransform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            <circle cx="1" cy="1" r="1" className="map-dot" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#map-dots)" />
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          {edges.map((e) => {
            const a = pos(e.src);
            const b = pos(e.dst);
            if (!a || !b) return null;
            const mx = ((a.x ?? 0) + (b.x ?? 0)) / 2;
            const my = ((a.y ?? 0) + (b.y ?? 0)) / 2;
            return (
              <g
                key={e.id}
                data-edge={e.id}
                className={`map-edge tone-${edgeTone(e.kind)} ${e.review === 'unreviewed' ? 'unreviewed' : ''} ${edgeSel?.id === e.id ? 'selected' : ''}`}
                onClick={(ev) => {
                  const r = svg.current!.getBoundingClientRect();
                  setEdgeSel({ id: e.id, x: ev.clientX - r.left, y: ev.clientY - r.top });
                }}
              >
                <title>{`${edgeLabel(e.kind, 'out')} · ${e.review}`}</title>
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="hit" />
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="line" />
                <circle cx={mx} cy={my} r={3.2} className="knot" />
              </g>
            );
          })}
          {linkLine &&
            (() => {
              const a = pos(linkLine.from);
              return a ? <line className="map-pull" x1={a.x} y1={a.y} x2={linkLine.x} y2={linkLine.y} /> : null;
            })()}
          {nodes.map((n) => {
            const p = pos(n.id);
            if (!p) return null;
            const Icon = iconFor(n.type);
            const root = n.id === rootId;
            const cls = [
              'map-node',
              `type-${(TYPES as readonly string[]).includes(n.type) ? n.type : 'other'}`,
              root ? 'root' : '',
              p.fx !== undefined && p.fx !== null ? 'pinned' : '',
              dropOn === n.id || linkLine?.over === n.id ? 'target' : '',
            ].join(' ');
            return (
              <g
                key={n.id}
                data-node={n.id}
                className={cls}
                transform={`translate(${(p.x ?? 0) - p.w / 2} ${(p.y ?? 0) - NODE_H / 2})`}
                tabIndex={0}
                role="button"
                aria-label={`${typeLabel(n.type)}: ${n.title ?? t('common.untitled')}`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') open(n.id);
                  else if (e.key === ' ' || e.key === '+') {
                    e.preventDefault();
                    expand(n.id);
                  }
                }}
              >
                <title>{`${typeLabel(n.type)} · ${n.title ?? ''}`}</title>
                <rect className="slip-shadow" width={p.w} height={NODE_H} rx={9} y={3} />
                <rect className="slip" width={p.w} height={NODE_H} rx={9} />
                <rect className="stripe" width={4} height={NODE_H - 12} x={6} y={6} rx={2} />
                <Icon x={16} y={10} width={16} height={16} className="ico" />
                <text x={38} y={NODE_H / 2 + 4.5} className="label">
                  {shortTitle(n.title, t('common.untitled'))}
                </text>
                <circle data-handle={n.id} className="handle" cx={p.w} cy={NODE_H / 2} r={6.5}>
                  <title>{t('map.pullHint')}</title>
                </circle>
              </g>
            );
          })}
        </g>
      </svg>

      <div className="map-tools">
        <button type="button" className="icon-btn" onClick={() => zoomBy(1.2)} aria-label={t('map.zoomIn')} title={t('map.zoomIn')}>
          <Plus />
        </button>
        <button type="button" className="icon-btn" onClick={() => zoomBy(1 / 1.2)} aria-label={t('map.zoomOut')} title={t('map.zoomOut')}>
          <Minus />
        </button>
        <button type="button" className="icon-btn" onClick={fit} aria-label={t('map.fit')} title={t('map.fit')}>
          <LocateFixed />
        </button>
        <span className="map-sep" />
        <button type="button" className="icon-btn" onClick={() => setDepth((d) => (d >= 3 ? 1 : d + 1))} aria-label={t('map.depth', { depth })} title={t('map.depth', { depth })}>
          <Expand />
          <span className="map-depth">{depth}</span>
        </button>
        <button
          type="button"
          className="icon-btn"
          title={t('map.resetLayout')}
          aria-label={t('map.resetLayout')}
          onClick={() => {
            pins.current = {};
            writePins(storageKey, {});
            for (const n of simNodes.current.values()) {
              n.fx = null;
              n.fy = null;
            }
            settle();
          }}
        >
          <RotateCcw />
        </button>
      </div>

      <div className="map-legend" aria-hidden="true">
        {(['document', 'email', 'event', 'person', 'org', 'topic', 'tag', 'task'] as const).map((ty) => (
          <span key={ty} className={`type-${ty}`}>
            <i /> {typeLabel(ty)}
          </span>
        ))}
        <span className="legend-dash">
          <i /> {t('map.unreviewed')}
        </span>
      </div>
      <p className="map-help">{t('map.help')}</p>

      {picker && (
        <div className="map-pop" style={{ left: Math.min(picker.x, size.w - 230), top: Math.min(picker.y + 8, size.h - 200) }} role="dialog" aria-label={t('map.linkAs')}>
          <div className="map-pop-title">{t('map.linkAs')}</div>
          {kindsFor(nodeById.get(picker.dst)).map((k, i) => (
            <button key={k} type="button" className={`map-kind ${i === 0 ? 'first' : ''}`} onClick={() => createLink(picker.src, picker.dst, k)} autoFocus={i === 0}>
              {edgeLabel(k, 'out')}
            </button>
          ))}
          <button type="button" className="map-kind cancel" onClick={() => setPicker(null)}>
            {t('common.cancel')}
          </button>
        </div>
      )}
      {sel && edgeSel && (
        <div className="map-pop" style={{ left: Math.min(edgeSel.x, size.w - 230), top: Math.min(edgeSel.y + 8, size.h - 140) }} role="dialog">
          <div className="map-pop-title">
            {edgeLabel(sel.kind, 'out')} <span className="faint">· {sel.review === 'unreviewed' ? t('map.unreviewed') : t('node.domain.confirmed')}</span>
          </div>
          <div className="map-pop-row">
            {sel.review === 'unreviewed' && (
              <button type="button" className="btn ok-btn" onClick={() => review(sel.id, 'confirmed')}>
                <Check /> {t('common.confirm')}
              </button>
            )}
            <button type="button" className="btn danger" onClick={() => review(sel.id, 'rejected')}>
              <X /> {t('map.removeLink')}
            </button>
          </div>
        </div>
      )}
      {graph.isLoading && <div className="map-loading">{t('common.loading')}</div>}
    </div>
  );
}
