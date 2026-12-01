import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Calendar,
  Check,
  ChevronRight,
  Clock,
  Hash,
  Link as LinkIcon,
  Pencil,
  RefreshCw,
  Sparkles,
  Tag,
  Trash,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type EdgeView, type Field, type NodeDetail } from '../api';
import { NodeIcon, StatusPill, useToast } from '../components/ui';
import { confidenceLabel, edgeLabel, FIELD_LABELS, fieldValue, formatDate, relativeTime, TYPE_LABELS } from '../lib/format';

type Tab = 'content' | 'links' | 'debug';

export function NodePage() {
  const { id = '' } = useParams();
  const [tab, setTab] = useState<Tab>('content');
  const q = useQuery({
    queryKey: ['node', id],
    queryFn: () => api.node(id),
    refetchInterval: (query) => (query.state.data?.node.status === 'ingesting' ? 1200 : false),
  });

  if (q.error) return <div className="page"><div className="error-box">{(q.error as Error).message}</div></div>;
  if (!q.data) return <div className="page muted">Lädt …</div>;
  const d = q.data;
  const isEntity = ['topic', 'tag', 'person'].includes(d.node.type);

  return (
    <div className="page wide">
      <div className="breadcrumb">
        <Link to="/inbox">Briefkasten</Link>
        <ChevronRight size={14} />
        <span>{TYPE_LABELS[d.node.type] ?? d.node.type}</span>
      </div>
      <div className="page-icon">
        <NodeIcon type={d.node.type} kind={d.node.content_kind ?? null} size={56} />
      </div>
      <TitleEditor key={d.node.id} id={d.node.id} title={d.node.title ?? ''} />
      <Properties d={d} />
      {d.node.summary && !isEntity && (
        <div style={{ display: 'flex', gap: 10, padding: '12px 14px', background: 'var(--bg-sidebar)', borderRadius: 8, margin: '8px 0' }}>
          <Sparkles size={16} style={{ flexShrink: 0, marginTop: 3, color: 'var(--accent)' }} />
          <div>{d.node.summary}</div>
        </div>
      )}

      <div className="tabs">
        {!isEntity && (
          <button className={`tab ${tab === 'content' ? 'active' : ''}`} onClick={() => setTab('content')}>
            Inhalt
          </button>
        )}
        <button className={`tab ${tab === 'links' || isEntity ? 'active' : ''}`} onClick={() => setTab('links')}>
          Verbindungen ({d.edges.length})
        </button>
        {!isEntity && (
          <button className={`tab ${tab === 'debug' ? 'active' : ''}`} onClick={() => setTab('debug')}>
            Debug
          </button>
        )}
      </div>
      {isEntity || tab === 'links' ? <Connections edges={d.edges} /> : tab === 'content' ? <Content d={d} /> : <Debug d={d} />}
    </div>
  );
}

function TitleEditor({ id, title }: { id: string; title: string }) {
  const [value, setValue] = useState(title);
  const qc = useQueryClient();
  useEffect(() => setValue(title), [title]);
  const save = useMutation({
    mutationFn: () => api.updateNode(id, { title: value }),
    onSuccess: () => qc.invalidateQueries(),
  });
  return (
    <input
      className="title-input"
      value={value}
      placeholder="Ohne Titel"
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => value !== title && save.mutate()}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

function ReviewButtons({ onConfirm, onReject, review }: { onConfirm: () => void; onReject: () => void; review: string }) {
  if (review !== 'unreviewed') return null;
  return (
    <span className="actions">
      <button className="icon-btn ok" title="Stimmt" onClick={onConfirm}>
        <Check />
      </button>
      <button className="icon-btn no" title="Falsch" onClick={onReject}>
        <X />
      </button>
    </span>
  );
}

function Properties({ d }: { d: NodeDetail }) {
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = () => qc.invalidateQueries();
  const edgeReview = useMutation({
    mutationFn: ({ id, verdict }: { id: string; verdict: 'confirmed' | 'rejected' }) => api.reviewEdge(id, verdict),
    onSuccess: (_r, v) => {
      toast(v.verdict === 'confirmed' ? 'Bestätigt ✓' : 'Entfernt – wird nicht wieder vorgeschlagen');
      void refresh();
    },
  });
  const fieldReview = useMutation({
    mutationFn: ({ id, verdict, value }: { id: string; verdict: 'confirmed' | 'rejected' | 'corrected'; value?: { text?: string; num?: number; date?: string } }) =>
      api.reviewField(id, verdict, value),
    onSuccess: () => void refresh(),
    onError: (e) => toast((e as Error).message),
  });

  const topics = d.edges.filter((e) => e.kind === 'about_topic' && e.direction === 'out');
  const tags = d.edges.filter((e) => e.kind === 'tagged_with' && e.direction === 'out');
  const people = d.edges.filter((e) => (e.kind === 'sender' || e.kind === 'recipient') && e.direction === 'out');

  const correct = (f: Field) => {
    const current = f.value_date ? f.value_date.slice(0, 10) : (f.value_text ?? f.value_num ?? '');
    const input = window.prompt(`${FIELD_LABELS[f.key] ?? f.key} korrigieren:`, String(current));
    if (input === null || input.trim() === '') return;
    const value = f.value_date ? { date: input.trim() } : f.value_num !== null ? { num: Number(input.replace(',', '.')) } : { text: input.trim() };
    fieldReview.mutate({ id: f.id, verdict: 'corrected', value });
  };

  const pill = (e: EdgeView, cls: string) => (
    <span key={e.id} className={`pill ${cls} ${e.review}`} title={`${e.origin} · ${confidenceLabel(e.confidence)} · ${e.review}`}>
      <Link to={`/n/${e.other_id}`}>{e.other_title}</Link>
      {e.review === 'unreviewed' && (
        <>
          <span className="x" onClick={() => edgeReview.mutate({ id: e.id, verdict: 'confirmed' })}>
            <Check size={12} />
          </span>
          <span className="x" onClick={() => edgeReview.mutate({ id: e.id, verdict: 'rejected' })}>
            <X size={12} />
          </span>
        </>
      )}
    </span>
  );

  return (
    <div className="props">
      <div className="prop">
        <div className="prop-key">
          <Clock /> Status
        </div>
        <div className="prop-value">
          <StatusPill status={d.node.status} />
          {d.node.error && <span className="faint" style={{ fontSize: 12 }}>{d.node.error}</span>}
        </div>
      </div>
      <div className="prop">
        <div className="prop-key">
          <Calendar /> Datum
        </div>
        <div className="prop-value">{formatDate(d.node.occurred_at)}</div>
      </div>
      {topics.length > 0 && (
        <div className="prop">
          <div className="prop-key">
            <Tag /> Themen
          </div>
          <div className="prop-value">{topics.map((e) => pill(e, 'topic'))}</div>
        </div>
      )}
      {tags.length > 0 && (
        <div className="prop">
          <div className="prop-key">
            <Hash /> Tags
          </div>
          <div className="prop-value">{tags.map((e) => pill(e, 'tag'))}</div>
        </div>
      )}
      {people.length > 0 && (
        <div className="prop">
          <div className="prop-key">
            <LinkIcon /> Personen
          </div>
          <div className="prop-value">{people.map((e) => pill(e, 'person'))}</div>
        </div>
      )}
      {d.fields.map((f) => (
        <div className="prop" key={f.id}>
          <div className="prop-key" title={f.key}>
            <span className={`dot ${f.review}`} /> {FIELD_LABELS[f.key] ?? f.key}
          </div>
          <div className="prop-value" title={`${f.origin} · ${confidenceLabel(f.confidence)}${f.evidence?.[0]?.quote ? ` · „${f.evidence[0].quote}“` : ''}`}>
            <span style={f.review === 'rejected' ? { textDecoration: 'line-through', opacity: 0.5 } : undefined}>{fieldValue(f)}</span>
            {f.review === 'unreviewed' && <span className="faint" style={{ fontSize: 12 }}>{confidenceLabel(f.confidence)}</span>}
            {f.review === 'corrected' && <span className="faint" style={{ fontSize: 12 }}>korrigiert</span>}
            <span className="actions">
              {f.review === 'unreviewed' && (
                <>
                  <button className="icon-btn ok" title="Stimmt" onClick={() => fieldReview.mutate({ id: f.id, verdict: 'confirmed' })}>
                    <Check />
                  </button>
                  <button className="icon-btn no" title="Falsch" onClick={() => fieldReview.mutate({ id: f.id, verdict: 'rejected' })}>
                    <X />
                  </button>
                </>
              )}
              <button className="icon-btn" title="Korrigieren" onClick={() => correct(f)}>
                <Pencil />
              </button>
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

function Content({ d }: { d: NodeDetail }) {
  const url = `/api/nodes/${d.node.id}/file`;
  const mime = d.node.mime ?? '';
  const preview = d.node.blob_sha256 ? (
    mime === 'application/pdf' ? (
      <iframe src={url} title="Original" />
    ) : mime.startsWith('image/') ? (
      <img src={url} alt="Original" />
    ) : mime.startsWith('audio/') ? (
      <audio controls src={url} style={{ width: '100%' }} />
    ) : mime.startsWith('video/') ? (
      <video controls src={url} style={{ width: '100%' }} />
    ) : null
  ) : null;
  const text = (
    <div>
      {d.pages.length === 0 && <div className="empty">Kein Text extrahiert.</div>}
      {d.pages.map((p, i) => (
        <div key={i}>
          {p.page !== undefined && d.pages.length > 1 && <div className="page-label">Seite {p.page}</div>}
          <div className="doc-text">{p.text}</div>
        </div>
      ))}
    </div>
  );
  if (!preview) return text;
  return (
    <div className="split">
      <div className="preview">{preview}</div>
      {text}
    </div>
  );
}

function Connections({ edges }: { edges: EdgeView[] }) {
  const qc = useQueryClient();
  const review = useMutation({
    mutationFn: ({ id, verdict }: { id: string; verdict: 'confirmed' | 'rejected' }) => api.reviewEdge(id, verdict),
    onSuccess: () => qc.invalidateQueries(),
  });
  const groups = useMemo(() => {
    const m = new Map<string, EdgeView[]>();
    for (const e of edges) {
      const label = edgeLabel(e.kind, e.direction);
      m.set(label, [...(m.get(label) ?? []), e]);
    }
    return [...m.entries()];
  }, [edges]);
  if (edges.length === 0) return <div className="empty">Noch keine Verbindungen.</div>;
  return (
    <div>
      {groups.map(([label, list]) => (
        <div key={label}>
          <h3>
            {label} <span className="faint">{list.length}</span>
          </h3>
          <div className="rows">
            {list.map((e) => (
              <div key={e.id} className="row prop" style={e.review === 'rejected' ? { opacity: 0.45 } : undefined}>
                <NodeIcon type={e.other_type} />
                <Link to={`/n/${e.other_id}`} className="row-title" style={e.review === 'rejected' ? { textDecoration: 'line-through' } : undefined}>
                  {e.other_title ?? 'Ohne Titel'}
                </Link>
                <span className={`dot ${e.review}`} title={e.review} />
                <span className="row-meta">
                  {e.origin} · {confidenceLabel(e.confidence)}
                </span>
                <ReviewButtons
                  review={e.review}
                  onConfirm={() => review.mutate({ id: e.id, verdict: 'confirmed' })}
                  onReject={() => review.mutate({ id: e.id, verdict: 'rejected' })}
                />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Debug({ d }: { d: NodeDetail }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const reprocess = useMutation({
    mutationFn: () => api.reprocess(d.node.id),
    onSuccess: () => {
      toast('Wird neu verarbeitet …');
      void qc.invalidateQueries();
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteNode(d.node.id),
    onSuccess: () => {
      void qc.invalidateQueries();
      navigate('/inbox');
    },
  });
  return (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        <button className="btn" onClick={() => reprocess.mutate()}>
          <RefreshCw /> Neu verarbeiten
        </button>
        <button className="btn danger" onClick={() => window.confirm('Wirklich löschen?') && del.mutate()}>
          <Trash /> Löschen
        </button>
      </div>
      <table className="grid">
        <tbody>
          <tr><td className="muted">ID</td><td className="mono">{d.node.id}</td></tr>
          <tr><td className="muted">MIME</td><td className="mono">{d.node.mime ?? '—'} ({d.node.content_kind ?? '—'})</td></tr>
          <tr><td className="muted">Blob</td><td className="mono">{d.node.blob_sha256 ?? '—'}</td></tr>
          <tr><td className="muted">Quelle</td><td className="mono">{d.node.source}{d.node.source_ref ? ` · ${d.node.source_ref}` : ''}</td></tr>
          <tr><td className="muted">Sprache</td><td>{d.node.lang ?? '—'}</td></tr>
          <tr><td className="muted">Chunks</td><td>{d.chunks.count} ({d.chunks.embedded} mit Embedding)</td></tr>
          <tr><td className="muted">Aktualisiert</td><td>{relativeTime(d.node.updated_at)}</td></tr>
        </tbody>
      </table>
      <h3>Extraktionen</h3>
      {d.extractions.map((x) => (
        <details key={x.id} style={{ marginBottom: 8 }}>
          <summary style={{ cursor: 'pointer' }}>
            <b>{x.step}</b> <span className="faint">{x.step_version}</span> · <span className={`status ${x.status === 'succeeded' ? 'ready' : x.status === 'skipped' ? 'ingesting' : 'failed'}`}>{x.status}</span>{' '}
            <span className="faint">{x.model ?? ''} · {relativeTime(x.started_at)}</span>
            {x.error && <span style={{ color: 'var(--danger)', marginLeft: 8 }}>{x.error}</span>}
          </summary>
          <pre className="json">{JSON.stringify(x.output, null, 2)}</pre>
        </details>
      ))}
      <h3>Properties (raw)</h3>
      <pre className="json">{JSON.stringify(d.node.props, null, 2)}</pre>
    </div>
  );
}
