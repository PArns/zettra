import { AlertTriangle, CalendarClock, CheckCircle2, ClipboardCheck, ListChecks, Loader, Mail, Sun } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Attention, Dashboard } from '../api';
import { useT } from '../i18n';
import { ymd } from '../lib/calendar';
import { isoDay } from '../lib/dnd';
import { formatLongDate, formatTime } from '../lib/format';
import { useDashActions, type ActionNode } from './actions';
import { dayOf } from './events';

interface Item {
  key: string;
  kind: 'event' | 'task' | 'mail';
  /** Minutes since midnight; overdue first (-2), all-day (-1), untimed tasks at the end. */
  sort: number;
  time: string;
  title: string;
  sub: string | null;
  overdue?: boolean;
  node: ActionNode;
}

const minutes = (d: Date) => d.getHours() * 60 + d.getMinutes();

/** Today in one row, in time order: appointments, tasks due or overdue, and important unread mail that came in today. */
export function buildToday(a: Attention, t: ReturnType<typeof useT>): Item[] {
  const today = isoDay(0);
  const items: Item[] = [];
  for (const e of a.events) {
    if (dayOf(e) !== today) continue;
    const s = new Date(e.start);
    items.push({ key: `e${e.id}`, kind: 'event', sort: e.all_day ? -1 : minutes(s), time: e.all_day ? t('dash.events.allDay') : formatTime(s), title: e.title ?? t('common.untitled'), sub: e.location, node: { id: e.id, type: 'event', title: e.title } });
  }
  for (const task of a.tasks) {
    if (task.bucket !== 'overdue' && task.bucket !== 'today') continue;
    const overdue = task.bucket === 'overdue';
    items.push({ key: `t${task.id}`, kind: 'task', sort: overdue ? -2 : 24 * 60, time: overdue ? t('zia.feed.buckets.overdue') : t('dash.today.dueToday'), title: task.title, sub: task.docTitle, overdue, node: { id: task.id, type: 'task', title: task.title } });
  }
  for (const m of a.mails.items) {
    const d = new Date(m.date);
    if (!m.unread || ymd(d) !== today) continue;
    items.push({ key: `m${m.id}`, kind: 'mail', sort: minutes(d), time: formatTime(d), title: m.title ?? t('common.untitled'), sub: m.from?.title ?? null, node: { id: m.id, type: 'email', title: m.title } });
  }
  return items.sort((x, y) => x.sort - y.sort);
}

const KIND_ICON = { event: CalendarClock, task: ListChecks, mail: Mail } as const;

/**
 * "Heute": the day at a glance under the greeting. The head counts what needs you (overdue, due,
 * appointments, unread mail, decisions to review, files still processing); the track lays today's
 * items out in time order with a "now" marker. Every item opens the side panel.
 */
export function TodayStrip({ a, d }: { a: Attention | undefined; d: Dashboard | undefined }) {
  const t = useT();
  const actions = useDashActions();
  const items = a ? buildToday(a, t) : null;
  const now = minutes(new Date());
  const nowAt = items ? items.findIndex((i) => i.sort > now && i.sort < 24 * 60) : -1;
  const overdue = a?.counts.overdue ?? 0;
  const dueToday = a?.counts.today ?? 0;
  const eventsToday = items?.filter((i) => i.kind === 'event').length ?? 0;
  const unread = a?.mails.unread ?? 0;
  const review = d?.reviewPending ?? 0;
  const ingesting = d?.status.ingesting ?? 0;
  return (
    <section className="glass card today-strip" aria-label={t('dash.today.title')}>
      <div className="today-head">
        <span className="today-title">
          <Sun /> {t('dash.today.title')} <span className="faint">{formatLongDate(new Date())}</span>
        </span>
        <span className="glance">
          {overdue > 0 && (
            <span className="glance-chip danger" title={t('dash.today.overdueTitle')}>
              <AlertTriangle /> {t('dash.today.overdue', { count: overdue })}
            </span>
          )}
          <span className="glance-chip" title={t('dash.today.dueTitle')}>
            <ListChecks /> <b>{dueToday}</b> {t('dash.today.due')}
          </span>
          <span className="glance-chip" title={t('dash.today.eventsTitle')}>
            <CalendarClock /> <b>{eventsToday}</b> {t('dash.today.events')}
          </span>
          <span className="glance-chip" title={t('dash.today.mailsTitle')}>
            <Mail /> <b>{unread}</b> {t('dash.today.mails')}
          </span>
          {review > 0 && (
            <Link to="/review" className="glance-chip link" title={t('dash.today.reviewTitle')}>
              <ClipboardCheck /> <b>{review}</b> {t('dash.today.review')}
            </Link>
          )}
          {ingesting > 0 && (
            <Link to="/inbox" className="glance-chip link" title={t('dash.today.ingestingTitle')}>
              <Loader className="spin" /> <b>{ingesting}</b> {t('dash.today.ingesting')}
            </Link>
          )}
        </span>
      </div>
      <div className="today-track" role="list">
        {items === null ? (
          [0, 1, 2].map((i) => <span key={i} className="today-item skeleton" aria-hidden="true" />)
        ) : items.length === 0 ? (
          <div className="today-empty">
            <CheckCircle2 /> {t('dash.today.empty')}
          </div>
        ) : (
          items.map((i, n) => {
            const Icon = KIND_ICON[i.kind];
            return (
              <span key={i.key} className="today-slot" role="listitem">
                {n === nowAt && <span className="today-now" title={`${t('dash.today.now')} ${formatTime(new Date())}`} aria-label={t('dash.today.now')} />}
                <button type="button" className={`today-item k-${i.kind} ${i.overdue ? 'overdue' : ''} ${i.sort >= 0 && i.sort < now && i.kind === 'event' ? 'past' : ''}`} onClick={() => actions.peek(i.node)}>
                  <span className="today-time">
                    <Icon /> {i.time}
                  </span>
                  <span className="today-name">{i.title}</span>
                  {i.sub && <span className="today-sub">{i.sub}</span>}
                </button>
              </span>
            );
          })
        )}
      </div>
    </section>
  );
}
