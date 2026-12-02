import { ArrowRight, Briefcase, Check, ListPlus, Mail, MailOpen } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Attention, ImportantMail, MailReason } from '../api';
import { useLeaving, useToast } from '../components/ui';
import { useT, type MessageKey } from '../i18n';
import { nodeDragProps } from '../lib/dnd';
import { formatMoney, relativeTime } from '../lib/format';
import { useDashActions, type ActionNode } from './actions';
import { DueChip } from './due';
import { DashCard, roving } from './layout';

const REASON: Record<MailReason, MessageKey> = {
  deadline: 'dash.mails.reasons.deadline',
  amount: 'dash.mails.reasons.amount',
  task: 'dash.mails.reasons.task',
  case: 'dash.mails.reasons.case',
  known: 'dash.mails.reasons.known',
};

/**
 * New mail that matters (never spam or newsletters), ranked by deadlines, amounts, tasks, cases
 * and known senders. When nothing scores, the card says so honestly: "Neueste Mails".
 */
export function MailsCard({ a }: { a: Attention }) {
  const t = useT();
  const toast = useToast();
  const actions = useDashActions();
  const { leaving, gone, remove, restore } = useLeaving();
  const items = a.mails.items.filter((m) => !gone.has(m.id));
  const unread = items.filter((m) => m.unread).length;
  const ranked = items.some((m) => m.score > 1);
  const list: ActionNode[] = items.map((m) => ({ id: m.id, type: 'email', title: m.title, unread: m.unread }));
  const done = (m: ImportantMail) => {
    remove(m.id);
    actions.setState(m.id, { done: true }).then(
      () => toast(t('dash.mails.doneToast'), { label: t('dash.undo'), run: () => void actions.setState(m.id, { done: false }).then(() => restore(m.id)) }),
      () => restore(m.id),
    );
  };
  return (
    <DashCard
      id="mails"
      icon={Mail}
      title={items.length && !ranked ? t('dash.mails.latest') : undefined}
      count={unread ? t('dash.mails.unread', { count: unread }) : t('dash.mails.allRead')}
      empty={items.length === 0 ? t('dash.mails.empty') : undefined}
      more={
        <Link to="/inbox" className="more">
          {t('nav.inbox')} <ArrowRight size={12} />
        </Link>
      }
    >
      <div className="glass-list" onKeyDown={roving}>
        {items.map((m, i) => (
          <MailRow key={m.id} m={m} first={i === 0} list={list} leaving={leaving.has(m.id)} onDone={() => done(m)} />
        ))}
        {a.mails.total > a.mails.items.length && (
          <Link to="/inbox" className="cal-more">
            {t('dash.mails.more', { count: a.mails.total - a.mails.items.length })}
          </Link>
        )}
      </div>
    </DashCard>
  );
}

function MailRow({ m, first, list, leaving, onDone }: { m: ImportantMail; first: boolean; list: ActionNode[]; leaving: boolean; onDone: () => void }) {
  const t = useT();
  const actions = useDashActions();
  const node = list.find((n) => n.id === m.id)!;
  const reasons = m.reasons.filter((r) => r !== 'amount' && !(r === 'deadline' && m.due));
  return (
    <div className={`dash-row mail-row ${m.unread ? 'unread' : ''} ${leaving ? 'leaving' : ''}`} {...nodeDragProps(node)}>
      <span className="unread-dot" aria-hidden="true" />
      <button type="button" className="dash-row-main" data-rove tabIndex={first ? 0 : -1} onClick={() => actions.peek(node, list)} title={m.title ?? undefined}>
        <span className="t">
          {m.unread && <span className="sr-only">{t('dash.mails.unreadLabel')}: </span>}
          {m.title ?? t('common.untitled')}
        </span>
        <span className="m">
          {m.due && <DueChip iso={m.due} kind={m.reasons.includes('amount') ? 'pay' : 'other'} />}
          {m.amount !== null && <span className="reason money">{formatMoney(m.amount)}</span>}
          <span className="m-text">
            {m.from?.title ?? t('dash.mails.unknownSender')} · {relativeTime(m.date)}
          </span>
          {reasons.map((r) => (
            <span key={r} className="reason">
              {r === 'case' && m.case?.title ? m.case.title : t(REASON[r])}
            </span>
          ))}
        </span>
      </button>
      <span className="row-hover">
        <button
          type="button"
          className="icon-btn"
          tabIndex={-1}
          title={m.unread ? t('dash.mails.markRead') : t('dash.mails.markUnread')}
          aria-label={m.unread ? t('dash.mails.markRead') : t('dash.mails.markUnread')}
          onClick={() => void actions.setState(m.id, { seen: m.unread })}
        >
          {m.unread ? <MailOpen /> : <Mail />}
        </button>
        <button type="button" className="icon-btn" tabIndex={-1} title={t('dash.task.short')} aria-label={t('dash.task.short')} onClick={() => actions.createTask(node)}>
          <ListPlus />
        </button>
        <button type="button" className="icon-btn" tabIndex={-1} title={t('dash.case.short')} aria-label={t('dash.case.short')} onClick={() => actions.assignCase(node)}>
          <Briefcase />
        </button>
      </span>
      <button type="button" className="icon-btn row-ok" tabIndex={-1} title={t('dash.mails.done')} aria-label={t('dash.mails.done')} onClick={onDone}>
        <Check />
      </button>
    </div>
  );
}
