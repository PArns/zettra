import { AlertTriangle, CalendarClock, CheckCircle2, ClipboardCheck, Cpu, FileSignature, Hourglass, ListChecks, Loader, Mail, ShieldAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Attention, Dashboard } from '../api';
import { useT } from '../i18n';
import { ymd } from '../lib/calendar';
import { isoDay } from '../lib/dnd';
import { dueKind, urgency } from '../lib/due';
import { formatMoney, formatTime } from '../lib/format';
import { useDashActions, type ActionNode } from './actions';
import { dayOf } from './agenda';
import { useShowCard } from './layout';

/**
 * The "Lage" chips in the head: what needs you, each a button to its card (or page). Zero counts
 * are not shown; "Zia arbeitet" is always there and opens the system status.
 */
export function LageChips({ a, d }: { a: Attention | undefined; d: Dashboard | undefined }) {
  const t = useT();
  const show = useShowCard();
  if (!a || !d) return <span className="lage" aria-hidden="true" />;
  const overdue = a.tasks.filter((x) => x.bucket === 'overdue');
  const overdueSum = overdue.reduce((s, x) => s + (x.amount ?? 0), 0);
  const soon = a.tasks.filter((x) => x.due && x.bucket !== 'overdue' && daysTo(x.due) <= 14).length;
  const quarantined = d.status.quarantined ?? 0;
  return (
    <span className="lage">
      {overdue.length > 0 && (
        <button type="button" className="lage-chip danger" onClick={() => show('feed')} title={t('dash.lage.overdueTitle')}>
          <AlertTriangle /> {t('dash.lage.overdue', { count: overdue.length })}
          {overdueSum > 0 && <b>{formatMoney(overdueSum)}</b>}
        </button>
      )}
      {soon > 0 && (
        <button type="button" className="lage-chip warn" onClick={() => show('feed')} title={t('dash.lage.soonTitle')}>
          <Hourglass /> {t('dash.lage.soon', { count: soon })}
        </button>
      )}
      {a.mails.unread > 0 && (
        <button type="button" className="lage-chip" onClick={() => show('mails')} title={t('dash.lage.mailsTitle')}>
          <Mail /> {t('dash.lage.mails', { count: a.mails.unread })}
        </button>
      )}
      {d.reviewPending > 0 && (
        <Link to="/review" className="lage-chip" title={t('dash.lage.reviewTitle')}>
          <ClipboardCheck /> {t('dash.lage.review', { count: d.reviewPending })}
        </Link>
      )}
      {quarantined > 0 && (
        <Link to="/inbox" className="lage-chip danger" title={t('dash.lage.quarantineTitle')}>
          <ShieldAlert /> {t('dash.lage.quarantine', { count: quarantined })}
        </Link>
      )}
      <ZiaStatus d={d} />
    </span>
  );
}

const daysTo = (iso: string) => Math.round((new Date(`${iso}T00:00:00`).getTime() - new Date(new Date().toDateString()).getTime()) / 86_400_000);

/** "Zia arbeitet": processing, errors, quarantine and whether models are connected, in a popover. */
function ZiaStatus({ d }: { d: Dashboard }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  const ingesting = d.status.ingesting ?? 0;
  const failed = d.status.failed ?? 0;
  const quarantined = d.status.quarantined ?? 0;
  const offline = !d.models.llm.configured || !d.models.ocr.configured;
  const roles = (['llm', 'embed', 'ocr', 'asr'] as const).filter((r) => d.models[r].configured);
  const state = ingesting ? 'busy' : failed || quarantined ? 'error' : offline ? 'warn' : 'ok';
  const label = ingesting ? t('dash.zia.busy', { count: ingesting }) : failed ? t('dash.zia.failed', { count: failed }) : offline ? t('dash.zia.offline') : t('dash.zia.ready');
  return (
    <span className="zia-status" ref={ref}>
      <button type="button" className={`lage-chip zia-chip ${state}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)} title={t('dash.zia.title')}>
        {state === 'busy' ? <Loader className="spin" /> : <Cpu />} {label}
      </button>
      {open && (
        <div className="zia-pop" role="dialog" aria-label={t('dash.zia.title')}>
          <p className={`zia-pop-line ${offline ? 'warn' : ''}`}>
            <span className={`led ${roles.length ? 'on' : ''}`} aria-hidden="true" />
            {roles.length ? t('zia.system.connected', { list: roles.map((r) => t(`zia.system.roles.${r}`)).join(', ') }) : t('zia.system.rulesOnly')}
          </p>
          {offline && <p className="zia-pop-line faint">{t('dash.zia.offlineHint')}</p>}
          <ul className="zia-pop-list">
            <li>
              <span>{t('dash.zia.ingesting')}</span> <b className="tabular">{ingesting}</b>
            </li>
            <li className={failed ? 'bad' : ''}>
              <span>{t('dash.zia.errors')}</span> <b className="tabular">{failed}</b>
            </li>
            <li className={quarantined ? 'bad' : ''}>
              <span>{t('dash.zia.quarantined')}</span> <b className="tabular">{quarantined}</b>
            </li>
            <li>
              <span>{t('dash.zia.review')}</span> <b className="tabular">{d.reviewPending}</b>
            </li>
          </ul>
          <p className="zia-pop-line faint">
            {t('zia.system.counts', {
              docs: (d.counts.document ?? 0) + (d.counts.note ?? 0),
              mails: d.counts.email ?? 0,
              orgs: d.counts.org ?? 0,
              people: d.counts.person ?? 0,
              tags: d.counts.tag ?? 0,
            })}
          </p>
          <div className="zia-pop-links">
            <Link to="/admin" className="btn sm">
              {t('zia.system.setup')}
            </Link>
            <Link to="/insights" className="btn sm ghost">
              {t('zia.system.insightsLink')}
            </Link>
            {(failed > 0 || quarantined > 0) && (
              <Link to="/inbox" className="btn sm ghost">
                {t('nav.inbox')}
              </Link>
            )}
          </div>
        </div>
      )}
    </span>
  );
}

interface Item {
  key: string;
  day: 'today' | 'tomorrow';
  kind: 'event' | 'task' | 'mail' | 'cancel';
  /** Minutes since midnight: overdue first (-2), all-day (-1), untimed due items at the end. */
  sort: number;
  label: string;
  title: string;
  tone: '' | 'soon' | 'today';
  node: ActionNode;
}

const minutes = (d: Date) => d.getHours() * 60 + d.getMinutes();
const KIND_ICON = { event: CalendarClock, task: ListChecks, mail: Mail, cancel: FileSignature } as const;

/** Today and tomorrow in time order: appointments, due and overdue tasks, cancellation deadlines and today's important unread mail. */
export function buildTimeline(a: Attention, t: ReturnType<typeof useT>): Item[] {
  const today = isoDay(0);
  const tomorrow = isoDay(1);
  const items: Item[] = [];
  const money = (n: number | null) => (n ? ` · ${formatMoney(n)}` : '');
  for (const e of a.events) {
    const day = dayOf(e);
    if (day !== today && day !== tomorrow) continue;
    const s = new Date(e.start);
    items.push({ key: `e${e.id}`, day: day === today ? 'today' : 'tomorrow', kind: 'event', sort: e.all_day ? -1 : minutes(s), label: e.all_day ? t('dash.events.allDay') : formatTime(s), title: e.title ?? t('common.untitled'), tone: '', node: { id: e.id, type: 'event', title: e.title } });
  }
  for (const task of a.tasks) {
    const day = task.bucket === 'overdue' || task.due === today ? 'today' : task.due === tomorrow ? 'tomorrow' : null;
    if (!day || !task.due) continue;
    const d = daysTo(task.due);
    const kind = dueKind(task.kind);
    items.push({
      key: `t${task.id}`,
      day,
      kind: kind === 'cancel' ? 'cancel' : 'task',
      sort: d < 0 ? -2 : 24 * 60,
      label: (d < 0 ? t('zia.feed.due.overdue', { count: -d }) : d === 0 ? t('dash.today.dueToday') : t('dash.today.dueTomorrow')) + money(task.amount ?? null),
      title: task.title,
      tone: urgency(kind, d),
      node: { id: task.id, type: 'task', title: task.title },
    });
  }
  for (const c of a.contracts) {
    if (c.cancelBy !== today && c.cancelBy !== tomorrow) continue;
    items.push({ key: `c${c.nodeId}`, day: c.cancelBy === today ? 'today' : 'tomorrow', kind: 'cancel', sort: 24 * 60 - 1, label: t('dash.today.cancelBy'), title: c.issuer ?? c.title ?? t('common.untitled'), tone: 'today', node: { id: c.nodeId, type: 'document', title: c.title } });
  }
  for (const m of a.mails.items) {
    const d = new Date(m.date);
    if (!m.unread || ymd(d) !== today) continue;
    items.push({ key: `m${m.id}`, day: 'today', kind: 'mail', sort: minutes(d), label: formatTime(d), title: m.title ?? t('common.untitled'), tone: '', node: { id: m.id, type: 'email', title: m.title, unread: true } });
  }
  return items.sort((x, y) => (x.day === y.day ? x.sort - y.sort : x.day === 'today' ? -1 : 1));
}

/** On phones the band is the "Jetzt wichtig" list: at most this many, then "+N". */
const PHONE_MAX = 5;

/**
 * One band under the ask bar: today and tomorrow as pills in time order, with a line at "now".
 * Every pill opens the side panel. Quiet, one line, when there is nothing.
 */
export function Timeline({ a }: { a: Attention | undefined }) {
  const t = useT();
  const actions = useDashActions();
  const [all, setAll] = useState(false);
  if (!a)
    return (
      <section className="glass card daybar" aria-hidden="true">
        <span className="db-pill skeleton" />
        <span className="db-pill skeleton" />
      </section>
    );
  const items = buildTimeline(a, t);
  if (!items.length)
    return (
      <section className="glass card daybar is-empty" aria-label={t('dash.today.title')}>
        <CheckCircle2 className="ok" /> {t('dash.today.empty')}
      </section>
    );
  const list = items.map((i) => i.node);
  const now = minutes(new Date());
  const nowAt = items.findIndex((i) => i.day === 'tomorrow' || (i.sort > now && i.sort < 24 * 60));
  const firstTomorrow = items.findIndex((i) => i.day === 'tomorrow');
  return (
    <section className={`glass card daybar ${all ? 'all' : ''}`} aria-label={t('dash.today.title')}>
      <span className="db-day">{t('dash.today.title')}</span>
      {items.map((i, n) => {
        const Icon = KIND_ICON[i.kind];
        return (
          <span key={i.key} className={`db-slot ${n >= PHONE_MAX ? 'db-extra' : ''}`}>
            {n === firstTomorrow && <span className="db-day">{t('dash.events.tomorrow')}</span>}
            {n === nowAt && i.day === 'today' && <span className="db-now" title={`${t('dash.today.now')} ${formatTime(new Date())}`} />}
            <button type="button" className={`db-pill k-${i.kind} ${i.tone}`} onClick={() => actions.peek(i.node, list)} title={i.title}>
              <Icon />
              <span className="db-label">{i.label}</span>
              <span className="db-title">{i.title}</span>
            </button>
          </span>
        );
      })}
      {nowAt === -1 && <span className="db-now end" title={t('dash.today.now')} />}
      {items.length > PHONE_MAX && !all && (
        <button type="button" className="db-more" onClick={() => setAll(true)}>
          {t('dash.mails.more', { count: items.length - PHONE_MAX })}
        </button>
      )}
    </section>
  );
}
