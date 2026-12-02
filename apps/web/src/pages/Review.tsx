import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, ChevronDown, ListChecks, Pencil, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { ActionEditForm } from '../components/MeetingActions';
import { NodeIcon, PageHeader, useLeaving, useToast } from '../components/ui';
import { DueChip } from '../dash/due';
import { useT } from '../i18n';
import { nodeDragProps } from '../lib/dnd';
import { confidenceLabel, edgeLabel, fieldLabel, fieldValue, originLabel } from '../lib/format';
import { meetingApi, type ActionSuggestion } from '../lib/meeting';

type Item =
  | { kind: 'edge'; id: string; confidence: number; nodeId: string; nodeTitle: string; nodeType: string; label: string; value: string; targetId: string; origin: string }
  | { kind: 'field'; id: string; confidence: number; nodeId: string; nodeTitle: string; nodeType: string; label: string; value: string; quote?: string; origin: string }
  | { kind: 'action'; id: string; confidence: number; nodeId: string; nodeTitle: string; nodeType: string; label: string; value: string; quote?: string; origin: string; s: ActionSuggestion };

type Group = { nodeId: string; nodeTitle: string; nodeType: string; items: Item[] };

/** How long a decision can still be undone before it is sent. */
const UNDO_MS = 6000;

/**
 * Decisions wait a few seconds before they are sent, so "Rückgängig" in the toast can simply cancel
 * them. The timers live outside the component: leaving the page still sends what was decided.
 */
const pending = new Map<string, number>();
function sendLater(items: Item[], ok: boolean, done: () => void, fail: (item: Item, e: Error) => void) {
  for (const item of items) {
    const timer = window.setTimeout(() => {
      pending.delete(item.id);
      const verdict = ok ? 'confirmed' : 'rejected';
      const send = item.kind === 'edge' ? api.reviewEdge(item.id, verdict) : item.kind === 'field' ? api.reviewField(item.id, verdict) : meetingApi.reviewAction(item.id, { accept: ok });
      send.then(done, (e: Error) => fail(item, e));
    }, UNDO_MS);
    pending.set(item.id, timer);
  }
}
function cancel(items: Item[]) {
  for (const item of items) {
    window.clearTimeout(pending.get(item.id));
    pending.delete(item.id);
  }
}

/**
 * "Automatic first, correct later": unreviewed decisions grouped by entry, most uncertain first,
 * with a progress bar and undo. Keys: j/k move, y/n decide.
 */
export function Review() {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['review'], queryFn: api.review, refetchInterval: 15_000 });
  const [sel, setSel] = useState(0);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [decided, setDecided] = useState(0);
  // Decided items leave the list at once; undo or an error brings them back.
  const { leaving, gone, remove, restore } = useLeaving();

  const all = useMemo<Item[]>(() => {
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
    // A meeting's suggested to-dos, grouped under the meeting (accepting one creates the task).
    const actions: Item[] = (d.actions ?? []).map((a) => ({
      kind: 'action',
      id: a.id,
      confidence: a.confidence,
      nodeId: a.meetingId,
      nodeTitle: a.meetingTitle ?? t('common.untitled'),
      nodeType: 'note',
      label: t('meeting.actions.fromMeeting'),
      value: a.title,
      ...(a.quote ? { quote: a.speaker ? `${a.speaker}: ${a.quote}` : a.quote } : {}),
      origin: a.origin,
      s: a,
    }));
    return [...edges, ...fields, ...actions].sort((a, b) => a.confidence - b.confidence);
  }, [q.data, t]);
  // Items still waiting to be sent (e.g. decided before leaving the page) stay hidden; fresh ones animate out.
  const open = all.filter((i) => !gone.has(i.id) && (!pending.has(i.id) || leaving.has(i.id)));

  // Groups in order of their most uncertain item; the progress counts against the first total seen.
  const groups = useMemo<Group[]>(() => {
    const map = new Map<string, Group>();
    for (const i of open) {
      const g = map.get(i.nodeId) ?? { nodeId: i.nodeId, nodeTitle: i.nodeTitle, nodeType: i.nodeType, items: [] };
      g.items.push(i);
      map.set(i.nodeId, g);
    }
    return [...map.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, gone, leaving]);
  const flat = groups.flatMap((g) => (collapsed.has(g.nodeId) ? [] : g.items));
  const total = useRef(0);
  // The real pending total (the queue only loads its first page), the number the sidebar badge shows.
  if (q.data && total.current === 0) total.current = Math.max(all.length, q.data.counts.edges + q.data.counts.fields + (q.data.counts.actions ?? 0));

  const [editing, setEditing] = useState<string | null>(null);
  // An edited suggestion is an explicit correction: sent at once, like accepting it on the meeting page.
  const saveEdit = (item: Item, r: { title: string; due: string | null; assigneeId?: string | null }) => {
    remove(item.id);
    setEditing(null);
    setDecided((n) => n + 1);
    meetingApi.reviewAction(item.id, { accept: true, ...r }).then(
      () => {
        toast(t('meeting.actions.accepted'));
        void qc.invalidateQueries({ queryKey: ['review'] });
        void qc.invalidateQueries({ queryKey: ['dashboard'] });
      },
      (e: Error) => {
        restore(item.id);
        setDecided((n) => n - 1);
        toast(t('common.error', { message: e.message }));
      },
    );
  };

  const decide = (items: Item[], ok: boolean) => {
    if (!items.length) return;
    items.forEach((i) => remove(i.id));
    setDecided((n) => n + items.length);
    sendLater(
      items,
      ok,
      () => {
        void qc.invalidateQueries({ queryKey: ['review'] });
        void qc.invalidateQueries({ queryKey: ['dashboard'] });
      },
      (item, e) => {
        restore(item.id);
        setDecided((n) => n - 1);
        toast(t('common.error', { message: e.message }));
      },
    );
    const text = items.length > 1 ? t('review.confirmedN', { count: items.length }) : ok ? t('review.confirmed') : t('review.rejected');
    toast(text, {
      label: t('node.undo'),
      run: () => {
        cancel(items);
        items.forEach((i) => restore(i.id));
        setDecided((n) => n - items.length);
      },
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const item = flat[sel];
      if (e.key === 'j' || e.key === 'ArrowDown') setSel((s) => Math.min(s + 1, flat.length - 1));
      else if (e.key === 'k' || e.key === 'ArrowUp') setSel((s) => Math.max(s - 1, 0));
      else if (item && (e.key === 'y' || e.key === 'Enter')) decide([item], true);
      else if (item && (e.key === 'n' || e.key === 'Backspace')) decide([item], false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => setSel((s) => Math.min(s, Math.max(0, flat.length - 1))), [flat.length]);

  const toggle = (id: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const pct = total.current ? Math.min(100, (decided / total.current) * 100) : 0;

  return (
    <div className="page wide">
      <PageHeader
        icon={ListChecks}
        title={t('review.title')}
        lead={
          <>
            {t('review.lead')} {t('review.keys')} <span className="kbd">j</span> <span className="kbd">k</span> {t('review.keyMove')} ·{' '}
            <span className="kbd">y</span> {t('review.keyYes')} · <span className="kbd">n</span> {t('review.keyNo')}
          </>
        }
      />
      {total.current > 0 && (
        <div className="review-progress" role="status">
          <span className="tabular">{t('review.progress', { done: decided, total: total.current })}</span>
          <span className="review-bar" aria-hidden="true">
            <span style={{ transform: `scaleX(${pct / 100})` }} />
          </span>
        </div>
      )}
      <div className="review-groups">
        {groups.map((g) => {
          const isCollapsed = collapsed.has(g.nodeId);
          return (
            <section key={g.nodeId} className={`panel review-group type-${g.nodeType}`}>
              <header className="review-group-head">
                <button type="button" className="icon-btn" aria-expanded={!isCollapsed} aria-label={g.nodeTitle} title={isCollapsed ? t('review.expand') : t('review.collapse')} onClick={() => toggle(g.nodeId)}>
                  <ChevronDown className={isCollapsed ? 'rot' : ''} />
                </button>
                <NodeIcon type={g.nodeType} />
                <Link to={g.items[0]?.kind === 'action' ? `/meeting/${g.nodeId}` : `/n/${g.nodeId}`} className="review-group-title" {...nodeDragProps({ id: g.nodeId, type: g.nodeType, title: g.nodeTitle })}>
                  {g.nodeTitle}
                </Link>
                <span className="faint review-group-count">{t('review.groupCount', { count: g.items.length })}</span>
                <button type="button" className="btn sm" onClick={() => decide(g.items, true)}>
                  <Check /> {t('review.confirmAll')}
                </button>
              </header>
              {!isCollapsed && (
                <div className="rows review-list">
                  {g.items.map((item) => {
                    const i = flat.indexOf(item);
                    if (item.kind === 'action' && editing === item.id)
                      return (
                        <div key={`${item.kind}-${item.id}`} className="row selected review-edit">
                          <ActionEditForm s={item.s} pending={false} onSave={(r) => saveEdit(item, r)} onCancel={() => setEditing(null)} />
                        </div>
                      );
                    return (
                      <div key={`${item.kind}-${item.id}`} className={`row ${i === sel ? 'selected' : ''} ${leaving.has(item.id) ? 'leaving' : ''}`} onMouseEnter={() => setSel(i)}>
                        <span className="muted review-label">{item.label}</span>
                        <ArrowRight size={14} className="faint review-arrow" />
                        <span className="row-title review-value" title={item.kind !== 'edge' ? item.quote : undefined}>
                          {item.kind === 'edge' ? (
                            <Link to={`/n/${item.targetId}`}>
                              <b>{item.value}</b>
                            </Link>
                          ) : (
                            <b>{item.value}</b>
                          )}
                          {item.kind === 'action' && (item.s.assigneeName || item.s.due) && (
                            <span className="faint review-quote">
                              {item.s.assigneeName}
                              {item.s.assigneeName && item.s.due ? ' · ' : ''}
                              {item.s.due && <DueChip iso={item.s.due} kind="other" />}
                            </span>
                          )}
                          {item.kind !== 'edge' && item.quote && <span className="faint review-quote">{t('common.quote', { text: item.quote })}</span>}
                        </span>
                        <span className="row-meta" title={confidenceLabel(item.confidence)}>
                          {originLabel(item.origin)}
                        </span>
                        {item.kind === 'action' && (
                          <button className="icon-btn" title={t('meeting.actions.edit')} aria-label={t('meeting.actions.edit')} onClick={() => setEditing(item.id)}>
                            <Pencil />
                          </button>
                        )}
                        <button className="icon-btn ok" title={t('review.confirmKey')} aria-label={t('review.confirmKey')} onClick={() => decide([item], true)}>
                          <Check />
                        </button>
                        <button className="icon-btn no" title={t('review.wrongKey')} aria-label={t('review.wrongKey')} onClick={() => decide([item], false)}>
                          <X />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
        {q.data && groups.length === 0 && <div className="empty">{t('review.allDone')}</div>}
      </div>
    </div>
  );
}
