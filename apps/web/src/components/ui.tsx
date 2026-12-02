import {
  AudioLines,
  Building2,
  Calendar,
  Layers,
  ListChecks,
  FileText,
  Folder,
  Hash,
  Image,
  Mail,
  StickyNote,
  Tag,
  User,
  type LucideIcon,
} from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode, type RefObject } from 'react';
import { Ellipsis } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useI18n, useT, LOCALES, type Locale } from '../i18n';
import { statusLabel } from '../lib/format';
import { setTheme, THEMES, useTheme, type Theme } from '../lib/theme';
import { roveFocus } from '../lib/keys';
import { isTopLayer, popLayer, pushLayer } from '../lib/layers';

export function iconFor(type: string, contentKind?: string | null): LucideIcon {
  if (type === 'email') return Mail;
  if (type === 'note') return StickyNote;
  if (type === 'person') return User;
  if (type === 'topic') return Folder;
  if (type === 'tag') return Hash;
  if (type === 'event') return Calendar;
  if (contentKind === 'image') return Image;
  if (contentKind === 'audio' || contentKind === 'video' || type === 'transcript') return AudioLines;
  if (type === 'case') return Tag;
  if (type === 'org') return Building2;
  if (type === 'task') return ListChecks;
  if (type === 'domain') return Layers;
  return FileText;
}

export function NodeIcon({ type, kind, size = 16 }: { type: string; kind?: string | null; size?: number }) {
  const Icon = iconFor(type, kind);
  return <Icon size={size} />;
}

export function StatusPill({ status }: { status: string }) {
  const t = useT();
  const label = statusLabel(status);
  return <span className={`status ${status}`}>{label}</span>;
}

/** Renders `««term»»` markers from the search API as <mark> without using innerHTML. */
export function Highlighted({ text }: { text: string }) {
  const parts = text.split(/(««[^»]*»»)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith('««') && p.endsWith('»»') ? <mark key={i}>{p.slice(2, -2)}</mark> : <span key={i}>{p}</span>,
      )}
    </>
  );
}

/**
 * Zettra's mark: a drop of glass (a squircle filled turquoise → blue, with a specular highlight)
 * and a white thread running between two notes in the shape of a Z: the links Zia draws.
 * The favicon in index.html is the same drawing.
 */
export function BrandMark({ className = 'brand-mark' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="zm-fill" x1="4" y1="2" x2="28" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#2FD4C8" />
          <stop offset=".55" stopColor="#1E9BEF" />
          <stop offset="1" stopColor="#2F5BEA" />
        </linearGradient>
        <linearGradient id="zm-shine" x1="16" y1="1" x2="16" y2="17" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#fff" stopOpacity=".55" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d="M16 1.5c9.2 0 14.5 5.3 14.5 14.5S25.2 30.5 16 30.5 1.5 25.2 1.5 16 6.8 1.5 16 1.5z" fill="url(#zm-fill)" />
      <path d="M16 2.6c6.4 0 11.2 2.3 12.9 7.4C25 8.6 20.7 8 16 8S7 8.6 3.1 10C4.8 4.9 9.6 2.6 16 2.6z" fill="url(#zm-shine)" />
      <path d="M10 11.5h11L10.5 21h11.5" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="10" cy="11.5" r="2.3" fill="#fff" />
      <circle cx="22" cy="21" r="2.3" fill="#fff" />
    </svg>
  );
}

/**
 * The living background behind the frosted glass: three turquoise and blue colour fields under a
 * strong gaussian blur. Purely decorative; motion stops under prefers-reduced-motion.
 */
export function Ambient() {
  return (
    <div className="ambient" aria-hidden="true">
      <span />
      <span />
      <span />
    </div>
  );
}

/** The lockup: the slip mark and the serif wordmark. */
export function Brand({ markOnly = false }: { markOnly?: boolean }) {
  return (
    <span className="brand">
      <BrandMark />
      {!markOnly && (
        <span className="brand-word" aria-hidden="true">
          Zettra
        </span>
      )}
      <span className="sr-only">Zettra</span>
    </span>
  );
}

/** A page's opening: a small-caps kicker, the icon, the serif title and an optional lead line. */
export function PageHeader({
  icon: Icon,
  title,
  lead,
  kicker,
  actions,
  children,
}: {
  icon: LucideIcon;
  title: ReactNode;
  lead?: ReactNode;
  kicker?: ReactNode;
  /** Page-level buttons, on the right of the title row. */
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="page-head">
      {kicker && <div className="kicker">{kicker}</div>}
      <div className="page-head-row">
        <span className="page-icon">
          <Icon />
        </span>
        <h1 className="page-title">{title}</h1>
        {actions && <div className="page-head-actions">{actions}</div>}
      </div>
      {lead && <p className="page-lead">{lead}</p>}
      {children}
    </header>
  );
}

/**
 * The shared track for segmented controls and tabs: equal-width segments and one thumb that slides
 * to the active child (`.on`, `.active`, `aria-pressed` or `aria-selected`). Only transform and
 * width animate, and the text keeps its weight, so switching never shifts the layout.
 */
export function Track({ className = '', children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const on = el.querySelector<HTMLElement>(':scope > .on, :scope > .active, :scope > [aria-pressed="true"], :scope > [aria-selected="true"]');
      el.style.setProperty('--thumb-o', on ? '1' : '0');
      // One tab stop per track (the active segment); ←/→ move between segments.
      for (const b of segments(el)) b.tabIndex = !on || b === on ? 0 : -1;
      if (!on) return;
      el.style.setProperty('--thumb-x', `${on.offsetLeft}px`);
      el.style.setProperty('--thumb-w', `${on.offsetWidth}px`);
    };
    place();
    // The first placement must not slide in from the left edge.
    requestAnimationFrame(() => el.classList.add('track-ready'));
    const ro = new ResizeObserver(place);
    ro.observe(el);
    const mo = new MutationObserver(place);
    mo.observe(el, { subtree: true, attributes: true, attributeFilter: ['class', 'aria-pressed', 'aria-selected'], childList: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, []);
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    rest.onKeyDown?.(e);
    if (e.defaultPrevented || e.target === e.currentTarget || e.altKey || e.metaKey || e.ctrlKey) return;
    // Arrow keys select like a radio group: focus moves and the segment is chosen.
    roveFocus(e, segments(e.currentTarget), { orientation: 'horizontal', wrap: true })?.click();
  };
  return (
    <div ref={ref} className={`track ${className}`} {...rest} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}

function segments(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>(':scope > button:not([disabled]), :scope > a[href]')];
}

const THEME_LABEL = { dark: 'common.themeDark', light: 'common.themeLight', system: 'common.themeSystem' } as const;

/** Dunkel · Hell · System; switches at once and remembers it in this browser. `onPick` also saves it to the account. */
export function ThemeSwitch({ onPick }: { onPick?: (theme: Theme) => void }) {
  const t = useT();
  const { theme } = useTheme();
  return (
    <Track className="segmented" role="group" aria-label={t('common.theme')}>
      {THEMES.map((x) => (
        <button
          key={x}
          type="button"
          className={x === theme ? 'on' : ''}
          aria-pressed={x === theme}
          onClick={() => {
            setTheme(x);
            onPick?.(x);
          }}
        >
          {t(THEME_LABEL[x])}
        </button>
      ))}
    </Track>
  );
}

/** DE | EN segmented switch; the choice is persisted by the i18n provider. */
export function LanguageSwitch() {
  const { locale, setLocale, t } = useI18n();
  return (
    <Track className="segmented" role="group" aria-label={t('common.language')}>
      {LOCALES.map((l: Locale) => (
        <button key={l} type="button" className={l === locale ? 'on' : ''} aria-pressed={l === locale} onClick={() => setLocale(l)} lang={l}>
          {l.toUpperCase()}
        </button>
      ))}
    </Track>
  );
}

/** A number that ticks up to its value (or snaps there under reduced motion). */
export function CountUp({ value, format = String, ms = 700 }: { value: number; format?: (n: number) => string; ms?: number }) {
  const [shown, setShown] = useState(value);
  const from = useRef(0);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(value);
      return;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / ms);
      const eased = 1 - (1 - p) ** 3;
      setShown(a + (value - a) * eased);
      if (p < 1) raf = requestAnimationFrame(step);
      else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return <>{format(Math.round(shown * 100) / 100)}</>;
}

/**
 * Optimistic removal with an exit animation: `remove(id)` marks a row as leaving (it plays the
 * `.leaving` animation), then hides it; `restore(id)` brings it back after an error.
 */
export function useLeaving(ms = 220) {
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const remove = useCallback(
    (id: string) => {
      const quick = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      setLeaving((s) => new Set(s).add(id));
      setTimeout(() => setGone((s) => new Set(s).add(id)), quick ? 0 : ms);
    },
    [ms],
  );
  const restore = useCallback((id: string) => {
    const drop = (s: ReadonlySet<string>) => {
      const next = new Set(s);
      next.delete(id);
      return next;
    };
    setLeaving(drop);
    setGone(drop);
  }, []);
  return { leaving, gone, remove, restore };
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal behaviour for a dialog element: focus moves into it (unless something inside already has
 * it), Tab stays inside, Escape closes, and focus returns to the trigger when it closes.
 */
export function useDialog(ref: React.RefObject<HTMLElement | null>, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  // The opener is read on the first render, before an autoFocus inside the dialog moves the focus.
  const [opener] = useState(() => (typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null)));
  useEffect(() => {
    const el = ref.current;
    const trigger = opener;
    const token = pushLayer();
    if (el && !el.contains(document.activeElement)) {
      // A field takes the focus; without one the dialog itself does, never its first button (a
      // close button would open with a focus ring and its tooltip). Tab then reaches the buttons.
      const field = el.querySelector<HTMLElement>('[autofocus], input, textarea, select');
      if (field) field.focus();
      else {
        if (!el.hasAttribute('tabindex')) el.tabIndex = -1;
        el.dataset.focusHost = '';
        el.focus({ preventScroll: true });
      }
    }
    const onKey = (e: KeyboardEvent) => {
      // Only the topmost dialog handles keys (a dialog opened from a side panel closes alone).
      if (!el || !isTopLayer(token)) return;
      if (e.key === 'Escape') {
        if (editorPopupOpen()) return;
        e.stopPropagation();
        close.current();
      } else if (e.key === 'Tab') {
        const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null && x.tabIndex >= 0);
        if (!items.length) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        if (e.shiftKey && (document.activeElement === first || document.activeElement === el)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      popLayer(token);
      document.removeEventListener('keydown', onKey, true);
      if (trigger && document.contains(trigger)) trigger.focus();
    };
  }, [ref]);
}

/**
 * Renders a modal at the end of <body>. Inside a glass ancestor (the sidebar has a backdrop filter)
 * a fixed overlay would be clipped to that ancestor and its own blur would only see it.
 */
export function Portal({ children }: { children: ReactNode }) {
  return createPortal(children, document.body);
}

/** An editor's "/" or "@" popup takes the Escape itself (it closes first, the dialog stays). */
function editorPopupOpen(): boolean {
  return !!document.querySelector('.ed-menu');
}

/**
 * A layer that is not a modal (a menu, a popover, an answer panel): while `open` it is on the layer
 * stack, so Escape closes only the topmost layer and global shortcuts stay quiet.
 */
export function useLayer(open: boolean, onEscape: () => void) {
  const esc = useRef(onEscape);
  esc.current = onEscape;
  useEffect(() => {
    if (!open) return;
    const token = pushLayer();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !isTopLayer(token) || editorPopupOpen()) return;
      e.stopPropagation();
      esc.current();
    };
    document.addEventListener('keydown', key, true);
    return () => {
      popLayer(token);
      document.removeEventListener('keydown', key, true);
    };
  }, [open]);
}

/**
 * Closes a popover on a click outside `ref` or on Escape, while `open`. Escape hands the focus
 * back to the popover's trigger (`[aria-haspopup]` or `[aria-expanded]` inside `ref`).
 */
export function useDismiss(open: boolean, close: () => void, ref: RefObject<HTMLElement | null>) {
  useLayer(open, () => {
    close();
    ref.current?.querySelector<HTMLElement>('[aria-haspopup], [aria-expanded]')?.focus();
  });
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close();
    window.addEventListener('mousedown', away);
    return () => window.removeEventListener('mousedown', away);
  }, [open, close, ref]);
}

/**
 * Keyboard for a `role="menu"` list: focus goes to the first item when it opens, ↑/↓/Home/End
 * move (wrapping), Tab closes it. Spread the result on the menu element.
 */
export function useMenuKeys(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) menuItems(ref.current)[0]?.focus({ preventScroll: true });
  }, [open]);
  return {
    ref,
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key === 'Tab') close();
      else roveFocus(e, menuItems(e.currentTarget), { wrap: true });
    },
  };
}

function menuItems(el: HTMLElement | null): HTMLElement[] {
  return el ? [...el.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])')] : [];
}

/** Rarely used actions behind a "…" button, so the visible row keeps only what matters. */
/** `tabIndex` -1 keeps the trigger out of the tab order where its row has its own key to open it. */
export function MoreMenu({ items, tabIndex }: { items: Array<{ icon: LucideIcon; label: string; onSelect: () => void; danger?: boolean }>; tabIndex?: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, ref);
  const keys = useMenuKeys(open, close);
  return (
    <div className="menu-wrap" ref={ref}>
      <button
        type="button"
        className="icon-btn"
        aria-label={t('common.moreActions')}
        title={t('common.moreActions')}
        aria-haspopup="menu"
        aria-expanded={open}
        tabIndex={tabIndex}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          // ↓ opens the menu as well (focus lands on its first item).
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <Ellipsis />
      </button>
      {open && (
        <div className="menu menu-icons" role="menu" {...keys}>
          {items.map(({ icon: Icon, label, onSelect, danger }) => (
            <button
              key={label}
              type="button"
              className={danger ? 'danger' : undefined}
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                setOpen(false);
                // The menu (and the focused item) is gone: keep the focus on the trigger.
                ref.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus();
                onSelect();
              }}
            >
              <Icon /> {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * An editable page title that wraps like a heading instead of being clipped like an input: a
 * one-line textarea that grows with its text. Enter commits (blur); line breaks are not kept.
 */
export function TitleField({ value, onChange, onCommit, onEscape, label, placeholder }: { value: string; onChange: (v: string) => void; onCommit: () => void; onEscape?: () => void; label: string; placeholder: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value]);
  return (
    <textarea
      ref={ref}
      rows={1}
      className="title-input"
      value={value}
      placeholder={placeholder}
      aria-label={label}
      onChange={(e) => onChange(e.target.value.replace(/\s*\n\s*/g, ' '))}
      onBlur={onCommit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') onEscape?.();
      }}
    />
  );
}

/** A page-shaped placeholder while the first data loads: title, a line and a few rows. */
export function PageSkeleton() {
  const t = useT();
  return (
    <div className="page" aria-busy="true">
      <span className="sr-only">{t('common.loading')}</span>
      <span className="skeleton" style={{ width: 44, height: 44, borderRadius: 14 }} />
      <span className="skeleton" style={{ width: 'min(420px, 80%)', height: 38, margin: '16px 0 12px' }} />
      <span className="skeleton" style={{ width: 'min(620px, 95%)', height: 16, marginBottom: 28 }} />
      {[0, 1, 2, 3, 4].map((i) => (
        <span key={i} className="skeleton skeleton-row" style={{ opacity: 1 - i * 0.15 }} />
      ))}
    </div>
  );
}

// ---- Toasts -------------------------------------------------------------------------------
/** An optional button in a toast, e.g. "Öffnen" after saving a note. */
export type ToastAction = { label: string; run: () => void };
type Toast = { id: number; text: string; action?: ToastAction; leaving?: boolean };
const ToastContext = createContext<(text: string, action?: ToastAction) => void>(() => {});
/** Toasts stay a little longer when they offer an action. */
const TOAST_MS = 3500;
const TOAST_ACTION_MS = 6000;
const TOAST_EXIT_MS = 220;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => {
    setToasts((t) => t.map((x) => (x.id === id ? { ...x, leaving: true } : x)));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), TOAST_EXIT_MS);
  }, []);
  const push = useCallback(
    (text: string, action?: ToastAction) => {
      const id = Date.now() + Math.random();
      setToasts((t) => [...t, { id, text, ...(action ? { action } : {}) }]);
      setTimeout(() => dismiss(id), action ? TOAST_ACTION_MS : TOAST_MS);
    },
    [dismiss],
  );
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.leaving ? 'leaving' : ''}`}>
            <span className="toast-text">{t.text}</span>
            {t.action && (
              <button
                type="button"
                className="toast-action"
                onClick={() => {
                  t.action!.run();
                  dismiss(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
