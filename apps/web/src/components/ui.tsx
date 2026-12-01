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
  const label = status === 'ready' ? 'Fertig' : status === 'ingesting' ? 'In Arbeit' : status === 'failed' ? 'Fehler' : status;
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
      <div className="toasts">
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
