import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, ListChecks, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { NodeIcon, PageHeader } from '../components/ui';
import { useT } from '../i18n';
import { nodeDragProps } from '../lib/dnd';
import { confidenceLabel, edgeLabel, fieldLabel, fieldValue } from '../lib/format';

type Item =
  | { kind: 'edge'; id: string; confidence: number; nodeId: string; nodeTitle: string; nodeType: string; label: string; value: string; targetId: string; origin: string }
  | { kind: 'field'; id: string; confidence: number; nodeId: string; nodeTitle: string; nodeType: string; label: string; value: string; quote?: string; origin: string };

/** "Automatic first, correct later": unreviewed decisions, most uncertain first. Keys: j/k, y/n. */
export function Review() {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['review'], queryFn: api.review, refetchInterval: 15_000 });
  const [sel, setSel] = useState(0);
  // Decided items leave the list at once; an error brings them back.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());

  const items = useMemo<Item[]>(() => {
    const d = q.data;
    if (!d) return [];
    const edges: Item[] = d.edges.map((e) => ({
      kind: 'edge',
      id: e.id,
      confidence: e.confidence,
      nodeId: e.src_id,
      nodeTitle: e.src_title ?? t('common.untitled'),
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
      nodeTitle: f.node_title ?? t('common.untitled'),
      nodeType: f.node_type,
      label: fieldLabel(f.key),
      value: fieldValue(f),
      ...(f.evidence?.[0]?.quote ? { quote: f.evidence[0].quote } : {}),
      origin: f.origin,
    }));
    return [...edges, ...fields].filter((i) => !gone.has(i.id)).sort((a, b) => a.confidence - b.confidence);
  }, [q.data, t, gone]);

  const decide = useMutation({
    mutationFn: ({ item, ok }: { item: Item; ok: boolean }) =>
      item.kind === 'edge' ? api.reviewEdge(item.id, ok ? 'confirmed' : 'rejected') : api.reviewField(item.id, ok ? 'confirmed' : 'rejected'),
    onMutate: ({ item }) => setGone((g) => new Set(g).add(item.id)),
    onError: (_e, { item }) =>
      setGone((g) => {
        const next = new Set(g);
        next.delete(item.id);
        return next;
      }),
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
      <PageHeader kicker={t('nav.workspace')}
        icon={ListChecks}
        title={t('review.title')}
        lead={
          <>
            {t('review.lead')} {t('review.keys')} <span className="kbd">j</span> <span className="kbd">k</span> {t('review.keyMove')} ·{' '}
            <span className="kbd">y</span> {t('review.keyYes')} · <span className="kbd">n</span> {t('review.keyNo')}
          </>
        }
      >
        {q.data && <p className="meta-line">{t('review.counts', { edges: q.data.counts.edges, fields: q.data.counts.fields })}</p>}
      </PageHeader>
      <div className="rows panel review-list">
        {items.map((item, i) => (
          <div key={`${item.kind}-${item.id}`} className={`row ${i === sel ? 'selected' : ''}`} onMouseEnter={() => setSel(i)}>
            <NodeIcon type={item.nodeType} />
            <Link to={`/n/${item.nodeId}`} className="row-title review-node" {...nodeDragProps({ id: item.nodeId, type: item.nodeType, title: item.nodeTitle })}>
              {item.nodeTitle}
            </Link>
            <ArrowRight size={14} className="faint review-arrow" />
            <span className="muted review-label">{item.label}</span>
            <span className="row-title review-value" title={item.kind === 'field' ? item.quote : undefined}>
              {item.kind === 'edge' ? <Link to={`/n/${item.targetId}`}><b>{item.value}</b></Link> : <b>{item.value}</b>}
              {item.kind === 'field' && item.quote && <span className="faint" style={{ marginLeft: 8, fontSize: 12 }}>{t('common.quote', { text: item.quote })}</span>}
            </span>
            <span className="row-meta">
              {item.origin} · {confidenceLabel(item.confidence)}
            </span>
            <button className="icon-btn ok" title={t('review.confirmKey')} aria-label={t('review.confirmKey')} onClick={() => decide.mutate({ item, ok: true })}>
              <Check />
            </button>
            <button className="icon-btn no" title={t('review.wrongKey')} aria-label={t('review.wrongKey')} onClick={() => decide.mutate({ item, ok: false })}>
              <X />
            </button>
          </div>
        ))}
        {q.data && items.length === 0 && <div className="empty">{t('review.allDone')}</div>}
      </div>
    </div>
  );
}
