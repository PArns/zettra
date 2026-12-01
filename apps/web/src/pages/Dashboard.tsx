import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Bot, CalendarClock, Cpu, Folder, Inbox, ListChecks, Search, Sparkles, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type Dashboard as DashboardData } from '../api';
import { NodeIcon, useToast } from '../components/ui';
import { useUpload } from '../components/useUpload';
import { daysUntil, FIELD_LABELS, formatDate, greeting, relativeTime } from '../lib/format';

const HINTS = ['Rechnungen', 'Versicherung', 'Vertrag kündigen', 'Finanzamt', 'Miete'];

function subline(d: DashboardData): string {
  const busy = d.status.ingesting ?? 0;
  if (busy > 0) return `Ich sortiere gerade ${busy} ${busy === 1 ? 'Eingang' : 'Eingänge'} für dich.`;
  const due = d.deadlines.filter((x) => daysUntil(x.due) <= 14).length;
  if (due > 0) return `${due} ${due === 1 ? 'Frist läuft' : 'Fristen laufen'} in den nächsten zwei Wochen ab.`;
  if (d.reviewPending > 0) return `Alles sortiert. ${d.reviewPending} Vorschläge warten auf deinen Blick.`;
  return 'Alles sortiert. Wirf mir einfach etwas in den Briefkasten.';
}

export function Dashboard() {
  const navigate = useNavigate();
  const { data, error } = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard, refetchInterval: 4000 });
  const [ask, setAsk] = useState('');
  const submitAsk = (q: string) => q.trim() && navigate(`/search?q=${encodeURIComponent(q.trim())}`);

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
          <div className={`orb ${data?.status.ingesting ? 'busy' : ''}`} />
          <h1>
            {greeting()}
            {data?.userName ? `, ${data.userName}` : ''}.
          </h1>
          <p>{data ? subline(data) : error ? 'Ich erreiche den Server gerade nicht.' : 'Einen Moment …'}</p>
          <form
            className="ask glass"
            onSubmit={(e) => {
              e.preventDefault();
              submitAsk(ask);
            }}
          >
            <Search />
            <input value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Frag Jarvis oder suche in allem …" />
            <button type="submit">
              <Sparkles size={16} /> Los
            </button>
          </form>
          <div className="ask-hints">
            {HINTS.map((h) => (
              <button key={h} onClick={() => submitAsk(h)}>
                {h}
              </button>
            ))}
          </div>
        </section>

        {data && (
          <div className="bento">
            <DropCard />
            <StatsCard d={data} />
            <DeadlinesCard d={data} />
            <RecentCard d={data} />
            <TopicsCard d={data} />
            <SystemCard d={data} />
          </div>
        )}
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
    <div className="glass card span-7">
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
          <b>Dokumente, Fotos, Scans, Mails, Audio</b> hier ablegen
        </div>
        <div style={{ fontSize: 12 }}>oder überall im Fenster fallen lassen · Jarvis erkennt, taggt und verknüpft automatisch</div>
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
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (note.trim()) saveNote.mutate();
        }}
        style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}
      >
        <textarea
          className="note-input"
          placeholder="Schnelle Notiz … (⌘↵ zum Speichern)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && note.trim()) saveNote.mutate();
          }}
        />
      </form>
    </div>
  );
}

function StatsCard({ d }: { d: DashboardData }) {
  const navigate = useNavigate();
  const docs = (d.counts.document ?? 0) + (d.counts.note ?? 0);
  return (
    <div className="glass card span-5">
      <div className="card-head">
        <Sparkles /> Überblick
      </div>
      <div className="stat-row">
        <div className="stat">
          <span className="value gradient-text">{docs}</span>
          <span className="label">Dokumente</span>
        </div>
        <div className="stat">
          <span className="value">{d.counts.email ?? 0}</span>
          <span className="label">E-Mails</span>
        </div>
        <div className="stat">
          <span className="value">{d.counts.person ?? 0}</span>
          <span className="label">Personen</span>
        </div>
        <div className="stat">
          <span className="value">{d.counts.tag ?? 0}</span>
          <span className="label">Tags</span>
        </div>
      </div>
      {d.reviewPending > 0 ? (
        <div className="review-cta" onClick={() => navigate('/review')}>
          <div>
            <b>{d.reviewPending} automatische Entscheidungen</b>
            <div style={{ fontSize: 12, opacity: 0.75 }}>Kurz drüberschauen – jede Korrektur macht Jarvis besser.</div>
          </div>
          <ArrowRight size={18} />
        </div>
      ) : (
        <div style={{ fontSize: 13, color: 'var(--glass-muted)' }}>Nichts zu prüfen. 👌</div>
      )}
      {(d.status.failed ?? 0) > 0 && (
        <div style={{ fontSize: 13, color: '#ef4444', cursor: 'pointer' }} onClick={() => navigate('/inbox')}>
          {d.status.failed} Eingänge konnten nicht verarbeitet werden →
        </div>
      )}
    </div>
  );
}

function DeadlinesCard({ d }: { d: DashboardData }) {
  const navigate = useNavigate();
  return (
    <div className="glass card span-5">
      <div className="card-head">
        <CalendarClock /> Fristen & Termine
      </div>
      <div className="glass-list">
        {d.deadlines.length === 0 && <div style={{ color: 'var(--glass-muted)', fontSize: 13 }}>Keine erkannten Fristen. Ich halte die Augen offen.</div>}
        {d.deadlines.map((x) => {
          const days = daysUntil(x.due);
          const cls = days <= 0 ? 'today' : days <= 7 ? 'soon' : '';
          return (
            <div key={x.field_id} className="glass-row" onClick={() => navigate(`/n/${x.node_id}`)}>
              <div className="ico-tile">
                <CalendarClock size={16} />
              </div>
              <div className="t">
                {x.title ?? 'Ohne Titel'}
                <div className="m">
                  {FIELD_LABELS[x.key] ?? x.key} · {formatDate(x.due)}
                  {x.review === 'unreviewed' ? ' · automatisch erkannt' : ''}
                </div>
              </div>
              <span className={`due ${cls}`}>{days <= 0 ? 'heute' : days === 1 ? 'morgen' : `in ${days} T.`}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function RecentCard({ d }: { d: DashboardData }) {
  const navigate = useNavigate();
  return (
    <div className="glass card span-7">
      <div className="card-head">
        <Inbox /> Zuletzt eingegangen
        <span className="more" onClick={() => navigate('/inbox')}>
          Alle →
        </span>
      </div>
      <div className="glass-list">
        {d.recent.length === 0 && <div style={{ color: 'var(--glass-muted)', fontSize: 13 }}>Der Briefkasten ist leer.</div>}
        {d.recent.map((n) => (
          <div key={n.id} className="glass-row" onClick={() => navigate(`/n/${n.id}`)}>
            <div className="ico-tile">
              <NodeIcon type={n.type} kind={n.content_kind ?? null} />
            </div>
            <div className="t">
              {n.title ?? 'Ohne Titel'}
              {n.summary && <div className="m" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{n.summary}</div>}
            </div>
            <span className="m">{n.status === 'ingesting' ? 'wird sortiert …' : n.status === 'failed' ? 'Fehler' : relativeTime(n.created_at)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function TopicsCard({ d }: { d: DashboardData }) {
  const navigate = useNavigate();
  return (
    <div className="glass card span-6">
      <div className="card-head">
        <Folder /> Themen
      </div>
      <div className="chips">
        {d.topics.length === 0 && <div style={{ color: 'var(--glass-muted)', fontSize: 13 }}>Sobald Dokumente da sind, ordne ich sie Themen zu.</div>}
        {d.topics.map((t) => (
          <span key={t.id} className="chip" onClick={() => navigate(`/n/${t.id}`)}>
            {t.title} <b>{t.count}</b>
          </span>
        ))}
      </div>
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
  const states = ['completed', 'active', 'created', 'retry', 'failed'] as const;
  const colors: Record<string, string> = { completed: '#22c55e', active: '#6366f1', created: '#38bdf8', retry: '#f59e0b', failed: '#ef4444' };
  const total = states.reduce((s, k) => s + (d.jobs[k] ?? 0), 0);
  const calls = d.modelRuns.reduce((s, r) => s + r.count, 0);
  return (
    <div className="glass card span-6">
      <div className="card-head">
        <Cpu /> System
        <span className="more" onClick={() => navigate('/debug')}>
          Debug →
        </span>
      </div>
      <div className="model-grid">
        {roles.map(([role, label]) => {
          const m = d.models[role];
          return (
            <div key={role} className="model" title={m.url ?? 'nicht konfiguriert'}>
              <span className={`led ${m.configured ? 'on' : ''}`} />
              <div style={{ minWidth: 0 }}>
                {label}
                <div className="name">{m.configured ? m.model : 'nicht verbunden – Heuristik aktiv'}</div>
              </div>
            </div>
          );
        })}
      </div>
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--glass-muted)', marginBottom: 6 }}>
          <span>
            <Bot size={13} style={{ verticalAlign: -2 }} /> Pipeline-Jobs
          </span>
          <span>
            {total} gesamt · {calls} Modellaufrufe (24 h)
          </span>
        </div>
        <div className="bar">
          {total > 0 &&
            states.map((k) => (d.jobs[k] ? <span key={k} title={`${k}: ${d.jobs[k]}`} style={{ width: `${((d.jobs[k] ?? 0) / total) * 100}%`, background: colors[k] }} /> : null))}
        </div>
        <div style={{ display: 'flex', gap: 12, marginTop: 6, fontSize: 12, color: 'var(--glass-muted)', flexWrap: 'wrap' }}>
          {states.map((k) =>
            d.jobs[k] ? (
              <span key={k}>
                <span className="dot" style={{ background: colors[k], marginRight: 4 }} />
                {k} {d.jobs[k]}
              </span>
            ) : null,
          )}
        </div>
      </div>
      <div style={{ fontSize: 12, color: 'var(--glass-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
        <ListChecks size={13} /> Ohne GPU-Modelle arbeitet Jarvis mit Regeln – mit Modellen wird alles schlauer.
      </div>
    </div>
  );
}
