import { ArrowRight, Briefcase, Check, ListPlus, Mail, MailOpen } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Attention, ImportantMail, MailReason } from '../api';
import { useLeaving, useToast } from '../components/ui';
import { useT, type MessageKey } from '../i18n';
import { nodeDragProps } from '../lib/dnd';
import { daysUntil, formatDate, formatMoney, relativeTime } from '../lib/format';
import { useDashActions } from './actions';
import { DashCard } from './layout';

const REASON: Record<MailReason, MessageKey> = {
  deadline: 'dash.mails.reasons.deadline',
  amount: 'dash.mails.reasons.amount',
  task: 'dash.mails.reasons.task',
  case: 'dash.mails.reasons.case',
  known: 'dash.mails.reasons.known',
};

/** New mails that matter (never spam or newsletters), ranked by deadlines, amounts, tasks, cases and known senders. */
export function MailsCard({ a }: { a: Attention }) {
  const t = useT();
  const toast = useToast();
  const actions = useDashActions();
  const { leaving, gone, remove, restore } = useLeaving();
  const items = a.mails.items.filter((m) => !gone.has(m.id));
  const unread = items.filter((m) => m.unread).length;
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
      count={unread ? t('dash.mails.unread', { count: unread }) : t('dash.mails.allRead')}
      more={
        <Link to="/inbox" className="more" title={t('nav.inbox')}>
          {t('nav.inbox')} <ArrowRight size={12} />
        </Link>
      }
    >
      {items.length === 0 ? (
        <div className="feed-empty ok-empty">
          <Check size={15} /> {t('dash.mails.empty')}
        </div>
      ) : (
        <div className="glass-list">
          {items.map((m) => (
            <MailRow key={m.id} m={m} leaving={leaving.has(m.id)} onDone={() => done(m)} />
          ))}
          {a.mails.total > a.mails.items.length && (
            <Link to="/inbox" className="cal-more">
              {t('dash.mails.more', { count: a.mails.total - a.mails.items.length })}
            </Link>
          )}
        </div>
      )}
    </DashCard>
  );
}

function MailRow({ m, leaving, onDone }: { m: ImportantMail; leaving: boolean; onDone: () => void }) {
  const t = useT();
  const actions = useDashActions();
  const node = { id: m.id, type: 'email', title: m.title, unread: m.unread };
  const open = () => actions.peek(node);
  const d = m.due ? daysUntil(m.due) : null;
  const dueCls = d === null ? '' : d <= 1 ? 'today' : d <= 7 ? 'soon' : '';
  return (
    <div className={`dash-row mail-row ${m.unread ? 'unread' : ''} ${leaving ? 'leaving' : ''}`} {...nodeDragProps(node)}>
      <span className="unread-dot" aria-label={m.unread ? t('dash.mails.unreadLabel') : undefined} />
      <button type="button" className="dash-row-main" onClick={open} title={m.title ?? undefined}>
        <span className="t">{m.title ?? t('common.untitled')}</span>
        <span className="m">
          {m.from?.title ?? t('dash.mails.unknownSender')} · {relativeTime(m.date)}
          {m.reasons.filter((r) => r !== 'deadline' && r !== 'amount').map((r) => (
            <span key={r} className="reason">
              {r === 'case' && m.case?.title ? m.case.title : t(REASON[r])}
            </span>
          ))}
        </span>
      </button>
      <span className="dash-row-aside">
        {m.due ? (
          <span className={`due ${dueCls}`} title={t('zia.feed.dueOn', { date: formatDate(m.due) })}>
            {d! < 0 ? t('zia.feed.due.overdue', { count: -d! }) : d === 0 ? t('zia.feed.due.today') : d === 1 ? t('zia.feed.due.tomorrow') : formatDate(m.due)}
          </span>
        ) : m.amount !== null ? (
          <span className="due quiet">{formatMoney(m.amount)}</span>
        ) : null}
      </span>
      <span className="task-actions">
        <button
          type="button"
          className="icon-btn"
          title={m.unread ? t('dash.mails.markRead') : t('dash.mails.markUnread')}
          aria-label={m.unread ? t('dash.mails.markRead') : t('dash.mails.markUnread')}
          onClick={() => void actions.setState(m.id, { seen: m.unread })}
        >
          {m.unread ? <MailOpen /> : <Mail />}
        </button>
        <button type="button" className="icon-btn" title={t('dash.task.short')} aria-label={t('dash.task.short')} onClick={() => actions.createTask(node)}>
          <ListPlus />
        </button>
        <button type="button" className="icon-btn" title={t('dash.case.short')} aria-label={t('dash.case.short')} onClick={() => actions.assignCase(node)}>
          <Briefcase />
        </button>
        <button type="button" className="icon-btn ok" title={t('dash.mails.done')} aria-label={t('dash.mails.done')} onClick={onDone}>
          <Check />
        </button>
      </span>
    </div>
  );
}
