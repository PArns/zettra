import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlarmClock,
  ArrowRight,
  Bell,
  CalendarClock,
  Check,
  Copy,
  Cpu,
  FileSignature,
  Inbox,
  Link as LinkIcon,
  MessageSquareReply,
  QrCode,
  Search,
  Sparkles,
  Square,
  Upload,
  Volume2,
  Wallet,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type AskResult, type Attention, type Dashboard as DashboardData, type TaskItem } from '../api';
import { useDomain } from '../components/domain';
import { NodeIcon, useToast } from '../components/ui';
import { useUpload } from '../components/useUpload';
import { daysUntil, formatDate, greeting } from '../lib/format';

const eur = (n: number) => `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const HINTS = ['Was muss ich erledigen?', 'Was sind meine Fixkosten?', 'Welche Verträge kann ich kündigen?', 'Wie viel habe ich dieses Jahr für Versicherungen ausgegeben?'];

const BUCKETS: Array<{ key: TaskItem['bucket']; label: string }> = [
  { key: 'overdue', label: 'Überfällig' },
  { key: 'today', label: 'Heute' },
  { key: 'week', label: 'Diese Woche' },
  { key: 'later', label: 'Demnächst' },
  { key: 'undated', label: 'Ohne Datum' },
];

const KIND_ICON = { pay: Wallet, respond: MessageSquareReply, cancel_review: FileSignature, sign: FileSignature, appointment: CalendarClock } as const;

function useSpeech() {
  const [speaking, setSpeaking] = useState(false);
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const speak = (text: string) => {
    if (!supported) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'de-DE';
    u.rate = 1.02;
    const voice = window.speechSynthesis.getVoices().find((v) => v.lang.startsWith('de'));
    if (voice) u.voice = voice;
    u.onend = () => setSpeaking(false);
    u.onerror = () => setSpeaking(false);
    setSpeaking(true);
    window.speechSynthesis.speak(u);
  };
  const stop = () => {
    window.speechSynthesis?.cancel();
    setSpeaking(false);
  };
  useEffect(() => () => window.speechSynthesis?.cancel(), []);
  return { supported, speaking, speak, stop };
}

export function Dashboard() {
  const { domain, domains } = useDomain();
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard, refetchInterval: 5000 });
  const att = useQuery({ queryKey: ['attention', domain], queryFn: () => api.attention(domain), refetchInterval: 5000 });
  const brief = useQuery({ queryKey: ['brief', domain], queryFn: () => api.brief(domain), refetchInterval: 30_000 });
  const speech = useSpeech();
  const domainTitle = domains.find((d) => d.key === domain)?.title;

  const sub = brief.data ? brief.data.lines.slice(1, 3).join(' ') : 'Einen Moment …';
  return (
    <div className="jarvis">
      <div className="mesh" aria-hidden>
        <span />
        <span />
        <span />
        <span />
      </div>
      <div className="grain" aria-hidden />
      <div className="jarvis-inner">
        <section className="hero">
          <div className={`orb ${dash.data?.status.ingesting || speech.speaking ? 'busy' : ''}`} />
          <h1>
            {greeting()}
            {dash.data?.userName ? `, ${dash.data.userName}` : ''}.
          </h1>
          <p>
            {domainTitle && <span className="domain-badge">{domainTitle}</span>} {sub}{' '}
            {speech.supported && brief.data && (
              <button className="speak" onClick={() => (speech.speaking ? speech.stop() : speech.speak(brief.data!.text))} title="Briefing vorlesen">
                {speech.speaking ? <Square size={14} /> : <Volume2 size={14} />} {speech.speaking ? 'Stopp' : 'Vorlesen'}
              </button>
            )}
          </p>
          <AskBox />
        </section>

        {att.data && dash.data && (
          <div className="bento">
            <FeedCard a={att.data} />
            <div className="span-5 col">
              <EventsCard a={att.data} />
              <LedgerCard a={att.data} />
              <ContractsCard a={att.data} />
            </div>
            <LinksCard a={att.data} />
            <DropCard />
            <SystemCard d={dash.data} />
          </div>
        )}
      </div>
    </div>
  );
}

function AskBox() {
  const { domain } = useDomain();
  const [q, setQ] = useState('');
  const askM = useMutation({ mutationFn: (question: string) => api.ask(question, domain) });
  const submit = (question: string) => {
    if (question.trim().length < 2) return;
    setQ(question);
    askM.mutate(question.trim());
  };
  return (
    <>
      <form
        className="ask glass"
        onSubmit={(e) => {
          e.preventDefault();
          submit(q);
        }}
      >
        <Search />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Frag Jarvis – z. B. „Wann läuft mein Handyvertrag aus?“" />
        <button type="submit" disabled={askM.isPending}>
          <Sparkles size={16} /> {askM.isPending ? 'Denke …' : 'Fragen'}
        </button>
      </form>
      {askM.data ? (
        <AnswerCard r={askM.data} onClose={() => askM.reset()} />
      ) : (
        <div className="ask-hints">
          {HINTS.map((h) => (
            <button key={h} onClick={() => submit(h)}>
              {h}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** Renders "[2]" markers as links to the cited document passage. */
function AnswerCard({ r, onClose }: { r: AskResult; onClose: () => void }) {
  const byN = new Map(r.citations.map((c) => [c.n, c]));
  const linkFor = (n: number) => {
    const c = byN.get(n);
    if (!c) return null;
    const hl = c.quote ? `?hl=${encodeURIComponent(c.quote.slice(0, 120))}` : '';
    return `/n/${c.nodeId}${hl}`;
  };
  const renderLine = (line: string, i: number) => (
    <div key={i}>
      {line.split(/(\[\d+(?:,\s*\d+)*\])/g).map((part, j) => {
        const m = /^\[(\d+(?:,\s*\d+)*)\]$/.exec(part);
        if (!m) return <span key={j}>{part}</span>;
        return m[1]!.split(',').map((x) => {
          const n = Number(x.trim());
          const href = linkFor(n);
          return href ? (
            <Link key={`${j}-${n}`} to={href} className="cite" title={byN.get(n)?.title}>
              {n}
            </Link>
          ) : null;
        });
      })}
    </div>
  );
  const modeLabel = r.mode === 'facts' ? 'aus erkannten Fakten berechnet' : r.mode === 'llm' ? `formuliert von ${r.model ?? 'Sprachmodell'}` : r.mode === 'extractive' ? 'wörtlich aus deinen Dokumenten' : '';
  return (
    <div className="answer glass">
      <div className="answer-head">
        <Sparkles size={15} /> <b>{r.question}</b>
        <button className="icon-btn" onClick={onClose} style={{ marginLeft: 'auto' }}>
          <X />
        </button>
      </div>
      <div className="answer-body">{r.answer.split('\n').map(renderLine)}</div>
      {r.citations.length > 0 && (
        <div className="answer-sources">
          {r.citations.map((c) => (
            <Link key={c.n} to={linkFor(c.n)!} className="source-chip">
              <span className="cite">{c.n}</span> {c.title}
            </Link>
          ))}
        </div>
      )}
      {modeLabel && <div className="answer-mode">{modeLabel}</div>}
    </div>
  );
}

function dueLabel(t: TaskItem): { text: string; cls: string } {
  if (!t.due) return { text: 'offen', cls: '' };
  const d = daysUntil(t.due);
  if (d < 0) return { text: `seit ${-d} T.`, cls: 'today' };
  if (d === 0) return { text: 'heute', cls: 'today' };
  if (d === 1) return { text: 'morgen', cls: 'soon' };
  return { text: d <= 7 ? `in ${d} T.` : formatDate(t.due), cls: d <= 7 ? 'soon' : '' };
}

function FeedCard({ a }: { a: Attention }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [giro, setGiro] = useState<TaskItem | null>(null);
  const [letter, setLetter] = useState<{ title: string; text: string } | null>(null);
  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: { done?: boolean; dismissed?: boolean; snoozeDays?: number } }) => api.updateTask(id, patch),
    onSuccess: (_r, v) => {
      toast(v.patch.done ? 'Erledigt ✓' : v.patch.snoozeDays ? 'Ich erinnere dich morgen' : 'Ausgeblendet – Jarvis lernt daraus');
      void qc.invalidateQueries();
    },
  });
  const openLetter = async (t: TaskItem) => {
    if (!t.docId) return;
    const r = await api.cancellation(t.docId);
    setLetter({ title: t.title, text: r.letter });
  };
  const total = a.tasks.length;
  return (
    <div className="glass card span-7 feed">
      <div className="card-head">
        <Bell /> Jarvis erinnert dich
        <span className="more">{total === 0 ? 'nichts offen' : `${total} offen`}</span>
      </div>
      {total === 0 && <div className="feed-empty">Alles erledigt. Neue Fristen und Aufgaben erkenne ich automatisch aus deinen Eingängen.</div>}
      {BUCKETS.map(({ key, label }) => {
        const items = a.tasks.filter((t) => t.bucket === key);
        if (!items.length) return null;
        return (
          <div key={key} className={`feed-group b-${key}`}>
            <div className="feed-label">
              {label} <b>{items.length}</b>
            </div>
            {items.slice(0, key === 'later' || key === 'undated' ? 4 : 8).map((t) => {
              const Icon = KIND_ICON[t.kind as keyof typeof KIND_ICON] ?? Bell;
              const due = dueLabel(t);
              return (
                <div key={t.id} className="task-row">
                  <div className="ico-tile">
                    <Icon size={16} />
                  </div>
                  <div className="t">
                    {t.title}
                    {t.docId && (
                      <Link to={`/n/${t.docId}`} className="m task-doc">
                        {t.docTitle ?? 'Dokument'} →
                      </Link>
                    )}
                  </div>
                  <span className={`due ${due.cls}`}>{due.text}</span>
                  <div className="task-actions">
                    {t.canPay && (
                      <button className="icon-btn" title="GiroCode zum Bezahlen" onClick={() => setGiro(t)}>
                        <QrCode />
                      </button>
                    )}
                    {t.kind === 'cancel_review' && (
                      <button className="icon-btn" title="Kündigung entwerfen" onClick={() => void openLetter(t)}>
                        <FileSignature />
                      </button>
                    )}
                    <button className="icon-btn" title="Morgen erinnern" onClick={() => update.mutate({ id: t.id, patch: { snoozeDays: 1 } })}>
                      <AlarmClock />
                    </button>
                    <button className="icon-btn no" title="Nicht nötig" onClick={() => update.mutate({ id: t.id, patch: { dismissed: true } })}>
                      <X />
                    </button>
                    <button className="icon-btn ok" title="Erledigt" onClick={() => update.mutate({ id: t.id, patch: { done: true } })}>
                      <Check />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
      {giro && (
        <Modal onClose={() => setGiro(null)} title={giro.title}>
          <img src={`/api/nodes/${giro.docId}/girocode.svg`} alt="GiroCode" className="girocode" />
          <p className="faint" style={{ textAlign: 'center' }}>
            Mit der Banking-App scannen – Empfänger, IBAN, Betrag und Verwendungszweck sind vorausgefüllt.
          </p>
        </Modal>
      )}
      {letter && (
        <Modal onClose={() => setLetter(null)} title="Kündigung – Entwurf">
          <pre className="letter">{letter.text}</pre>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button
              className="btn"
              onClick={() => {
                void navigator.clipboard?.writeText(letter.text);
                toast('Kopiert');
              }}
            >
              <Copy /> Kopieren
            </button>
          </div>
          <p className="faint" style={{ fontSize: 12 }}>Jarvis verschickt nichts selbst – prüfe den Entwurf und sende ihn selbst ab.</p>
        </Modal>
      )}
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="modal glass" onMouseDown={(e) => e.stopPropagation()}>
        <div className="answer-head">
          <b>{title}</b>
          <button className="icon-btn" onClick={onClose} style={{ marginLeft: 'auto' }}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function EventsCard({ a }: { a: Attention }) {
  const navigate = useNavigate();
  if (a.events.length === 0) return null;
  const fmt = (e: Attention['events'][number]) => {
    if (e.all_day) return formatDate(e.start);
    const d = new Date(e.start);
    const today = new Date().toDateString() === d.toDateString();
    return `${today ? 'heute' : d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' })} ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
  };
  return (
    <div className="glass card">
      <div className="card-head">
        <CalendarClock /> Termine
      </div>
      <div className="glass-list">
        {a.events.slice(0, 6).map((e) => (
          <div key={e.id} className="glass-row" onClick={() => navigate(`/n/${e.id}`)}>
            <span className="t">
              {e.title}
              <div className="m">
                {fmt(e)}
                {e.location ? ` · ${e.location}` : ''}
                {e.attendees ? ` · ${e.attendees} Teilnehmer` : ''}
              </div>
            </span>
            {e.notes > 0 && <span className="due">{e.notes} Notiz{e.notes > 1 ? 'en' : ''}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

function LedgerCard({ a }: { a: Attention }) {
  const navigate = useNavigate();
  const l = a.ledger;
  return (
    <div className="glass card">
      <div className="card-head">
        <Wallet /> Fixkosten
      </div>
      {l.items.length === 0 ? (
        <div className="feed-empty">Noch keine wiederkehrenden Kosten erkannt.</div>
      ) : (
        <>
          <div className="stat">
            <span className="value gradient-text">{eur(l.monthlyTotal)}</span>
            <span className="label">pro Monat · {eur(l.yearlyTotal)} im Jahr</span>
          </div>
          <div className="glass-list">
            {l.items.slice(0, 5).map((i) => (
              <div key={i.nodeId} className="glass-row" onClick={() => navigate(`/n/${i.nodeId}`)}>
                <span className="t">{i.issuer ?? i.title}</span>
                <span className="m">{eur(i.monthly)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function ContractsCard({ a }: { a: Attention }) {
  const navigate = useNavigate();
  if (a.contracts.length === 0) return null;
  return (
    <div className="glass card">
      <div className="card-head">
        <FileSignature /> Kündigungsfenster
      </div>
      <div className="glass-list">
        {a.contracts.slice(0, 4).map((c) => (
          <div key={c.nodeId} className="glass-row" onClick={() => navigate(`/n/${c.nodeId}`)}>
            <span className="t">
              {c.issuer ?? c.title}
              <div className="m">
                kündbar bis {formatDate(c.cancelBy)}
                {c.monthly ? ` · ${eur(c.monthly)}/Monat` : ''}
              </div>
            </span>
            <span className={`due ${c.daysLeft !== null && c.daysLeft <= 14 ? 'today' : c.daysLeft !== null && c.daysLeft <= 30 ? 'soon' : ''}`}>{c.daysLeft} T.</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function LinksCard({ a }: { a: Attention }) {
  const qc = useQueryClient();
  const review = useMutation({
    mutationFn: ({ id, ok }: { id: string; ok: boolean }) => api.reviewEdge(id, ok ? 'confirmed' : 'rejected'),
    onSuccess: () => void qc.invalidateQueries(),
  });
  const label: Record<string, string> = { related: 'gehört zu', mentions: 'erwähnt', sender: 'von', in_case: 'Vorgang', follows_up: 'folgt auf', same_entity: 'identisch mit' };
  return (
    <div className="glass card span-7">
      <div className="card-head">
        <LinkIcon /> Neue Verknüpfungen
        <Link to="/review" className="more">
          Alle prüfen →
        </Link>
      </div>
      {a.links.length === 0 && <div className="feed-empty">Keine neuen Verknüpfungen – sobald Dokumente zusammenhängen, zeige ich es hier.</div>}
      <div className="glass-list">
        {a.links.map((l) => (
          <div key={l.id} className="link-row">
            <Link to={`/n/${l.src_id}`} className="link-node">
              <NodeIcon type={l.src_type} size={14} /> {l.src_title}
            </Link>
            <span className="link-kind">{label[l.kind] ?? l.kind}</span>
            <Link to={`/n/${l.dst_id}`} className="link-node">
              <NodeIcon type={l.dst_type} size={14} /> {l.dst_title}
            </Link>
            <span className="m link-reason">{l.evidence?.[0]?.reason ?? ''}{l.origin === 'agent' ? ` · Agent ${l.evidence?.[0]?.agent ?? ''}` : ''}</span>
            <button className="icon-btn ok" title="Stimmt" onClick={() => review.mutate({ id: l.id, ok: true })}>
              <Check />
            </button>
            <button className="icon-btn no" title="Falsch" onClick={() => review.mutate({ id: l.id, ok: false })}>
              <X />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function DropCard() {
  const upload = useUpload();
  const fileInput = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [note, setNote] = useState('');
  const qc = useQueryClient();
  const toast = useToast();
  const saveNote = useMutation({
    mutationFn: () => api.note(note),
    onSuccess: () => {
      setNote('');
      toast('Notiz gespeichert – Jarvis verknüpft sie.');
      void qc.invalidateQueries();
    },
  });
  return (
    <div className="glass card span-5">
      <div className="card-head">
        <Inbox /> Briefkasten
      </div>
      <div
        className={`drop-glass ${over ? 'over' : ''}`}
        onClick={() => fileInput.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={() => setOver(false)}
      >
        <Upload />
        <div>
          <b>Einwerfen</b> – Briefe, Fotos, Mails, Audio
        </div>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            if (files.length) upload.mutate(files);
            e.target.value = '';
          }}
        />
      </div>
      <textarea
        className="note-input"
        placeholder="Schnelle Notiz … (⌘↵ speichern)"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && note.trim()) saveNote.mutate();
        }}
      />
    </div>
  );
}

function SystemCard({ d }: { d: DashboardData }) {
  const navigate = useNavigate();
  const roles: Array<[keyof DashboardData['models'], string]> = [
    ['llm', 'Sprachmodell'],
    ['embed', 'Embeddings'],
    ['ocr', 'OCR / Handschrift'],
    ['asr', 'Transkription'],
  ];
  return (
    <div className="glass card span-12">
      <div className="card-head">
        <Cpu /> System
        <span className="more" onClick={() => navigate('/insights')}>
          Lernkurve →
        </span>
      </div>
      <div className="model-grid four">
        {roles.map(([role, label]) => {
          const m = d.models[role];
          return (
            <div key={role} className="model" title={m.url ?? 'nicht konfiguriert'}>
              <span className={`led ${m.configured ? 'on' : ''}`} />
              <div style={{ minWidth: 0 }}>
                {label}
                <div className="name">{m.configured ? `${m.model}${m.cloud ? ' (Cloud)' : ''}` : 'nicht verbunden – Regeln aktiv'}</div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="sys-line">
        <span>
          {(d.counts.document ?? 0) + (d.counts.note ?? 0)} Dokumente · {d.counts.email ?? 0} Mails · {d.counts.org ?? 0} Organisationen · {d.counts.person ?? 0} Personen ·{' '}
          {d.counts.tag ?? 0} Tags
        </span>
        {d.reviewPending > 0 && (
          <span className="more" onClick={() => navigate('/review')}>
            {d.reviewPending} Entscheidungen prüfen <ArrowRight size={12} />
          </span>
        )}
      </div>
    </div>
  );
}
