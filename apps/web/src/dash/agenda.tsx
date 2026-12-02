import { Mic, NotebookPen } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { UpcomingEvent } from '../api';
import { useDropActions } from '../components/drop';
import { useT } from '../i18n';
import { ymd } from '../lib/calendar';
import { isoDay, nodeDragProps, useDropTarget } from '../lib/dnd';
import { formatShortDay, formatTime } from '../lib/format';
import { useDashActions, type ActionNode } from './actions';
import { roving } from './layout';

/** The local day an appointment falls on (all-day events carry a plain date). */
export const dayOf = (e: Pick<UpcomingEvent, 'all_day' | 'start'>) => (e.all_day ? e.start.slice(0, 10) : ymd(new Date(e.start)));

/** The next seven days of appointments under the two-week grid: Heute and Morgen lead. */
export function Agenda({ events }: { events: UpcomingEvent[] }) {
  const t = useT();
  const today = isoDay(0);
  const tomorrow = isoDay(1);
  const shown = events.slice(0, 8);
  const list: ActionNode[] = shown.map((e) => ({ id: e.id, type: 'event', title: e.title }));
  const groups: Array<{ key: string; label: string; items: UpcomingEvent[] }> = [];
  for (const e of shown) {
    const day = dayOf(e);
    const label = day === today ? t('zia.feed.buckets.today') : day === tomorrow ? t('dash.events.tomorrow') : formatShortDay(day);
    const g = groups.find((x) => x.key === day);
    if (g) g.items.push(e);
    else groups.push({ key: day, label, items: [e] });
  }
  // The card's count already says "keine in 7 Tagen".
  if (!groups.length) return null;
  return (
    <div className="agenda" onKeyDown={roving}>
      {groups.map((g, gi) => (
        <div key={g.key} className={`ev-group ${g.key === today ? 'is-today' : g.key === tomorrow ? 'is-tomorrow' : ''}`}>
          <div className="feed-label">{g.label}</div>
          {g.items.map((e, i) => (
            <EventRow key={e.id} e={e} list={list} first={gi === 0 && i === 0} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** An appointment: opens the side panel; takes files or nodes as notes for it; note and meeting on hover. */
function EventRow({ e, list, first }: { e: UpcomingEvent; list: ActionNode[]; first: boolean }) {
  const t = useT();
  const navigate = useNavigate();
  const actions = useDashActions();
  const drops = useDropActions();
  const node = list.find((n) => n.id === e.id)!;
  const drop = useDropTarget(drops.ontoNode(node));
  const meta = [e.location, e.attendees ? t('zia.events.attendees', { count: e.attendees }) : null, e.notes ? t('zia.events.notes', { count: e.notes }) : null].filter(Boolean).join(' · ');
  return (
    <div className={`dash-row ev-row drop-target ${drop.over ? 'drop-over' : ''}`} {...nodeDragProps(node)} {...drop.props}>
      <span className="ev-time">{e.all_day ? t('dash.events.allDay') : formatTime(new Date(e.start))}</span>
      <button type="button" className="dash-row-main" data-rove tabIndex={first ? 0 : -1} onClick={() => actions.peek(node, list)} title={e.title ?? undefined}>
        <span className="t">{e.title ?? t('common.untitled')}</span>
        {meta && <span className="m">{meta}</span>}
      </button>
      <span className="row-hover">
        <button type="button" className="icon-btn" tabIndex={-1} title={t('dash.events.note')} aria-label={t('dash.events.note')} onClick={() => actions.eventNote(node)}>
          <NotebookPen />
        </button>
        <button type="button" className="icon-btn" tabIndex={-1} title={t('dash.events.meeting')} aria-label={t('dash.events.meeting')} onClick={() => navigate(`/meeting/new?event=${e.id}`)}>
          <Mic />
        </button>
      </span>
    </div>
  );
}
