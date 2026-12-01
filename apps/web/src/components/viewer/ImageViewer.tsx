import { Download, RotateCw, Undo2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../../i18n';
import { Portal } from '../ui';
import { zoomAt } from './math';

/** An image fitted into the viewer box; click or Enter opens the lightbox. */
export function ImageViewer({ url, alt }: { url: string; alt: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // The box takes the image's own aspect ratio (4:3 until it loads), capped by the viewer height,
  // so there is no letterbox; it never grows past the image's natural width.
  // The size is remembered per file, so a second visit has the right box from the first paint.
  const [size, setSize] = useState<{ w: number; h: number } | null>(() => readSize(url));
  const style = { '--ar': size ? size.w / size.h : 4 / 3, '--nw': size ? `${size.w}px` : '100%' } as React.CSSProperties;
  return (
    <>
      <button type="button" className="dv-box dv-image" style={style} title={t('viewer.openImage')} aria-label={t('viewer.openImage')} onClick={() => setOpen(true)}>
        <img src={url} alt={alt} draggable={false} onLoad={(e) => setSize(writeSize(url, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight))} />
      </button>
      {open && <Lightbox url={url} alt={alt} onClose={() => setOpen(false)} />}
    </>
  );
}

const SIZE_KEY = 'zettra.imgSize:';
function readSize(url: string): { w: number; h: number } | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(SIZE_KEY + url) ?? 'null') as { w: number; h: number } | null;
    return v && v.w > 0 && v.h > 0 ? v : null;
  } catch {
    return null;
  }
}
function writeSize(url: string, w: number, h: number) {
  try {
    sessionStorage.setItem(SIZE_KEY + url, JSON.stringify({ w, h }));
  } catch {
    /* storage blocked */
  }
  return { w, h };
}

type View = { scale: number; x: number; y: number };
const HOME: View = { scale: 1, x: 0, y: 0 };

function Lightbox({ url, alt, onClose }: { url: string; alt: string; onClose: () => void }) {
  const t = useT();
  const [view, setView] = useState<View>(HOME);
  const [rot, setRot] = useState(0);
  const viewRef = useRef(view);
  viewRef.current = view;
  const stage = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  // How large the fitted image is against its natural size, so the label shows the real scale.
  const img = useRef<HTMLImageElement>(null);
  const [fit, setFit] = useState(1);
  const measure = () => {
    const el = img.current;
    if (el?.naturalWidth) setFit(el.offsetWidth / el.naturalWidth);
  };
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [rot]);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ view: View; d: number; mid: { x: number; y: number } } | null>(null);

  // Point relative to the stage centre, the origin of the transform.
  const local = (x: number, y: number) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: x - r.left - r.width / 2, y: y - r.top - r.height / 2 };
  };
  const zoomBy = (k: number) => setView((v) => zoomAt(v, v.scale * k, { x: 0, y: 0 }));
  const reset = () => {
    setView(HOME);
    setRot(0);
  };

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeBtn.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === '+' || e.key === '=') zoomBy(1.25);
      else if (e.key === '-') zoomBy(0.8);
      else if (e.key === '0') reset();
      else if (e.key === 'r') setRot((r) => (r + 90) % 360);
    };
    window.addEventListener('keydown', key);
    // Wheel must be non-passive to keep the page from scrolling.
    const el = stage.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const at = local(e.clientX, e.clientY);
      setView((v) => zoomAt(v, v.scale * Math.exp(-e.deltaY * 0.002), at));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      window.removeEventListener('keydown', key);
      el.removeEventListener('wheel', wheel);
      opener?.focus();
    };
  }, []);

  const down = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    start();
  };
  const start = () => {
    const ps = [...pointers.current.values()];
    const mid = ps.length === 2 ? { x: (ps[0]!.x + ps[1]!.x) / 2, y: (ps[0]!.y + ps[1]!.y) / 2 } : ps[0]!;
    const d = ps.length === 2 ? Math.hypot(ps[0]!.x - ps[1]!.x, ps[0]!.y - ps[1]!.y) : 0;
    gesture.current = { view: viewRef.current, d, mid };
  };
  const move = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    const ps = [...pointers.current.values()];
    if (ps.length === 2 && g.d > 0) {
      const d = Math.hypot(ps[0]!.x - ps[1]!.x, ps[0]!.y - ps[1]!.y);
      const mid = { x: (ps[0]!.x + ps[1]!.x) / 2, y: (ps[0]!.y + ps[1]!.y) / 2 };
      const z = zoomAt(g.view, g.view.scale * (d / g.d), local(g.mid.x, g.mid.y));
      setView({ ...z, x: z.x + mid.x - g.mid.x, y: z.y + mid.y - g.mid.y });
    } else if (ps.length === 1 && g.view.scale > 1) {
      setView({ ...g.view, x: g.view.x + ps[0]!.x - g.mid.x, y: g.view.y + ps[0]!.y - g.mid.y });
    }
  };
  const up = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size > 0) start();
    else gesture.current = null;
  };

  const tool = (label: string, Icon: typeof X, onClick: () => void, ref?: React.Ref<HTMLButtonElement>) => (
    <button ref={ref} type="button" className="icon-btn" title={label} aria-label={label} onClick={onClick}>
      <Icon />
    </button>
  );

  return (
    <Portal>
      <div className="dv-lightbox" role="dialog" aria-modal="true" aria-label={alt}>
        <div className="dv-lightbox-bar dv-bar">
          {tool(t('viewer.zoomOut'), ZoomOut, () => zoomBy(0.8))}
          <span className="dv-zoom tabular">{Math.round(view.scale * fit * 100)} %</span>
          {tool(t('viewer.zoomIn'), ZoomIn, () => zoomBy(1.25))}
          {tool(t('viewer.rotate'), RotateCw, () => setRot((r) => (r + 90) % 360))}
          {tool(t('viewer.reset'), Undo2, reset)}
          <a className="icon-btn" href={url} download title={t('viewer.download')} aria-label={t('viewer.download')}>
            <Download />
          </a>
          <span className="dv-sep" />
          {tool(t('viewer.close'), X, onClose, closeBtn)}
        </div>
        <div
          ref={stage}
          className="dv-stage"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onDoubleClick={(e) => {
            const at = local(e.clientX, e.clientY);
            setView((v) => (v.scale > 1 ? HOME : zoomAt(v, 2.5, at)));
          }}
          onClick={(e) => e.target === e.currentTarget && view.scale === 1 && onClose()}
        >
          <img
            ref={img}
            src={url}
            alt={alt}
            draggable={false}
            onLoad={measure}
            className={rot % 180 ? 'rot' : undefined}
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale}) rotate(${rot}deg)`, cursor: view.scale > 1 ? 'grab' : 'zoom-in' }}
          />
        </div>
      </div>
    </Portal>
  );
}
