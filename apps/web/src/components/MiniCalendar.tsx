import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarRange } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type UpcomingEvent } from '../api';
import { Agenda, dayOf } from '../dash/agenda';
import { intlLocale, useT } from '../i18n';
import { addDays, CAL_KINDS, groupByDay, parseYmd, startOfWeek, today, type CalItem } from '../lib/calendar';
import { roveFocus } from '../lib/keys';
import { useDayDrop } from './drop';
import { CalendarItem } from './CalendarItem';
import { useDomain } from './domain';
import { DashCard } from '../dash/layout';

/** Appointments on the Zia page: two weeks with a dot per item kind and day, and the week's agenda under it; another day opens its items inline. */
export function MiniCalendar({ events, ahead }: { events: UpcomingEvent[]; /** Days ahead the events cover (the reminder horizon). */ ahead: number }) {
  const t = useT();
  const { domain } = useDomain();
  const now = today();
  const from = startOfWeek(now);
  const to = addDays(from, 13);
  const q = useQuery({ queryKey: ['calendar', from, to, domain], queryFn: () => api.calendar(from, to, domain), refetchInterval: 30_000 });
  const byDay = useMemo(() => groupByDay(q.data, new Set(CAL_KINDS)), [q.data]);
  const [sel, setSel] = useState<string>(now);
  const tag = intlLocale();
  const days = Array.from({ length: 14 }, (_, i) => addDays(from, i));
  const items = byDay.get(sel) ?? [];
  const todays = events.filter((e) => dayOf(e) === now).length;

  return (
    <DashCard
      id="calendar"
      icon={CalendarRange}
      className="mini-cal"
      count={todays ? t('dash.events.today', { count: todays }) : events.length ? t('dash.events.week', { count: events.length, days: ahead }) : t('dash.events.none', { days: ahead })}
      more={
        <Link to={`/calendar?d=${sel}`} className="more">
          {t('calendar.open')} <ArrowRight size={12} />
        </Link>
      }
    >
      {/* One tab stop (the selected day); ←/→ walk the days. Each day takes drops (move, follow-up). */}
      <div className="mini-grid" role="group" aria-label={t('calendar.open')} onKeyDown={(e) => roveFocus(e, [...e.currentTarget.querySelectorAll<HTMLElement>('.mini-day')], { orientation: 'horizontal' })}>
        {days.map((d) => (
          <MiniDay key={d} d={d} list={byDay.get(d) ?? []} now={now} sel={sel} onPick={setSel} />
        ))}
      </div>
      {/* Today selected: the week's appointments as an agenda; another day: everything on it. */}
      {sel === now ? (
        <Agenda events={events} />
      ) : (
        <div className="mini-list">
          <div className="mini-date">{new Intl.DateTimeFormat(tag, { weekday: 'long', day: 'numeric', month: 'long' }).format(parseYmd(sel))}</div>
          {items.slice(0, 5).map((i) => (
            <CalendarItem key={`${i.kind}-${i.id}`} item={i} />
          ))}
          {items.length > 5 && (
            <Link to={`/calendar?d=${sel}`} className="cal-more">
              {t('calendar.more', { count: items.length - 5 })}
            </Link>
          )}
          {items.length === 0 && <div className="feed-empty">{t('calendar.emptyDay')}</div>}
        </div>
      )}
    </DashCard>
  );
}

function MiniDay({ d, list, now, sel, onPick }: { d: string; list: CalItem[]; now: string; sel: string; onPick: (d: string) => void }) {
  const tag = intlLocale();
  const drop = useDayDrop(d);
  const kinds = CAL_KINDS.filter((k) => list.some((i) => i.kind === k));
  const date = parseYmd(d);
  return (
    <button
      type="button"
      className={`mini-day drop-target ${d === now ? 'today' : ''} ${d === sel ? 'sel' : ''} ${d < now ? 'past' : ''} ${drop.over ? 'drop-over' : ''}`}
      onClick={() => onPick(d)}
      aria-pressed={d === sel}
      tabIndex={d === sel ? 0 : -1}
      aria-label={`${new Intl.DateTimeFormat(tag, { weekday: 'long', day: 'numeric', month: 'long' }).format(date)}: ${list.length}`}
      {...drop.props}
    >
      <span className="wd">{new Intl.DateTimeFormat(tag, { weekday: 'narrow' }).format(date)}</span>
      <span className="num">{date.getDate()}</span>
      <span className="dots">
        {kinds.map((k) => (
          <i key={k} className={`k-${k}`} />
        ))}
      </span>
    </button>
  );
}
