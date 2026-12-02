import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Briefcase, Check, ListPlus, Mail, MailOpen, Mic, NotebookPen, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type NodeDetail } from '../api';
import { canPreview } from '../components/MailSecurity';
import { Thumb } from '../components/Thumb';
import { iconFor, Portal, useDialog, useToast } from '../components/ui';
import { useT } from '../i18n';
import { fieldValue, formatDate, formatLongDate, formatMoney, formatTime, typeLabel } from '../lib/format';
import { useDashActions, type ActionNode } from './actions';

const TEXT_CAP = 20_000;
const DUE_KEYS = ['due_date', 'response_deadline', 'cancel_by'];

/**
 * The dashboard's side panel: a node's essentials (meta, summary, text, the same actions as its
 * row) without leaving the page. A right-hand drawer on wide screens, a bottom sheet on phones.
 */
export function Peek({ node, onClose }: { node: ActionNode; onClose: () => void }) {
  const t = useT();
  const ref = useRef<HTMLElement>(null);
  useDialog(ref, onClose);
  const actions = useDashActions();
  const q = useQuery({ queryKey: ['node', node.id], queryFn: () => api.node(node.id) });
  const d = q.data;
  const type = d?.node.type ?? node.type;
  const title = d?.node.title ?? node.title ?? t('common.untitled');
  const Icon = iconFor(type, d?.node.content_kind ?? null);
  // Opening a mail reads it (for you only); "Ungelesen" brings the dot back.
  const [seen, setSeen] = useState(true);
  useEffect(() => {
    setSeen(true);
    if (node.type === 'email' && node.unread !== false) void actions.setState(node.id, { seen: true });
  }, [node.id, node.type, node.unread, actions]);

  return (
    <Portal>
      <div className="palette-backdrop peek-backdrop" onMouseDown={onClose}>
        <aside ref={ref} className="ed-drawer peek" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onMouseDown={(e) => e.stopPropagation()}>
          <header className="peek-head">
            <span className={`peek-plate type-${type}`} aria-hidden="true">
              <Icon />
            </span>
            <div className="peek-titles">
              <span className="peek-kind">{typeLabel(type)}</span>
              <h2>{title}</h2>
            </div>
            <button type="button" className="icon-btn" onClick={onClose} title={t('common.close')} aria-label={t('common.close')}>
              <X />
            </button>
          </header>
          {!d ? (
            q.isError ? (
              <div className="feed-empty">{t('common.error', { message: (q.error as Error).message })}</div>
            ) : (
              <div className="peek-skel" aria-hidden="true">
                <div className="skeleton" />
                <div className="skeleton" />
                <div className="skeleton tall" />
              </div>
            )
          ) : (
            <>
              <PeekMeta d={d} />
              <PeekActions d={d} seen={seen} setSeen={setSeen} onClose={onClose} />
              {realSummary(d) && <p className="peek-summary">{d.node.summary}</p>}
              <PeekContent d={d} />
            </>
          )}
          <footer className="peek-foot">
            <Link to={`/n/${node.id}`} className="btn primary" onClick={onClose}>
              <ArrowUpRight /> {t('dash.open')}
            </Link>
          </footer>
        </aside>
      </div>
    </Portal>
  );
}

const flat = (x: string) => x.replace(/\s+/g, ' ').trim();
/** A summary is only worth showing when it is not just the start of the text again (as on the node page). */
const realSummary = (d: NodeDetail) => !!d.node.summary && !flat(d.pages.map((p) => p.text).join(' ')).startsWith(flat(d.node.summary).slice(0, 60));

function PeekMeta({ d }: { d: NodeDetail }) {
  const t = useT();
  const actions = useDashActions();
  const field = (keys: string[]) => d.fields.filter((f) => keys.includes(f.key) && f.review !== 'rejected').sort((a, b) => (a.value_date ?? '').localeCompare(b.value_date ?? ''))[0];
  const edge = (kind: string, dir: 'out' | 'in' = 'out') => d.edges.find((e) => e.kind === kind && e.direction === dir && e.review !== 'rejected');
  const rows: Array<[string, React.ReactNode]> = [];
  const sender = edge('sender');
  if (sender) rows.push([t('dash.peek.from'), sender.other_title]);
  if (d.node.type === 'event') {
    const p = d.node.props as { start?: string; end?: string; allDay?: boolean; location?: string | null };
    if (p.start) {
      const s = new Date(p.start);
      rows.push([t('dash.peek.when'), p.allDay ? formatDate(p.start) : `${formatLongDate(s)}, ${formatTime(s)}${p.end ? `–${formatTime(new Date(p.end))}` : ''}`]);
    }
    if (p.location) rows.push([t('dash.peek.where'), p.location]);
  } else if (d.node.occurred_at) {
    rows.push([d.node.type === 'task' ? t('dash.peek.due') : t('dash.peek.date'), formatDate(d.node.occurred_at)]);
  }
  const amount = field(['amount_gross']);
  if (amount?.value_num != null) rows.push([t('dash.peek.amount'), formatMoney(Number(amount.value_num))]);
  const due = field(DUE_KEYS);
  if (due && d.node.type !== 'task') rows.push([t('dash.peek.due'), fieldValue(due)]);
  const forDoc = d.node.type === 'task' ? edge('due_for') : undefined;
  if (forDoc)
    rows.push([
      t('dash.peek.for'),
      <button type="button" className="link-btn" onClick={() => actions.peek({ id: forDoc.other_id, type: forDoc.other_type, title: forDoc.other_title })}>
        {forDoc.other_title ?? t('common.untitled')}
      </button>,
    ]);
  const inCase = edge('in_case');
  if (inCase)
    rows.push([
      t('dash.peek.case'),
      <Link to={`/case/${inCase.other_id}`} className="link-btn">
        {inCase.other_title ?? t('common.untitled')}
      </Link>,
    ]);
  if (!rows.length) return null;
  return (
    <dl className="peek-meta">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function PeekActions({ d, seen, setSeen, onClose }: { d: NodeDetail; seen: boolean; setSeen: (v: boolean) => void; onClose: () => void }) {
  const t = useT();
  const actions = useDashActions();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const node = { id: d.node.id, type: d.node.type, title: d.node.title };
  const taskDone = useMutation({
    mutationFn: () => api.updateTask(d.node.id, { done: true }),
    onSuccess: () => {
      toast(t('zia.feed.doneToast'));
      void qc.invalidateQueries();
      onClose();
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  const type = d.node.type;
  return (
    <div className="peek-actions">
      {type === 'email' && (
        <>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setSeen(!seen);
              void actions.setState(d.node.id, { seen: !seen });
            }}
          >
            {seen ? <Mail /> : <MailOpen />} {seen ? t('dash.mails.markUnread') : t('dash.mails.markRead')}
          </button>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              void actions.setState(d.node.id, { done: true });
              toast(t('dash.mails.doneToast'), { label: t('dash.undo'), run: () => void actions.setState(d.node.id, { done: false }) });
              onClose();
            }}
          >
            <Check /> {t('dash.mails.done')}
          </button>
        </>
      )}
      {type === 'event' && (
        <>
          <button type="button" className="btn sm" onClick={() => actions.eventNote(node)}>
            <NotebookPen /> {t('dash.events.note')}
          </button>
          <button type="button" className="btn sm" onClick={() => navigate(`/meeting/new?event=${d.node.id}`)}>
            <Mic /> {t('dash.events.meeting')}
          </button>
        </>
      )}
      {type === 'task' && (
        <button type="button" className="btn sm" disabled={taskDone.isPending} onClick={() => taskDone.mutate()}>
          <Check /> {t('zia.feed.done')}
        </button>
      )}
      {type !== 'event' && type !== 'task' && (
        <>
          <button type="button" className="btn sm" onClick={() => actions.createTask(node)}>
            <ListPlus /> {t('dash.task.short')}
          </button>
          <button type="button" className="btn sm" onClick={() => actions.assignCase(node)}>
            <Briefcase /> {t('dash.case.short')}
          </button>
        </>
      )}
    </div>
  );
}

function PeekContent({ d }: { d: NodeDetail }) {
  const t = useT();
  const text = d.pages.map((p) => p.text).join('\n\n').trim();
  const desc = d.node.type === 'event' ? ((d.node.props as { description?: string | null }).description ?? '') : '';
  const body = (text || desc).slice(0, TEXT_CAP);
  const image = !!d.node.blob_sha256 && canPreview(d.node) && /^(application\/pdf|image\/(png|jpe?g|gif|webp|avif))$/.test(d.node.mime ?? '');
  return (
    <div className="peek-content">
      {image && <Thumb id={d.node.id} type={d.node.type} kind={d.node.content_kind ?? null} available className="peek-thumb" />}
      {body ? <div className="peek-text">{body}{text.length > TEXT_CAP ? ' …' : ''}</div> : !image && <div className="feed-empty">{t('node.noText')}</div>}
    </div>
  );
}
