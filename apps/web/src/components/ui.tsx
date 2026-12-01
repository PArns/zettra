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
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { useI18n, useT, LOCALES, type Locale } from '../i18n';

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
  const label = status === 'ready' ? t('status.ready') : status === 'ingesting' ? t('status.ingesting') : status === 'failed' ? t('status.failed') : status;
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
 * The living background behind the glass: slow turquoise and blue light under a fine dot grid.
 * Purely decorative; motion stops under prefers-reduced-motion.
 */
export function Ambient() {
  return (
    <div className="ambient" aria-hidden="true">
      <span />
      <span />
      <span />
      <span />
      <i />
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
  children,
}: {
  icon: LucideIcon;
  title: ReactNode;
  lead?: ReactNode;
  kicker?: ReactNode;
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
      </div>
      {lead && <p className="page-lead">{lead}</p>}
      {children}
    </header>
  );
}

/** DE | EN segmented switch; the choice is persisted by the i18n provider. */
export function LanguageSwitch() {
  const { locale, setLocale, t } = useI18n();
  return (
    <div className="segmented" role="group" aria-label={t('common.language')}>
      {LOCALES.map((l: Locale) => (
        <button key={l} type="button" className={l === locale ? 'on' : ''} aria-pressed={l === locale} onClick={() => setLocale(l)} lang={l}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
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
type Toast = { id: number; text: string };
const ToastContext = createContext<(text: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3500);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
