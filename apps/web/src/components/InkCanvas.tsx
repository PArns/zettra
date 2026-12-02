import { Eraser, MousePointer2, PenLine } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { Track } from './ui';
import { isDark, useTheme } from '../lib/theme';
import { simplifyStroke, strokeHit, widthFor, type InkPoint, type StrokePayload } from '../lib/meeting';

/** Page units: strokes are stored resolution-independent on a 1000 × 1400 sheet. */
const PAGE_W = 1000;
const PAGE_H = 1400;
const COLORS = ['#1e293b', '#2563eb', '#dc2626', '#16a34a'] as const;
const WIDTHS = [1.5, 3, 6] as const;
type Tool = 'pen' | 'eraser' | 'select';

export interface InkStroke {
  id: string;
  payload: StrokePayload;
}

/** The default (navy) ink turns light on a dark sheet, so it stays readable; stored colours stay as drawn. */
const shown = (color: string) => (color === COLORS[0] && isDark() ? '#e2e8f0' : color);

function drawStroke(g: CanvasRenderingContext2D, s: StrokePayload, scale: number, halo: boolean) {
  const pts = s.points;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  if (halo) {
    g.strokeStyle = 'rgba(45, 212, 191, 0.35)';
    g.lineWidth = (s.width * 1.6 + 10) * scale;
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(p[0] * scale, p[1] * scale) : g.moveTo(p[0] * scale, p[1] * scale)));
    if (pts.length === 1) g.lineTo(pts[0]![0] * scale + 0.1, pts[0]![1] * scale);
    g.stroke();
  }
  g.strokeStyle = shown(s.color);
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)]!;
    const b = pts[i]!;
    g.lineWidth = widthFor(s.width, b[2]) * scale;
    g.beginPath();
    g.moveTo(a[0] * scale, a[1] * scale);
    g.lineTo(b[0] * scale + (a === b ? 0.1 : 0), b[1] * scale);
    g.stroke();
  }
}

const NO_HIGHLIGHT: ReadonlySet<string> = new Set();

/**
 * The ink sheet: Pointer Events with pressure, a few colours and widths, an eraser and a select
 * tool (tap a stroke to jump to its moment). Once a pen is seen, touches are ignored — palm
 * rejection on the iPad. Each finished stroke is handed up with the time it was started.
 * A note's handwriting block uses it without a recording: no select tool, a lower sheet, and
 * read-only (no tools, no drawing) where the page cannot be edited.
 */
export function InkCanvas({
  strokes,
  highlight = NO_HIGHLIGHT,
  now = () => 0,
  onStroke,
  onErase,
  onSelect,
  readOnly = false,
  sheetHeight = PAGE_H,
  label,
}: {
  strokes: InkStroke[];
  highlight?: ReadonlySet<string>;
  /** Seconds since the recording started (the mark's `t`). */
  now?: () => number;
  onStroke: (payload: StrokePayload, t: number) => void;
  onErase: (ids: string[]) => void;
  onSelect?: (id: string) => void;
  readOnly?: boolean;
  /** Height of the sheet in page units (the width is always 1000). */
  sheetHeight?: number;
  /** Accessible name of the sheet. */
  label?: string;
}) {
  const t = useT();
  const { dark } = useTheme(); // repaint the default ink when the theme flips
  const canvas = useRef<HTMLCanvasElement>(null);
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState<string>(COLORS[0]);
  const [width, setWidth] = useState<number>(WIDTHS[1]);
  const [penSeen, setPenSeen] = useState(false);
  const [size, setSize] = useState(0);
  const live = useRef<{ pointerId: number; points: InkPoint[]; t: number; began: number } | null>(null);
  const erased = useRef<Set<string>>(new Set());

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const redraw = useCallback(() => {
    const el = canvas.current;
    const g = el?.getContext('2d');
    if (!el || !g || !size) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(size * dpr);
    el.height = Math.round((size * sheetHeight * dpr) / PAGE_W);
    const scale = el.width / PAGE_W;
    g.clearRect(0, 0, el.width, el.height);
    for (const s of strokes) if (!erased.current.has(s.id)) drawStroke(g, s.payload, scale, highlight.has(s.id));
    if (live.current) drawStroke(g, { points: live.current.points, color, width }, scale, false);
  }, [strokes, highlight, size, color, width, sheetHeight, dark]);
  useEffect(redraw, [redraw]);

  const toPage = (e: React.PointerEvent | PointerEvent): [number, number] => {
    const r = canvas.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * PAGE_W, ((e.clientY - r.top) / r.height) * sheetHeight];
  };
  const hits = (x: number, y: number, radius: number) => strokes.filter((s) => !erased.current.has(s.id) && strokeHit(s.payload.points, x, y, radius));

  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'pen' && !penSeen) setPenSeen(true);
    if (e.pointerType === 'touch' && penSeen) return; // palm rejection
    const [x, y] = toPage(e);
    if (tool === 'select') {
      const hit = hits(x, y, 14)[0];
      if (hit) onSelect?.(hit.id);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    live.current = { pointerId: e.pointerId, points: tool === 'pen' ? [[x, y, e.pressure, 0]] : [], t: now(), began: performance.now() };
    if (tool === 'eraser') erase(x, y);
    redraw();
  };
  const erase = (x: number, y: number) => {
    for (const s of hits(x, y, 12)) erased.current.add(s.id);
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const l = live.current;
    if (!l || l.pointerId !== e.pointerId) return;
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
    for (const ev of events.length ? events : [e.nativeEvent]) {
      const [x, y] = toPage(ev);
      if (tool === 'eraser') erase(x, y);
      else l.points.push([x, y, ev.pressure, Math.round(performance.now() - l.began)]);
    }
    redraw();
  };
  const up = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const l = live.current;
    if (!l || l.pointerId !== e.pointerId) return;
    live.current = null;
    if (tool === 'eraser') {
      const ids = [...erased.current].filter((id) => strokes.some((s) => s.id === id));
      if (ids.length) onErase(ids);
    } else if (l.points.length) {
      const round = (p: InkPoint): InkPoint => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10, Math.round(Math.min(1, Math.max(0, p[2])) * 100) / 100, p[3]];
      onStroke({ points: simplifyStroke(l.points).map(round), color, width }, l.t);
    }
    redraw();
  };

  return (
    <div className="ink">
      {!readOnly && (
      <div className="ink-tools" role="toolbar" aria-label={t('meeting.ink')}>
        <Track className="segmented" role="group">
          <button type="button" className={tool === 'pen' ? 'on' : ''} aria-pressed={tool === 'pen'} title={t('meeting.pen')} aria-label={t('meeting.pen')} onClick={() => setTool('pen')}>
            <PenLine size={15} />
          </button>
          <button type="button" className={tool === 'eraser' ? 'on' : ''} aria-pressed={tool === 'eraser'} title={t('meeting.eraser')} aria-label={t('meeting.eraser')} onClick={() => setTool('eraser')}>
            <Eraser size={15} />
          </button>
          {onSelect && (
            <button type="button" className={tool === 'select' ? 'on' : ''} aria-pressed={tool === 'select'} title={t('meeting.select')} aria-label={t('meeting.select')} onClick={() => setTool('select')}>
              <MousePointer2 size={15} />
            </button>
          )}
        </Track>
        <div className="ink-swatches">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className={`ink-swatch${c === color ? ' on' : ''}`}
              style={{ background: shown(c) }}
              aria-label={t('meeting.color', { color: c })}
              aria-pressed={c === color}
              onClick={() => {
                setColor(c);
                setTool('pen');
              }}
            />
          ))}
        </div>
        <Track className="segmented" role="group">
          {WIDTHS.map((w) => (
            <button key={w} type="button" className={w === width ? 'on' : ''} aria-pressed={w === width} aria-label={t('meeting.width', { width: w })} title={t('meeting.width', { width: w })} onClick={() => setWidth(w)}>
              <span className="ink-dot" style={{ width: w * 2 + 2, height: w * 2 + 2 }} />
            </button>
          ))}
        </Track>
        {penSeen && <span className="small-note">{t('meeting.penOnly')}</span>}
      </div>
      )}
      <canvas
        ref={canvas}
        className={`ink-sheet ${readOnly ? 'read-only' : `tool-${tool}`}`}
        style={sheetHeight === PAGE_H ? undefined : { aspectRatio: `${PAGE_W} / ${sheetHeight}` }}
        role="img"
        aria-label={label ?? t('meeting.ink')}
        {...(readOnly ? {} : { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up })}
      />
    </div>
  );
}
