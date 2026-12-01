import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarRange } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { intlLocale, useT } from '../i18n';
import { addDays, CAL_KINDS, groupByDay, parseYmd, startOfWeek, today } from '../lib/calendar';
import { CalendarItem } from './CalendarItem';
import { useDomain } from './domain';

/** Two weeks on the Jarvis page: a dot per item kind and day; a day opens its items inline. */
export function MiniCalendar() {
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

  return (
    <div className="glass card mini-cal">
      <div className="card-head">
        <span className="ico">
          <CalendarRange />
        </span>
        {t('calendar.twoWeeks')}
        <Link to={`/calendar?d=${sel}`} className="more">
          {t('calendar.open')} <ArrowRight size={12} />
        </Link>
      </div>
      <div className="mini-grid" role="grid">
        {days.map((d) => {
          const list = byDay.get(d) ?? [];
          const kinds = CAL_KINDS.filter((k) => list.some((i) => i.kind === k));
          const date = parseYmd(d);
          return (
            <button
              key={d}
              type="button"
              className={`mini-day ${d === now ? 'today' : ''} ${d === sel ? 'sel' : ''} ${d < now ? 'past' : ''}`}
              onClick={() => setSel(d)}
              aria-pressed={d === sel}
              aria-label={`${new Intl.DateTimeFormat(tag, { weekday: 'long', day: 'numeric', month: 'long' }).format(date)}: ${list.length}`}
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
        })}
      </div>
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
    </div>
  );
}
