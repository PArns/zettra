import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlarmClock, ArrowUpRight, Briefcase, Check, ChevronDown, ChevronUp, Copy, FileSignature, ListPlus, Mail, MailOpen, Mic, NotebookPen, QrCode, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type Field, type NodeDetail } from '../api';
import { canPreview } from '../components/MailSecurity';
import { Thumb } from '../components/Thumb';
import { iconFor, Portal, useDialog, useToast } from '../components/ui';
import { useT, type MessageKey } from '../i18n';
import { dueKind, type DueKind } from '../lib/due';
import { fieldLabel, fieldValue, formatDate, formatLongDate, formatMoney, formatTime, typeLabel } from '../lib/format';
import { useDashActions, type ActionNode } from './actions';
import { DueChip } from './due';
import { RescheduleButton } from './reschedule';

const TEXT_CAP = 20_000;
/** The extracted fields worth seeing at a glance, in this order. */
const FIELD_KEYS = ['issuer', 'amount_gross', 'monthly_cost', 'due_date', 'response_deadline', 'cancel_by', 'contract_end', 'notice_period', 'iban', 'invoice_no', 'customer_no', 'contract_no'];
const DATE_KIND: Record<string, DueKind> = { due_date: 'pay', response_deadline: 'other', cancel_by: 'cancel', contract_end: 'other' };
const MAIL_HEAD = /^(betreff|von|an|cc|datum|subject|from|to|date)\s*:/i;

/**
 * The dashboard's side panel, built for triage: a node's essentials (meta, extracted fields with
 * their review state, summary, text) and every action of its row, without leaving the page.
 * j/k (or ↑/↓) step through the rows of the card it came from; e, s, p and c trigger the marked
 * actions. A right-hand drawer on wide screens, a bottom sheet on phones.
 */
export function Peek({ node, list, onStep, onClose }: { node: ActionNode; list: ActionNode[]; onStep: (n: ActionNode) => void; onClose: () => void }) {
  const t = useT();
  const ref = useRef<HTMLElement>(null);
  useDialog(ref, onClose);
  const actions = useDashActions();
  const q = useQuery({ queryKey: ['node', node.id], queryFn: () => api.node(node.id) });
  const d = q.data?.node.id === node.id ? q.data : undefined;
  const type = d?.node.type ?? node.type;
  const title = d?.node.title ?? node.title ?? t('common.untitled');
  const Icon = iconFor(type, d?.node.content_kind ?? null);
  const at = list.findIndex((x) => x.id === node.id);
  const step = (dir: 1 | -1) => {
    const next = list[at + dir];
    if (next) onStep(next);
  };
  // Opening an unread mail reads it (for you only); "Ungelesen" brings the dot back.
  const [seen, setSeen] = useState(true);
  useEffect(() => {
    setSeen(true);
    if (node.type === 'email' && node.unread !== false) void actions.setState(node.id, { seen: true });
  }, [node.id, node.type, node.unread, actions]);

  // The footer names only the keys this entry offers (an appointment has none to tick or pay).
  const [keys, setKeys] = useState<string[]>([]);
  useEffect(() => {
    const found = [...(ref.current?.querySelectorAll<HTMLElement>('[data-key]') ?? [])].map((b) => b.dataset.key!);
    setKeys(['e', 's', 'p', 'c'].filter((k) => found.includes(k)));
  }, [d, type]);

  const onKey = (e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'j' || e.key === 'ArrowDown') {
      e.preventDefault();
      step(1);
    } else if (e.key === 'k' || e.key === 'ArrowUp') {
      e.preventDefault();
      step(-1);
    } else if (/^[espc]$/.test(e.key)) {
      const b = ref.current?.querySelector<HTMLButtonElement>(`[data-key="${e.key}"]:not(:disabled)`);
      if (b) {
        e.preventDefault();
        b.click();
      }
    }
  };

  return (
    <Portal>
      <div className="palette-backdrop peek-backdrop" onMouseDown={onClose}>
        <aside ref={ref} className="ed-drawer peek" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKey}>
          <header className="peek-head">
            <span className={`peek-plate type-${type}`} aria-hidden="true">
              <Icon />
            </span>
            <div className="peek-titles">
              <span className="peek-kind">
                {typeLabel(type)}
                {list.length > 1 && <span className="tabular"> · {t('dash.peek.position', { n: at + 1, total: list.length })}</span>}
              </span>
              <h2>{title}</h2>
            </div>
            {list.length > 1 && (
              <>
                <button type="button" className="icon-btn" disabled={at <= 0} onClick={() => step(-1)} title={t('dash.peek.prev')} aria-label={t('dash.peek.prev')}>
                  <ChevronUp />
                </button>
                <button type="button" className="icon-btn" disabled={at >= list.length - 1} onClick={() => step(1)} title={t('dash.peek.next')} aria-label={t('dash.peek.next')}>
                  <ChevronDown />
                </button>
              </>
            )}
            <button type="button" className="icon-btn" onClick={onClose} title={t('common.close')} aria-label={t('common.close')}>
              <X />
            </button>
          </header>
          <div className="peek-body">
          {!d ? (
            q.isError ? (
              <div className="feed-empty peek-pad">{t('common.error', { message: (q.error as Error).message })}</div>
            ) : (
              <div className="peek-skel" aria-hidden="true">
                <div className="skeleton" />
                <div className="skeleton" />
                <div className="skeleton tall" />
              </div>
            )
          ) : type === 'task' ? (
            <TaskPeek key={d.node.id} d={d} onClose={onClose} />
          ) : (
            <NodePeek key={d.node.id} d={d} seen={seen} setSeen={setSeen} onClose={onClose} />
          )}
          </div>
          <footer className="peek-foot">
            <span className="peek-keys">{[t('dash.peek.keyStep'), ...keys.map((k) => t(`dash.peek.key.${k}` as MessageKey))].join(' · ')}</span>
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
const edgeOf = (d: NodeDetail, kind: string, dir: 'out' | 'in' = 'out') => d.edges.find((e) => e.kind === kind && e.direction === dir && e.review !== 'rejected');

function MetaList({ rows }: { rows: Array<[string, ReactNode]> }) {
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

/** Mail, appointment, document or note. */
function NodePeek({ d, seen, setSeen, onClose }: { d: NodeDetail; seen: boolean; setSeen: (v: boolean) => void; onClose: () => void }) {
  const t = useT();
  const rows: Array<[string, ReactNode]> = [];
  const sender = edgeOf(d, 'sender');
  if (sender) rows.push([t('dash.peek.from'), sender.other_title]);
  if (d.node.type === 'event') {
    const p = d.node.props as { start?: string; end?: string; allDay?: boolean; location?: string | null };
    if (p.start) {
      const s = new Date(p.start);
      rows.push([t('dash.peek.when'), p.allDay ? formatDate(p.start) : `${formatLongDate(s)}, ${formatTime(s)}${p.end ? `–${formatTime(new Date(p.end))}` : ''}`]);
    }
    if (p.location) rows.push([t('dash.peek.where'), p.location]);
    const people = d.edges.filter((e) => e.kind === 'participant' && e.direction === 'out' && e.review !== 'rejected').map((e) => e.other_title).filter(Boolean);
    if (people.length) rows.push([t('dash.peek.with'), people.join(', ')]);
  } else if (d.node.occurred_at) {
    rows.push([t('dash.peek.date'), formatDate(d.node.occurred_at)]);
  }
  const inCase = edgeOf(d, 'in_case');
  if (inCase)
    rows.push([
      t('dash.peek.case'),
      <Link to={`/case/${inCase.other_id}`} className="link-btn">
        {inCase.other_title ?? t('common.untitled')}
      </Link>,
    ]);
  return (
    <>
      <MetaList rows={rows} />
      <PeekActions d={d} seen={seen} setSeen={setSeen} onClose={onClose} />
      <PeekFields fields={d.fields} />
      {realSummary(d) && <p className="peek-summary">{d.node.summary}</p>}
      <PeekContent d={d} />
    </>
  );
}

/** Extracted facts with their review state: machine guesses are visibly marked until confirmed. */
function PeekFields({ fields }: { fields: Field[] }) {
  const t = useT();
  const shown = FIELD_KEYS.flatMap((k) => {
    const f = fields.filter((x) => x.key === k && x.review !== 'rejected').sort((a, b) => b.confidence - a.confidence)[0];
    return f ? [f] : [];
  });
  if (!shown.length) return null;
  return (
    <dl className="peek-meta peek-fields">
      {shown.map((f) => (
        <div key={f.id}>
          <dt>{fieldLabel(f.key)}</dt>
          <dd>
            <span className="tabular">{f.value_num != null && /amount|cost/.test(f.key) ? formatMoney(Number(f.value_num)) : fieldValue(f)}</span>
            {f.value_date && DATE_KIND[f.key] && <DueChip iso={f.value_date} kind={DATE_KIND[f.key]!} />}
            {f.review === 'unreviewed' && (
              <span className="unrev" title={t('dash.peek.unreviewedTitle')}>
                {t('dash.peek.unreviewed')}
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function PeekActions({ d, seen, setSeen, onClose }: { d: NodeDetail; seen: boolean; setSeen: (v: boolean) => void; onClose: () => void }) {
  const t = useT();
  const actions = useDashActions();
  const navigate = useNavigate();
  const toast = useToast();
  const node = { id: d.node.id, type: d.node.type, title: d.node.title };
  const type = d.node.type;
  const cancelable = d.fields.some((f) => (f.key === 'cancel_by' || f.key === 'notice_period') && f.review !== 'rejected');
  const letter = useLetter(d.node.id);
  return (
    <>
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
              data-key="e"
              onClick={() => {
                void actions.setState(d.node.id, { done: true });
                toast(t('dash.mails.doneToast'), { label: t('dash.undo'), run: () => void actions.setState(d.node.id, { done: false }) });
                onClose();
              }}
            >
              <Check /> {t('dash.mails.done')} <kbd>e</kbd>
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
        {type !== 'event' && (
          <>
            {cancelable && <LetterButton letter={letter} />}
            <button type="button" className="btn sm" onClick={() => actions.createTask(node)}>
              <ListPlus /> {t('dash.task.short')}
            </button>
            <button type="button" className="btn sm" onClick={() => actions.assignCase(node)}>
              <Briefcase /> {t('dash.case.short')}
            </button>
          </>
        )}
      </div>
      <LetterView letter={letter} />
    </>
  );
}

function useLetter(docId: string | null) {
  return useMutation({ mutationFn: () => api.cancellation(docId!) });
}

function LetterButton({ letter }: { letter: ReturnType<typeof useLetter> }) {
  const t = useT();
  return (
    <button type="button" className="btn sm" data-key="c" disabled={letter.isPending} aria-pressed={!!letter.data} onClick={() => (letter.data ? letter.reset() : letter.mutate())}>
      <FileSignature /> {t('zia.feed.draftCancel')} <kbd>c</kbd>
    </button>
  );
}

function LetterView({ letter }: { letter: ReturnType<typeof useLetter> }) {
  const t = useT();
  const toast = useToast();
  if (letter.isError) return <div className="feed-empty peek-pad">{t('common.error', { message: (letter.error as Error).message })}</div>;
  if (!letter.data) return null;
  return (
    <div className="peek-letter">
      <pre className="letter">{letter.data.letter}</pre>
      <div className="peek-letter-foot">
        <span className="answer-mode">{t('zia.feed.letterHint')}</span>
        <button
          type="button"
          className="btn sm"
          onClick={() => {
            void navigator.clipboard?.writeText(letter.data!.letter);
            toast(t('common.copied'));
          }}
        >
          <Copy /> {t('common.copy')}
        </button>
      </div>
    </div>
  );
}

/** A task: what it is for (the document's preview and facts) and every action of its feed row. */
function TaskPeek({ d, onClose }: { d: NodeDetail; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const actions = useDashActions();
  const forEdge = edgeOf(d, 'due_for');
  const doc = useQuery({ queryKey: ['node', forEdge?.other_id], queryFn: () => api.node(forEdge!.other_id), enabled: !!forEdge });
  const kind = String((d.node.props as { kind?: string }).kind ?? 'todo');
  const due = d.node.occurred_at?.slice(0, 10) ?? null;
  const canPay = kind === 'pay' && !!doc.data?.fields.some((f) => f.key === 'iban' && f.review !== 'rejected');
  const [giro, setGiro] = useState(false);
  const letter = useLetter(forEdge?.other_id ?? null);
  const update = useMutation({
    mutationFn: (patch: { done?: boolean; dismissed?: boolean; snoozeDays?: number }) => api.updateTask(d.node.id, patch),
    onSuccess: (_r, patch) => {
      toast(patch.done ? t('zia.feed.doneToast') : patch.snoozeDays ? t('zia.feed.snoozedToast') : t('zia.feed.dismissedToast'));
      void qc.invalidateQueries();
      onClose();
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  const rows: Array<[string, ReactNode]> = [];
  if (due)
    rows.push([
      t('dash.peek.due'),
      <>
        <span className="tabular">{formatDate(due)}</span> <DueChip iso={due} kind={dueKind(kind)} />
      </>,
    ]);
  // A meeting's task links to the meeting page, at the moment it was said or written.
  const meeting = d.node.props as { meetingId?: string; at?: number; utteranceId?: string | null };
  // Its context is the meeting page (marks and transcript), not a document preview.
  const fromMeeting = !!forEdge && meeting.meetingId === forEdge.other_id;
  if (fromMeeting)
    rows.push([
      t('meeting.actions.forMeeting'),
      <Link className="link-btn" to={`/meeting/${meeting.meetingId}${meeting.at != null ? `?t=${meeting.at}${meeting.utteranceId ? `&u=${meeting.utteranceId}` : ''}` : ''}`} onClick={onClose}>
        {forEdge.other_title ?? t('common.untitled')}
      </Link>,
    ]);
  else if (forEdge)
    rows.push([
      t('dash.peek.for'),
      <button type="button" className="link-btn" onClick={() => actions.peek({ id: forEdge.other_id, type: forEdge.other_type, title: forEdge.other_title })}>
        {forEdge.other_title ?? t('common.untitled')}
      </button>,
    ]);
  return (
    <>
      <MetaList rows={rows} />
      <div className="peek-actions">
        <button type="button" className="btn sm primary" data-key="e" disabled={update.isPending} onClick={() => update.mutate({ done: true })}>
          <Check /> {t('zia.feed.done')} <kbd>e</kbd>
        </button>
        <button type="button" className="btn sm" data-key="s" disabled={update.isPending} onClick={() => update.mutate({ snoozeDays: 1 })}>
          <AlarmClock /> {t('zia.feed.snooze')} <kbd>s</kbd>
        </button>
        <RescheduleButton task={{ id: d.node.id, title: d.node.title ?? '' }} className="btn sm" label />
        {canPay && (
          <button type="button" className="btn sm" data-key="p" aria-pressed={giro} onClick={() => setGiro((g) => !g)}>
            <QrCode /> {t('zia.feed.giro')} <kbd>p</kbd>
          </button>
        )}
        {kind === 'cancel_review' && forEdge && <LetterButton letter={letter} />}
        <button type="button" className="btn sm ghost" disabled={update.isPending} onClick={() => update.mutate({ dismissed: true })}>
          <X /> {t('zia.feed.dismiss')}
        </button>
      </div>
      {giro && forEdge && (
        <div className="peek-giro">
          <img src={`/api/nodes/${forEdge.other_id}/girocode.svg`} alt="GiroCode" className="girocode" />
          <p className="answer-mode">{t('zia.feed.giroHint')}</p>
        </div>
      )}
      <LetterView letter={letter} />
      {forEdge &&
        !fromMeeting &&
        (doc.data ? (
          <>
            <PeekFields fields={doc.data.fields} />
            <PeekContent d={doc.data} />
          </>
        ) : (
          <div className="peek-skel" aria-hidden="true">
            <div className="skeleton tall" />
          </div>
        ))}
      {!forEdge && <PeekContent d={d} />}
    </>
  );
}

function PeekContent({ d }: { d: NodeDetail }) {
  const t = useT();
  let text = d.pages.map((p) => p.text).join('\n\n').trim();
  // A mail's text starts with Betreff/Von lines the meta above already shows.
  if (d.node.type === 'email') {
    const lines = text.split('\n');
    let i = 0;
    while (i < lines.length && (MAIL_HEAD.test(lines[i]!) || !lines[i]!.trim())) i++;
    text = lines.slice(i).join('\n').trim();
  }
  const desc = d.node.type === 'event' ? ((d.node.props as { description?: string | null }).description ?? '') : '';
  const body = (text || desc).slice(0, TEXT_CAP);
  const image = !!d.node.blob_sha256 && canPreview(d.node) && /^(application\/pdf|image\/(png|jpe?g|gif|webp|avif))$/.test(d.node.mime ?? '');
  return (
    <div className="peek-content">
      {image && <Thumb id={d.node.id} type={d.node.type} kind={d.node.content_kind ?? null} available className="peek-thumb" />}
      {body ? (
        <div className="peek-text">
          {body}
          {text.length > TEXT_CAP ? ' …' : ''}
        </div>
      ) : (
        // An appointment without a description says nothing here; its facts are above.
        !image && d.node.type !== 'event' && <div className="feed-empty">{t('node.noText')}</div>
      )}
    </div>
  );
}
