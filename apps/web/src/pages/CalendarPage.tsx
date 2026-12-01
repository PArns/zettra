import { useQuery } from '@tanstack/react-query';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, FileText } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { CalendarItem } from '../components/CalendarItem';
import { useDomain } from '../components/domain';
import { useDropActions } from '../components/drop';
import { Track } from '../components/ui';
import { intlLocale, useT, type MessageKey } from '../i18n';
import { addDays, addMonths, CAL_KINDS, groupByDay, parseYmd, startOfMonth, startOfWeek, today, type CalItem, type CalKind } from '../lib/calendar';
import { useDropTarget } from '../lib/dnd';
import { formatLongDate } from '../lib/format';

type View = 'month' | 'week' | 'agenda';
const KIND_LABEL: Record<CalKind, MessageKey> = {
  event: 'calendar.kinds.event',
  task: 'calendar.kinds.task',
  deadline: 'calendar.kinds.deadline',
  document: 'calendar.kinds.document',
};
const SHOW_KEY = 'zettra.calendar.show';
const VIEW_KEY = 'zettra.calendar.view';

function readShow(): Set<CalKind> {
  try {
    const raw = JSON.parse(localStorage.getItem(SHOW_KEY) ?? 'null') as CalKind[] | null;
    if (Array.isArray(raw)) return new Set(raw.filter((k) => CAL_KINDS.includes(k)));
  } catch {
    /* storage blocked */
  }
  return new Set(CAL_KINDS);
}
function readView(): View {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (v === 'week' || v === 'agenda' || v === 'month') return v;
  } catch {
    /* storage blocked */
  }
  return 'month';
}

/** Month, week and agenda over events, tasks, deadlines and incoming documents. */
export function CalendarPage() {
  const t = useT();
  const { domain } = useDomain();
  const [params, setParams] = useSearchParams();
  const [view, setViewState] = useState<View>(readView);
  const [anchor, setAnchor] = useState(() => params.get('d') ?? today());
  const [show, setShowState] = useState<Set<CalKind>>(readShow);
  const [selected, setSelected] = useState<string | null>(params.get('d'));

  const setView = (v: View) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* storage blocked */
    }
  };
  const toggle = (k: CalKind) =>
    setShowState((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      try {
        localStorage.setItem(SHOW_KEY, JSON.stringify([...next]));
      } catch {
        /* storage blocked */
      }
      return next;
    });

  const [from, to] = useMemo(() => {
    if (view === 'month') {
      const first = startOfWeek(startOfMonth(anchor));
      return [first, addDays(first, 41)];
    }
    if (view === 'week') {
      const first = startOfWeek(anchor);
      return [first, addDays(first, 6)];
    }
    return [anchor, addDays(anchor, 30)];
  }, [view, anchor]);

  const q = useQuery({ queryKey: ['calendar', from, to, domain], queryFn: () => api.calendar(from, to, domain), placeholderData: (p) => p });
  const byDay = useMemo(() => groupByDay(q.data, show), [q.data, show]);

  const step = (dir: 1 | -1) => setAnchor((a) => (view === 'month' ? addMonths(a, dir) : addDays(a, dir * (view === 'week' ? 7 : 30))));
  const goToday = () => {
    setAnchor(today());
    setSelected(today());
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
      else if (e.key === 't') goToday();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  useEffect(() => {
    if (params.get('d')) setParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tag = intlLocale();
  const period =
    view === 'month'
      ? new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric' }).format(parseYmd(anchor))
      : view === 'week'
        ? `${new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short' }).format(parseYmd(from))} – ${new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', year: 'numeric' }).format(parseYmd(to))}`
        : `${new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short' }).format(parseYmd(from))} – ${new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', year: 'numeric' }).format(parseYmd(to))}`;
  const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(tag, { weekday: 'short' }).format(parseYmd(addDays(startOfWeek(today()), i))));

  // A month shows only the weeks it touches (4–6), not always six.
  const monthEnd = addDays(startOfMonth(addMonths(anchor, 1)), -1);
  const monthSpan = Math.round((parseYmd(monthEnd).getTime() - parseYmd(from).getTime()) / 86_400_000) + 1;
  const days = Array.from({ length: view === 'month' ? Math.ceil(monthSpan / 7) * 7 : view === 'week' ? 7 : 31 }, (_, i) => addDays(from, i));
  const now = today();

  return (
    <div className="page wide cal-page">
      <header className="page-head">
        <div className="page-head-row">
          <span className="page-icon">
            <CalendarDays />
          </span>
          <h1 className="page-title">{t('calendar.title')}</h1>
        </div>
      </header>

      <div className="cal-toolbar">
        <div className="cal-nav">
          <button type="button" className="icon-btn" onClick={() => step(-1)} aria-label={t('calendar.prev')} title={`${t('calendar.prev')} (←)`}>
            <ChevronLeft />
          </button>
          <button type="button" className="btn" onClick={goToday} title={`${t('calendar.today')} (t)`}>
            {t('calendar.today')}
          </button>
          <button type="button" className="icon-btn" onClick={() => step(1)} aria-label={t('calendar.next')} title={`${t('calendar.next')} (→)`}>
            <ChevronRight />
          </button>
          <h2 className="cal-period">{period}</h2>
        </div>
        <Track className="segmented" role="group" aria-label={t('calendar.view')}>
          {(['month', 'week', 'agenda'] as const).map((v) => (
            <button key={v} type="button" className={view === v ? 'on' : ''} aria-pressed={view === v} onClick={() => setView(v)}>
              {t(`calendar.views.${v}`)}
            </button>
          ))}
        </Track>
      </div>
      <div className="cal-legend" role="group" aria-label={t('calendar.filter')}>
        {CAL_KINDS.map((k) => (
          <button key={k} type="button" className={`legend-chip k-${k} ${show.has(k) ? 'on' : ''}`} aria-pressed={show.has(k)} onClick={() => toggle(k)}>
            <i /> {t(KIND_LABEL[k])}
          </button>
        ))}
      </div>

      {/* Each view fades in inside a box of stable height, so switching never collapses the page. */}
      <div className="cal-body" key={view}>
      {view === 'agenda' ? (
        <div className="agenda panel">
          {days.filter((d) => byDay.get(d)?.length).map((d) => (
            <DayRow key={d} day={d} items={byDay.get(d)!} isToday={d === now} />
          ))}
          {days.every((d) => !byDay.get(d)?.length) && <div className="empty">{t('calendar.nothing')}</div>}
        </div>
      ) : (
        <>
          <div className={`cal-grid ${view}`}>
            {weekdays.map((w) => (
              <div key={w} className="cal-wd">
                {w}
              </div>
            ))}
            {days.map((d) => (
              <DayCell
                key={d}
                day={d}
                items={byDay.get(d) ?? []}
                isToday={d === now}
                outside={view === 'month' && d.slice(0, 7) !== anchor.slice(0, 7)}
                selected={selected === d}
                full={view === 'week'}
                onSelect={() => setSelected(selected === d ? null : d)}
              />
            ))}
          </div>
          {selected && (
            <div className="agenda panel day-detail">
              <DayRow day={selected} items={byDay.get(selected) ?? []} isToday={selected === now} showEmpty />
            </div>
          )}
        </>
      )}
      </div>
    </div>
  );
}

/** Drop target for a whole day: tasks move there, files are uploaded. */
function useDayDrop(day: string) {
  const t = useT();
  const actions = useDropActions();
  const label = new Intl.DateTimeFormat(intlLocale(), { weekday: 'short', day: 'numeric', month: 'short' }).format(parseYmd(day));
  return useDropTarget({
    files: { label: t('dnd.uploadInbox'), run: (files) => actions.upload(files, {}, t('dnd.uploadInbox')) },
    node: (n) => (n.bucket || n.type === 'task' ? { label: t('dnd.moveTo', { date: label }), run: () => actions.reschedule(n, day, label) } : null),
  });
}

function DayCell({
  day,
  items,
  isToday,
  outside,
  selected,
  full,
  onSelect,
}: {
  day: string;
  items: CalItem[];
  isToday: boolean;
  outside: boolean;
  selected: boolean;
  full: boolean;
  onSelect: () => void;
}) {
  const t = useT();
  const drop = useDayDrop(day);
  const docs = items.filter((i) => i.kind === 'document');
  const rest = items.filter((i) => i.kind !== 'document');
  const limit = full ? 50 : 3;
  const [docsOpen, setDocsOpen] = useState(false);
  return (
    <div
      className={`cal-day drop-target ${isToday ? 'today' : ''} ${outside ? 'outside' : ''} ${selected ? 'selected' : ''} ${drop.over ? 'drop-over' : ''}`}
      onClick={onSelect}
      role="gridcell"
      aria-selected={selected}
      tabIndex={-1}
      {...drop.props}
    >
      <div className="cal-day-head">
        <span className="cal-num">{parseYmd(day).getDate()}</span>
        {full && <span className="cal-dayname">{new Intl.DateTimeFormat(intlLocale(), { weekday: 'long' }).format(parseYmd(day))}</span>}
      </div>
      <div className="cal-items">
        {rest.slice(0, limit).map((i) => (
          <CalendarItem key={`${i.kind}-${i.id}`} item={i} compact={!full} />
        ))}
        {rest.length > limit && <span className="cal-more">{t('calendar.more', { count: rest.length - limit })}</span>}
        {docs.length > 0 &&
          (docsOpen && full ? (
            docs.map((i) => <CalendarItem key={`d-${i.id}`} item={i} compact />)
          ) : (
            <button
              type="button"
              className="cal-docs"
              onClick={(e) => {
                e.stopPropagation();
                if (full) setDocsOpen(true);
                else onSelect();
              }}
              title={t('calendar.docsCount', { count: docs.length })}
            >
              <FileText /> {docs.length}
              <span className="cal-dots" aria-hidden="true">
                {docs.slice(0, 5).map((d) => (
                  <i key={d.id} />
                ))}
              </span>
            </button>
          ))}
      </div>
      <span className="cal-dotsrow" aria-hidden="true">
        {items.slice(0, 6).map((i) => (
          <i key={`${i.kind}-${i.id}`} className={`k-${i.kind}`} />
        ))}
      </span>
    </div>
  );
}

function DayRow({ day, items, isToday, showEmpty = false }: { day: string; items: CalItem[]; isToday: boolean; showEmpty?: boolean }) {
  const t = useT();
  const drop = useDayDrop(day);
  const docs = items.filter((i) => i.kind === 'document');
  const rest = items.filter((i) => i.kind !== 'document');
  const [docsOpen, setDocsOpen] = useState(docs.length <= 3);
  return (
    <section className={`agenda-day drop-target ${isToday ? 'today' : ''} ${drop.over ? 'drop-over' : ''}`} {...drop.props}>
      <h3 className="agenda-date">
        {formatLongDate(parseYmd(day))}
        {isToday && <span className="chip-tone primary">{t('calendar.today')}</span>}
      </h3>
      <div className="agenda-items">
        {rest.map((i) => (
          <CalendarItem key={`${i.kind}-${i.id}`} item={i} />
        ))}
        {docs.length > 0 &&
          (docsOpen ? (
            docs.map((i) => <CalendarItem key={`d-${i.id}`} item={i} />)
          ) : (
            <button type="button" className="cal-docs wide" onClick={() => setDocsOpen(true)}>
              <FileText /> {t('calendar.docsCount', { count: docs.length })} <ChevronDown />
            </button>
          ))}
        {showEmpty && items.length === 0 && <div className="empty">{t('calendar.emptyDay')}</div>}
      </div>
    </section>
  );
}
