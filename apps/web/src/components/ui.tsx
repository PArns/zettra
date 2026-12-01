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
 * Zettra's mark: an index slip in ink indigo with a folded corner, and a marigold thread running
 * between two notes in the shape of a Z (filed paper, and the links Jarvis draws between them).
 */
export function BrandMark({ className = 'brand-mark' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 32 32" aria-hidden="true">
      <path d="M7 2.5h13.5l9 9V25a4.5 4.5 0 0 1-4.5 4.5H7A4.5 4.5 0 0 1 2.5 25V7A4.5 4.5 0 0 1 7 2.5z" fill="#4B3FD6" />
      <path d="M20.5 2.5V8a3.5 3.5 0 0 0 3.5 3.5h5.5z" fill="#fff" fillOpacity=".38" />
      <path d="M9 12.5h10.5L9 21.5h12" fill="none" stroke="#F2B035" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="9" cy="12.5" r="2.4" fill="#fff" />
      <circle cx="21" cy="21.5" r="2.4" fill="#fff" />
    </svg>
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
