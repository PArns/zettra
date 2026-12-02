import { ArrowRight, CalendarClock, Mic, NotebookPen } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import type { Attention } from '../api';
import { useDropActions } from '../components/drop';
import { useT } from '../i18n';
import { isoDay, nodeDragProps, useDropTarget } from '../lib/dnd';
import { ymd } from '../lib/calendar';
import { formatTime, formatWeekdayDate } from '../lib/format';
import { useDashActions } from './actions';
import { DashCard } from './layout';

type Ev = Attention['events'][number];
/** The local day an appointment falls on (all-day events carry a plain date). */
export const dayOf = (e: Ev) => (e.all_day ? e.start.slice(0, 10) : ymd(new Date(e.start)));

/** The next seven days of appointments; always there, so you know where to look. Today and tomorrow lead. */
export function EventsCard({ a }: { a: Attention }) {
  const t = useT();
  const today = isoDay(0);
  const tomorrow = isoDay(1);
  const groups: Array<{ key: string; label: string; items: Ev[] }> = [];
  for (const e of a.events.slice(0, 8)) {
    const day = dayOf(e);
    const label = day === today ? t('zia.feed.buckets.today') : day === tomorrow ? t('dash.events.tomorrow') : formatWeekdayDate(new Date(`${day}T12:00:00`));
    const g = groups.find((x) => x.key === day);
    if (g) g.items.push(e);
    else groups.push({ key: day, label, items: [e] });
  }
  const todays = groups.find((g) => g.key === today)?.items.length ?? 0;
  return (
    <DashCard
      id="events"
      icon={CalendarClock}
      count={a.events.length === 0 ? t('dash.events.none') : todays ? t('dash.events.today', { count: todays }) : t('dash.events.week', { count: a.events.length })}
      more={
        <Link to="/calendar" className="more">
          {t('calendar.open')} <ArrowRight size={12} />
        </Link>
      }
    >
      {groups.length === 0 ? (
        <div className="feed-empty">{t('dash.events.empty')}</div>
      ) : (
        groups.map((g) => (
          <div key={g.key} className={`ev-group ${g.key === today ? 'is-today' : g.key === tomorrow ? 'is-tomorrow' : ''}`}>
            <div className="feed-label">{g.label}</div>
            {g.items.map((e) => (
              <EventRow key={e.id} e={e} />
            ))}
          </div>
        ))
      )}
    </DashCard>
  );
}

/** An appointment: opens the side panel; takes files or nodes as notes for it; note and meeting inline. */
function EventRow({ e }: { e: Ev }) {
  const t = useT();
  const navigate = useNavigate();
  const actions = useDashActions();
  const drops = useDropActions();
  const node = { id: e.id, type: 'event', title: e.title };
  const drop = useDropTarget(drops.ontoNode(node));
  const meta = [e.location, e.attendees ? t('zia.events.attendees', { count: e.attendees }) : null, e.notes ? t('zia.events.notes', { count: e.notes }) : null].filter(Boolean).join(' · ');
  return (
    <div className={`dash-row ev-row drop-target ${drop.over ? 'drop-over' : ''}`} {...nodeDragProps(node)} {...drop.props}>
      <span className="ev-time">{e.all_day ? t('dash.events.allDay') : formatTime(new Date(e.start))}</span>
      <button type="button" className="dash-row-main" onClick={() => actions.peek(node)}>
        <span className="t">{e.title ?? t('common.untitled')}</span>
        {meta && <span className="m">{meta}</span>}
      </button>
      <span className="task-actions">
        <button type="button" className="icon-btn" title={t('dash.events.note')} aria-label={t('dash.events.note')} onClick={() => actions.eventNote(node)}>
          <NotebookPen />
        </button>
        <button type="button" className="icon-btn" title={t('dash.events.meeting')} aria-label={t('dash.events.meeting')} onClick={() => navigate(`/meeting/new?event=${e.id}`)}>
          <Mic />
        </button>
      </span>
    </div>
  );
}
