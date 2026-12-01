import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, ListChecks, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { NodeIcon } from '../components/ui';
import { confidenceLabel, edgeLabel, FIELD_LABELS, fieldValue } from '../lib/format';

type Item =
  | { kind: 'edge'; id: string; confidence: number; nodeId: string; nodeTitle: string; nodeType: string; label: string; value: string; targetId: string; origin: string }
  | { kind: 'field'; id: string; confidence: number; nodeId: string; nodeTitle: string; nodeType: string; label: string; value: string; quote?: string; origin: string };

/** "Automatic first, correct later": unreviewed decisions, most uncertain first. Keys: j/k, y/n. */
export function Review() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['review'], queryFn: api.review });
  const [sel, setSel] = useState(0);

  const items = useMemo<Item[]>(() => {
    const d = q.data;
    if (!d) return [];
    const edges: Item[] = d.edges.map((e) => ({
      kind: 'edge',
      id: e.id,
      confidence: e.confidence,
      nodeId: e.src_id,
      nodeTitle: e.src_title ?? 'Ohne Titel',
      nodeType: e.src_type,
      label: edgeLabel(e.kind, 'out'),
      value: e.dst_title ?? '—',
      targetId: e.dst_id,
      origin: e.origin,
    }));
    const fields: Item[] = d.fields.map((f) => ({
      kind: 'field',
      id: f.id,
      confidence: f.confidence,
      nodeId: f.node_id,
      nodeTitle: f.node_title ?? 'Ohne Titel',
      nodeType: f.node_type,
      label: FIELD_LABELS[f.key] ?? f.key,
      value: fieldValue(f),
      ...(f.evidence?.[0]?.quote ? { quote: f.evidence[0].quote } : {}),
      origin: f.origin,
    }));
    return [...edges, ...fields].sort((a, b) => a.confidence - b.confidence);
  }, [q.data]);

  const decide = useMutation({
    mutationFn: ({ item, ok }: { item: Item; ok: boolean }) =>
      item.kind === 'edge' ? api.reviewEdge(item.id, ok ? 'confirmed' : 'rejected') : api.reviewField(item.id, ok ? 'confirmed' : 'rejected'),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['review'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const item = items[sel];
      if (e.key === 'j' || e.key === 'ArrowDown') setSel((s) => Math.min(s + 1, items.length - 1));
      else if (e.key === 'k' || e.key === 'ArrowUp') setSel((s) => Math.max(s - 1, 0));
      else if (item && (e.key === 'y' || e.key === 'Enter')) decide.mutate({ item, ok: true });
      else if (item && (e.key === 'n' || e.key === 'Backspace')) decide.mutate({ item, ok: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, sel, decide]);

  useEffect(() => setSel((s) => Math.min(s, Math.max(0, items.length - 1))), [items.length]);

  return (
    <div className="page wide">
      <div className="page-icon">
        <ListChecks />
      </div>
      <h1 className="page-title">Prüfen</h1>
      <p className="muted">
        Jarvis entscheidet automatisch – hier korrigierst du. Unsicherstes zuerst. Tastatur: <span className="kbd">j</span>/
        <span className="kbd">k</span> bewegen, <span className="kbd">y</span> stimmt, <span className="kbd">n</span> falsch.
      </p>
      {q.data && (
        <p className="faint">
          {q.data.counts.edges} Verbindungen · {q.data.counts.fields} Felder offen
        </p>
      )}
      <div className="rows" style={{ marginTop: 16 }}>
        {items.map((item, i) => (
          <div key={`${item.kind}-${item.id}`} className={`row ${i === sel ? 'selected' : ''}`} onMouseEnter={() => setSel(i)}>
            <NodeIcon type={item.nodeType} />
            <Link to={`/n/${item.nodeId}`} className="row-title" style={{ maxWidth: 320, flex: 'none' }}>
              {item.nodeTitle}
            </Link>
            <ArrowRight size={14} className="faint" />
            <span className="muted" style={{ width: 130, flexShrink: 0 }}>
              {item.label}
            </span>
            <span className="row-title" title={item.kind === 'field' ? item.quote : undefined}>
              {item.kind === 'edge' ? <Link to={`/n/${item.targetId}`}><b>{item.value}</b></Link> : <b>{item.value}</b>}
              {item.kind === 'field' && item.quote && <span className="faint" style={{ marginLeft: 8, fontSize: 12 }}>„{item.quote}“</span>}
            </span>
            <span className="row-meta">
              {item.origin} · {confidenceLabel(item.confidence)}
            </span>
            <button className="icon-btn ok" title="Stimmt (y)" onClick={() => decide.mutate({ item, ok: true })}>
              <Check />
            </button>
            <button className="icon-btn no" title="Falsch (n)" onClick={() => decide.mutate({ item, ok: false })}>
              <X />
            </button>
          </div>
        ))}
        {q.data && items.length === 0 && <div className="empty">Alles geprüft. 🎉</div>}
      </div>
    </div>
  );
}
