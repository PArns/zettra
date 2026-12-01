import { ChevronDown, ChevronUp, Download, ExternalLink, Lock, Maximize2, Minimize2, MoveHorizontal, PanelLeft, RotateCw, Scan, Search, X, ZoomIn, ZoomOut, FileWarning } from 'lucide-react';
import { getDocument, GlobalWorkerOptions, PixelsPerInch, TextLayer, VerbosityLevel, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import type { TextContent, TextItem } from 'pdfjs-dist/types/src/display/api';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useT } from '../../i18n';
import { MoreMenu } from '../ui';
import { clampPage, clampZoom, findMatches, fitScale, hlProbe, joinItems, nextZoom, outputScale, splitRange, stepHit, type FitMode } from './math';

GlobalWorkerOptions.workerSrc = workerUrl;

/** One search hit: the page (0-based) and the slices of that page's text items it covers. */
type Hit = { page: number; slices: Array<{ item: number; from: number; to: number }> };
type Zoom = number | FitMode;
type Failure = 'password' | 'broken';

const CSS_UNITS = PixelsPerInch.PDF_TO_CSS_UNITS;
const textItems = (c: TextContent) => c.items.filter((i): i is TextItem => 'str' in i);

/**
 * PDF viewer on pdf.js: canvas pages rendered lazily as they scroll into view, a selectable text
 * layer (native find works on rendered pages), thumbnails, search, zoom, rotation and fullscreen.
 * No iframe, no annotation/form layer, no XFA, no document scripts.
 */
export default function PdfViewer({ url, name, hl }: { url: string; name: string; hl: string | null }) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pagesEl = useRef<HTMLDivElement>(null);
  const pageEls = useRef<Array<HTMLDivElement | null>>([]);
  const [doc, setDoc] = useState<{ pdf: PDFDocumentProxy; pages: PDFPageProxy[] } | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [zoom, setZoom] = useState<Zoom>('width');
  const [rotation, setRotation] = useState(0);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [current, setCurrent] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [thumbs, setThumbs] = useState(() => window.matchMedia('(min-width: 1100px)').matches);
  const [full, setFull] = useState(false);
  const probe = hlProbe(hl);
  const [searchOpen, setSearchOpen] = useState(!!probe);
  const [query, setQuery] = useState(probe);
  const [hits, setHits] = useState<Hit[]>([]);
  const [activeHit, setActiveHit] = useState(-1);
  const texts = useRef(new Map<number, Promise<TextContent>>());

  // Load the document. pdf.js runs no document JavaScript without its scripting sandbox, which we
  // never load; XFA is off and no annotation layer is built, so forms stay inert.
  // (pdf.js 5+ removed `isEvalSupported`: font rendering no longer uses eval.)
  useEffect(() => {
    const task = getDocument({ url, enableXfa: false, verbosity: VerbosityLevel.ERRORS });
    let dead = false;
    task.promise.then(
      async (pdf) => {
        // shortcut: fetches every page proxy up front (cheap, sizes only); for 1000+ page files load sizes lazily.
        const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)));
        if (!dead) setDoc({ pdf, pages });
      },
      (err: { name?: string }) => !dead && setFailure(err?.name === 'PasswordException' ? 'password' : 'broken'),
    );
    return () => {
      dead = true;
      void task.destroy();
    };
  }, [url]);

  const getText = useCallback(
    (i: number) => {
      let p = texts.current.get(i);
      if (!p && doc) texts.current.set(i, (p = doc.pages[i]!.getTextContent()));
      return p!;
    },
    [doc],
  );

  // Box size drives the fit modes.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc]);

  const first = doc?.pages[0];
  const base = useMemo(() => {
    if (!first) return { w: 0, h: 0 };
    const vp = first.getViewport({ scale: CSS_UNITS, rotation: (first.rotate + rotation) % 360 });
    return { w: vp.width, h: vp.height };
  }, [first, rotation]);
  const scale = typeof zoom === 'number' ? zoom : fitScale(zoom, box, base, 16);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  // Keep the point in the middle of the view in place across zoom and rotation.
  const anchor = useRef({ x: 0.5, y: 0 });
  const remember = () => {
    const el = scroller.current;
    if (!el || el.scrollHeight === 0) return;
    anchor.current = { x: (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth, y: (el.scrollTop + el.clientHeight / 2) / el.scrollHeight };
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = anchor.current.y * el.scrollHeight - el.clientHeight / 2;
    el.scrollLeft = anchor.current.x * el.scrollWidth - el.clientWidth / 2;
  }, [scale, rotation]);

  const zoomTo = (z: Zoom) => {
    remember();
    setZoom(z);
  };
  const zoomStep = (dir: 1 | -1) => zoomTo(nextZoom(scaleRef.current, dir));

  const gotoPage = (n: number) => {
    if (!doc) return;
    const p = clampPage(n, doc.pages.length);
    const el = pageEls.current[p - 1];
    if (el && scroller.current) scroller.current.scrollTop = el.offsetTop - 8;
    setCurrent(p);
    setPageInput(String(p));
  };

  const onScroll = () => {
    remember();
    const el = scroller.current;
    if (!el || !doc) return;
    const line = el.scrollTop + el.clientHeight * 0.4;
    let p = 1;
    pageEls.current.forEach((pe, i) => {
      if (pe && pe.offsetTop <= line) p = i + 1;
    });
    if (p !== current) {
      setCurrent(p);
      setPageInput(String(p));
    }
  };

  // Search over all pages' text; debounced while typing.
  useEffect(() => {
    if (!doc || !searchOpen || !query.trim()) {
      setHits([]);
      setActiveHit(-1);
      return;
    }
    let dead = false;
    const timer = window.setTimeout(async () => {
      const all = await Promise.all(doc.pages.map((_, i) => getText(i)));
      if (dead) return;
      const found: Hit[] = [];
      all.forEach((content, page) => {
        const items = textItems(content);
        const { text, starts } = joinItems(items);
        const lengths = items.map((i) => i.str.length);
        for (const [s, e] of findMatches(text, query)) found.push({ page, slices: splitRange(starts, lengths, s, e) });
      });
      setHits(found);
      setActiveHit(found.length ? 0 : -1);
      if (found[0]) gotoPage(found[0].page + 1);
    }, 200);
    return () => {
      dead = true;
      window.clearTimeout(timer);
    };
    // gotoPage only reads refs and doc.
  }, [doc, query, searchOpen, getText]);

  const stepSearch = (dir: 1 | -1) => {
    const next = stepHit(activeHit, hits.length, dir);
    setActiveHit(next);
    if (hits[next]) gotoPage(hits[next].page + 1);
  };

  const hitsByPage = useMemo(() => {
    const m = new Map<number, Hit[]>();
    for (const h of hits) m.set(h.page, [...(m.get(h.page) ?? []), h]);
    return m;
  }, [hits]);

  // Fullscreen: the native API where it exists, plus a fixed overlay (iPhone has no element fullscreen).
  const toggleFull = () => {
    if (!full) {
      setFull(true);
      root.current?.requestFullscreen?.().catch(() => {});
    } else {
      setFull(false);
      if (document.fullscreenElement) void document.exitFullscreen();
    }
    root.current?.focus();
  };
  useEffect(() => {
    if (!full) return;
    const change = () => !document.fullscreenElement && setFull(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      setFull(false);
      if (document.fullscreenElement) void document.exitFullscreen();
    };
    document.addEventListener('fullscreenchange', change);
    window.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('fullscreenchange', change);
      window.removeEventListener('keydown', esc);
    };
  }, [full]);

  // Pinch (touch) and ctrl/⌘ + wheel (trackpad pinch): preview with a CSS transform, then commit.
  useEffect(() => {
    const el = scroller.current;
    const inner = pagesEl.current;
    if (!el || !inner) return;
    let pinch: { d: number; s: number; ratio: number } | null = null;
    const dist = (e: TouchEvent) => Math.hypot(e.touches[0]!.clientX - e.touches[1]!.clientX, e.touches[0]!.clientY - e.touches[1]!.clientY);
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      pinch = { d: dist(e), s: scaleRef.current, ratio: 1 };
      const r = inner.getBoundingClientRect();
      inner.style.transformOrigin = `${(e.touches[0]!.clientX + e.touches[1]!.clientX) / 2 - r.left}px ${(e.touches[0]!.clientY + e.touches[1]!.clientY) / 2 - r.top}px`;
    };
    const move = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      pinch.ratio = clampZoom(pinch.s * (dist(e) / pinch.d)) / pinch.s;
      inner.style.transform = `scale(${pinch.ratio})`;
    };
    const end = () => {
      if (!pinch) return;
      const z = pinch.s * pinch.ratio;
      pinch = null;
      inner.style.transform = '';
      zoomTo(clampZoom(z));
    };
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomTo(clampZoom(scaleRef.current * Math.exp(-e.deltaY * 0.01)));
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
      el.removeEventListener('wheel', wheel);
    };
  }, [doc]);

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input')) return;
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') gotoPage(current - 1);
    else if (e.key === 'ArrowRight' || e.key === 'PageDown') gotoPage(current + 1);
    else if (e.key === '+' || e.key === '=') zoomStep(1);
    else if (e.key === '-') zoomStep(-1);
    else return;
    e.preventDefault();
  };

  const total = doc?.pages.length ?? 0;
  const zoomLabel = `${Math.round(scale * 100)} %`;
  const rotate = () => {
    remember();
    setRotation((r) => (r + 90) % 360);
  };
  const tool = (label: string, Icon: typeof X, onClick: () => void, opts: { pressed?: boolean; cls?: string; disabled?: boolean } = {}) => (
    <button type="button" className={`icon-btn ${opts.cls ?? ''}`} title={label} aria-label={label} aria-pressed={opts.pressed} disabled={opts.disabled ?? !doc} onClick={onClick}>
      <Icon />
    </button>
  );

  if (failure)
    return (
      <div className="dv-box dv-error" role="status">
        {failure === 'password' ? <Lock /> : <FileWarning />}
        <b>{failure === 'password' ? t('viewer.passwordTitle') : t('viewer.brokenTitle')}</b>
        <span className="faint">{failure === 'password' ? t('viewer.passwordBody') : t('viewer.brokenBody')}</span>
        <a className="btn" href={url} download>
          <Download /> {t('viewer.download')}
        </a>
      </div>
    );

  return (
    <div ref={root} className={`dv-box dv-pdf ${full ? 'is-full' : ''}`} tabIndex={-1} onKeyDown={onKey} role="region" aria-label={name}>
      <div className="dv-bar">
        {total > 1 && tool(t('viewer.thumbnails'), PanelLeft, () => setThumbs((v) => !v), { pressed: thumbs, cls: 'dv-wide' })}
        <form
          className="dv-pageno"
          onSubmit={(e) => {
            e.preventDefault();
            gotoPage(Number(pageInput));
          }}
        >
          <input
            className="field"
            inputMode="numeric"
            value={pageInput}
            aria-label={t('viewer.pageInput')}
            disabled={!doc}
            onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
            onBlur={() => setPageInput(String(current))}
          />
          <span className="faint tabular">{t('viewer.pageOf', { total: total || '–' })}</span>
        </form>
        <span className="dv-sep dv-wide" />
        {tool(t('viewer.zoomOut'), ZoomOut, () => zoomStep(-1), { cls: 'dv-wide' })}
        <span className="dv-zoom tabular dv-wide" aria-label={t('viewer.zoomLevel')}>
          {doc ? zoomLabel : ''}
        </span>
        {tool(t('viewer.zoomIn'), ZoomIn, () => zoomStep(1), { cls: 'dv-wide' })}
        {tool(t('viewer.fitWidth'), MoveHorizontal, () => zoomTo('width'), { pressed: zoom === 'width', cls: 'dv-wide' })}
        {tool(t('viewer.fitPage'), Scan, () => zoomTo('page'), { pressed: zoom === 'page', cls: 'dv-wide' })}
        <span className="dv-spacer" />
        {tool(t('viewer.search'), Search, () => setSearchOpen((v) => !v), { pressed: searchOpen })}
        {tool(t('viewer.rotate'), RotateCw, rotate, { cls: 'dv-wide' })}
        <a className="icon-btn dv-wide" href={url} download title={t('viewer.download')} aria-label={t('viewer.download')}>
          <Download />
        </a>
        <a className="icon-btn dv-wide" href={url} target="_blank" rel="noopener noreferrer" title={t('viewer.openTab')} aria-label={t('viewer.openTab')}>
          <ExternalLink />
        </a>
        {tool(full ? t('viewer.exitFullscreen') : t('viewer.fullscreen'), full ? Minimize2 : Maximize2, toggleFull, { disabled: false })}
        <span className="dv-narrow">
          <MoreMenu
            items={[
              { icon: ZoomIn, label: t('viewer.zoomIn'), onSelect: () => zoomStep(1) },
              { icon: ZoomOut, label: t('viewer.zoomOut'), onSelect: () => zoomStep(-1) },
              { icon: MoveHorizontal, label: t('viewer.fitWidth'), onSelect: () => zoomTo('width') },
              { icon: Scan, label: t('viewer.fitPage'), onSelect: () => zoomTo('page') },
              { icon: RotateCw, label: t('viewer.rotate'), onSelect: rotate },
              { icon: Download, label: t('viewer.download'), onSelect: () => clickLink(url, true) },
              { icon: ExternalLink, label: t('viewer.openTab'), onSelect: () => clickLink(url, false) },
            ]}
          />
        </span>
      </div>
      {searchOpen && (
        <SearchBar
          query={query}
          setQuery={setQuery}
          count={hits.length}
          active={activeHit}
          onStep={stepSearch}
          onClose={() => {
            setSearchOpen(false);
            root.current?.focus();
          }}
        />
      )}
      <div className="dv-main">
        {doc && thumbs && total > 1 && <Thumbs pages={doc.pages} rotation={rotation} current={current} onPick={gotoPage} />}
        <div ref={scroller} className="dv-scroll" onScroll={onScroll}>
          <div ref={pagesEl} className="dv-pages">
            {!doc && <div className="dv-skel-page skeleton" />}
            {doc?.pages.map((page, i) => (
              <PdfPage
                key={i}
                page={page}
                index={i}
                scale={scale * CSS_UNITS}
                rotation={rotation}
                root={scroller}
                getText={getText}
                hits={hitsByPage.get(i)}
                active={hits[activeHit]?.page === i ? hits[activeHit] : undefined}
                label={t('viewer.thumbPage', { page: i + 1 })}
                elRef={(el) => {
                  pageEls.current[i] = el;
                }}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function clickLink(href: string, download: boolean) {
  const a = document.createElement('a');
  a.href = href;
  if (download) a.download = '';
  else {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  a.click();
}

function SearchBar(p: { query: string; setQuery: (q: string) => void; count: number; active: number; onStep: (d: 1 | -1) => void; onClose: () => void }) {
  const t = useT();
  return (
    <div className="dv-search" role="search">
      <Search size={15} className="faint" />
      <input
        className="dv-search-input"
        autoFocus={!p.query}
        value={p.query}
        placeholder={t('viewer.searchPlaceholder')}
        aria-label={t('viewer.search')}
        onChange={(e) => p.setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            p.onStep(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            p.onClose();
          }
        }}
      />
      <span className="dv-search-count faint tabular" aria-live="polite">
        {p.query.trim() ? (p.count ? t('viewer.hits', { current: p.active + 1, total: p.count }) : t('viewer.noHits')) : ''}
      </span>
      <Btn label={t('viewer.prevHit')} onClick={() => p.onStep(-1)} disabled={!p.count}>
        <ChevronUp />
      </Btn>
      <Btn label={t('viewer.nextHit')} onClick={() => p.onStep(1)} disabled={!p.count}>
        <ChevronDown />
      </Btn>
      <Btn label={t('viewer.closeSearch')} onClick={p.onClose}>
        <X />
      </Btn>
    </div>
  );
}

function Btn({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" className="icon-btn" title={label} aria-label={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

/** Calls back once the element comes within a screen of the scroll box (and when it leaves again). */
function useNear(el: React.RefObject<HTMLElement | null>, root: React.RefObject<HTMLElement | null>, margin = '150% 0px') {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!el.current) return;
    const io = new IntersectionObserver(([e]) => setNear(!!e?.isIntersecting), { root: root.current, rootMargin: margin });
    io.observe(el.current);
    return () => io.disconnect();
  }, [el, root, margin]);
  return near;
}

/** Renders a page into a fresh canvas and swaps it in when done, so zooming never flashes blank. */
function useCanvas(slot: React.RefObject<HTMLElement | null>, page: PDFPageProxy, scale: number, rotation: number, on: boolean) {
  useEffect(() => {
    const host = slot.current;
    if (!host) return;
    if (!on) {
      host.replaceChildren();
      return;
    }
    const vp = page.getViewport({ scale, rotation: (page.rotate + rotation) % 360 });
    const ratio = outputScale(vp.width, vp.height, window.devicePixelRatio || 1);
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width * ratio);
    canvas.height = Math.floor(vp.height * ratio);
    const task = page.render({ canvas, viewport: vp, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined });
    task.promise.then(
      () => host.replaceChildren(canvas),
      () => {
        /* cancelled by a newer render */
      },
    );
    return () => task.cancel();
  }, [slot, page, scale, rotation, on]);
}

const PdfPage = memo(function PdfPage(p: {
  page: PDFPageProxy;
  index: number;
  scale: number;
  rotation: number;
  root: React.RefObject<HTMLDivElement | null>;
  getText: (i: number) => Promise<TextContent>;
  hits: Hit[] | undefined;
  active: Hit | undefined;
  label: string;
  elRef: (el: HTMLDivElement | null) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const textBox = useRef<HTMLDivElement>(null);
  const layer = useRef<TextLayer | null>(null);
  const [textReady, setTextReady] = useState(0);
  const near = useNear(wrap, p.root);
  const vp = useMemo(() => p.page.getViewport({ scale: p.scale, rotation: (p.page.rotate + p.rotation) % 360 }), [p.page, p.scale, p.rotation]);
  useCanvas(slot, p.page, p.scale, p.rotation, near);

  // Text layer, rebuilt per scale; kept when the page scrolls away so native find still sees it.
  useEffect(() => {
    if (!near) return;
    const box = textBox.current!;
    let dead = false;
    let tl: TextLayer | null = null;
    void p.getText(p.index).then((content) => {
      if (dead) return;
      box.replaceChildren();
      tl = new TextLayer({ textContentSource: content, container: box, viewport: vp });
      return tl.render().then(() => {
        if (dead) return;
        layer.current = tl;
        setTextReady((n) => n + 1);
      });
    });
    return () => {
      dead = true;
      tl?.cancel();
    };
  }, [near, vp, p.getText, p.index]);

  // Search highlights: <mark>s inside the text layer's spans; the active one is centred in the scroll box.
  useLayoutEffect(() => {
    const tl = layer.current;
    if (!tl) return;
    const divs = tl.textDivs;
    const strs = tl.textContentItemsStr;
    for (const d of textBox.current!.querySelectorAll('span:has(> mark)')) {
      const i = divs.indexOf(d as HTMLElement);
      if (i >= 0) d.textContent = strs[i] ?? '';
    }
    if (!p.hits) return;
    const byItem = new Map<number, Array<{ from: number; to: number; active: boolean }>>();
    for (const h of p.hits) for (const s of h.slices) byItem.set(s.item, [...(byItem.get(s.item) ?? []), { from: s.from, to: s.to, active: h === p.active }]);
    let activeMark: HTMLElement | null = null;
    for (const [item, parts] of byItem) {
      const div = divs[item];
      const str = strs[item];
      if (!div || str === undefined) continue;
      parts.sort((a, b) => a.from - b.from);
      const frag = document.createDocumentFragment();
      let at = 0;
      for (const part of parts) {
        if (part.from > at) frag.append(str.slice(at, part.from));
        const mark = document.createElement('mark');
        mark.className = part.active ? 'dv-hit active' : 'dv-hit';
        mark.textContent = str.slice(part.from, part.to);
        frag.append(mark);
        if (part.active) activeMark ??= mark;
        at = Math.max(at, part.to);
      }
      if (at < str.length) frag.append(str.slice(at));
      div.replaceChildren(frag);
    }
    const sc = p.root.current;
    if (activeMark && sc) {
      const r = activeMark.getBoundingClientRect();
      const c = sc.getBoundingClientRect();
      sc.scrollTop += r.top - c.top - c.height / 2;
      sc.scrollLeft += r.left - c.left - c.width / 2;
    }
  }, [textReady, p.hits, p.active]);

  return (
    <div
      ref={(el) => {
        wrap.current = el;
        p.elRef(el);
      }}
      className="dv-page"
      role="group"
      aria-label={p.label}
      style={{ width: vp.width, height: vp.height, ['--total-scale-factor' as string]: vp.scale }}
    >
      <div ref={slot} className="dv-canvas" />
      <div ref={textBox} className="textLayer" />
    </div>
  );
});

function Thumbs({ pages, rotation, current, onPick }: { pages: PDFPageProxy[]; rotation: number; current: number; onPick: (n: number) => void }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Scroll the strip only: scrollIntoView would also scroll the window to the viewer.
    const strip = box.current;
    const on = strip?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!strip || !on) return;
    const top = on.getBoundingClientRect().top - strip.getBoundingClientRect().top + strip.scrollTop;
    if (top < strip.scrollTop) strip.scrollTop = top;
    else if (top + on.offsetHeight > strip.scrollTop + strip.clientHeight) strip.scrollTop = top + on.offsetHeight - strip.clientHeight;
  }, [current]);
  return (
    <nav ref={box} className="dv-thumbs" aria-label={t('viewer.thumbnails')}>
      {pages.map((page, i) => (
        <Thumb key={i} page={page} rotation={rotation} root={box} on={i + 1 === current} label={t('viewer.thumbPage', { page: i + 1 })} onClick={() => onPick(i + 1)} n={i + 1} />
      ))}
    </nav>
  );
}

const THUMB_W = 96;

function Thumb({ page, rotation, root, on, label, onClick, n }: { page: PDFPageProxy; rotation: number; root: React.RefObject<HTMLDivElement | null>; on: boolean; label: string; onClick: () => void; n: number }) {
  const btn = useRef<HTMLButtonElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const near = useNear(btn, root, '50% 0px');
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (near) setSeen(true);
  }, [near]);
  const vp1 = page.getViewport({ scale: 1, rotation: (page.rotate + rotation) % 360 });
  const scale = THUMB_W / vp1.width;
  useCanvas(slot, page, scale, rotation, seen);
  return (
    <button ref={btn} type="button" className="dv-thumb" aria-current={on ? 'page' : undefined} title={label} aria-label={label} onClick={onClick}>
      <div ref={slot} className="dv-thumb-img" style={{ width: THUMB_W, height: vp1.height * scale }} />
      <span className="tabular">{n}</span>
    </button>
  );
}
