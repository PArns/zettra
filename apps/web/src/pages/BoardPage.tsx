import { rankBetween } from '@zettra/core/rank';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowRight, ArrowUp, CalendarClock, Plus, SlidersHorizontal, SquareKanban, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type AuthStatus, type Board, type BoardCard, type BoardStatus } from '../api';
import { DueChip } from '../dash/due';
import { useDomain } from '../components/domain';
import { MoreMenu, PageHeader, useToast } from '../components/ui';
import { friendlyError, useFeature } from '../components/useMe';
import { useT } from '../i18n';
import { ordered, rankAt } from '../lib/board';
import { canDrag } from '../lib/dnd';
import { markOwnWrite, setBoardDragging } from '../lib/live';
import { openAccount } from '../components/AuthGate';
import { dueKind } from '../lib/due';
import { formatDate } from '../lib/format';

const COLUMNS: BoardStatus[] = ['backlog', 'todo', 'doing', 'done'];
type Open = Exclude<BoardStatus, 'done'>;
type Move = { id: string; status: BoardStatus; rank?: string | undefined };
/** Board writes share this key: the app-wide refresh skips them and the board refreshes once a burst is over. */
const BOARD_MUTATION = ['board'];

/** Kanban over every task: Backlog · Zu erledigen · In Arbeit · Erledigt. */
export function BoardPage() {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { domain, setDomain } = useDomain();
  const hasCases = useFeature('cases');
  const [allDone, setAllDone] = useState(false);
  const key = ['board', allDone, domain];
  const q = useQuery({ queryKey: key, queryFn: () => api.board(allDone, domain), placeholderData: keepPreviousData });

  const [query, setQuery] = useState('');
  const [caseId, setCaseId] = useState('');
  const [person, setPerson] = useState('');
  const [onlyMine, setOnlyMine] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [announce, setAnnounce] = useState('');
  const [adding, setAdding] = useState<Open | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<Open, string>>>({});
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<{ status: BoardStatus; index: number } | null>(null);
  const [active, setActive] = useState<Partial<Record<BoardStatus, string>>>({});
  // Cards made here stay visible even when a filter would hide them.
  const [created, setCreated] = useState<Set<string>>(() => new Set());
  const focusAfter = useRef<Move | null>(null);
  const dragOk = useMemo(canDrag, []);
  // Leaving the page mid-drag must not hold live updates back forever.
  useEffect(() => () => setBoardDragging(false, qc), [qc]);

  const cards = useMemo(() => q.data?.cards ?? [], [q.data]);
  const cases = useMemo(() => [...new Map(cards.flatMap((c) => (c.case ? [[c.case.id, c.case.title ?? t('common.untitled')] as const] : []))).entries()], [cards, t]);
  const people = useMemo(() => [...new Set(cards.flatMap((c) => (c.assignee ? [c.assignee.title] : [])))].sort(), [cards]);
  const needle = query.trim().toLowerCase();
  const filtering = !!(needle || caseId || person || onlyMine);
  const visible = cards.filter(
    (c) =>
      created.has(c.id) ||
      ((!needle || c.title.toLowerCase().includes(needle) || (c.case?.title ?? '').toLowerCase().includes(needle) || (c.assignee?.title ?? '').toLowerCase().includes(needle)) &&
        (!caseId || c.case?.id === caseId) &&
        (!person || c.assignee?.title === person) &&
        (!onlyMine || c.mine)),
  );
  const columns = Object.fromEntries(COLUMNS.map((s) => [s, ordered(visible, s)])) as Record<BoardStatus, BoardCard[]>;
  const colName = (s: BoardStatus) => t(`board.columns.${s}`);
  const resetFilters = () => {
    setQuery('');
    setCaseId('');
    setPerson('');
    setOnlyMine(false);
  };

  // A card moved by keyboard or menu keeps the focus once it is drawn at its new place.
  useEffect(() => {
    const f = focusAfter.current;
    const c = f && cards.find((x) => x.id === f.id);
    if (!f || !c || c.status !== f.status || (f.rank && c.rank !== f.rank)) return;
    document.querySelector<HTMLElement>(`[data-card="${f.id}"]`)?.focus();
    focusAfter.current = null;
  });

  const patch = (fn: (d: Board) => Board) => qc.setQueryData<Board>(key, (d) => (d ? fn(d) : d));
  const fail = (e: unknown) => toast(friendlyError(e) ?? t('common.error', { message: (e as Error).message }));
  // Refresh everything once the last board write of a burst has settled (this one still counts).
  const settle = () => {
    if (qc.isMutating({ mutationKey: BOARD_MUTATION }) <= 1) void qc.invalidateQueries();
  };

  const move = useMutation({
    mutationKey: BOARD_MUTATION,
    mutationFn: (v: Move) => {
      markOwnWrite(v.id);
      return api.updateTask(v.id, { status: v.status, ...(v.rank ? { rank: v.rank } : {}) });
    },
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Board>(key);
      patch((d) => ({
        ...d,
        cards: d.cards.map((c) => (c.id === v.id ? { ...c, status: v.status, rank: v.rank ?? c.rank, doneAt: v.status === 'done' ? (c.doneAt ?? new Date().toISOString()) : null } : c)),
      }));
      return { prev };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev);
      fail(e);
    },
    onSettled: settle,
  });

  const create = useMutation({
    mutationKey: BOARD_MUTATION,
    mutationFn: (v: { tmp: string; title: string; status: Open; rank: string }) => api.createTask({ title: v.title, status: v.status, rank: v.rank, domain }),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const card: BoardCard = { id: v.tmp, title: v.title, kind: 'todo', status: v.status, rank: v.rank, due: null, doneAt: null, assignee: null, case: null, machine: null, mine: true };
      patch((d) => ({ ...d, cards: [...d.cards, card] }));
      setCreated((s) => new Set(s).add(v.tmp));
      setAnnounce(t('board.created', { title: v.title, column: colName(v.status) }));
    },
    onSuccess: (r) => {
      markOwnWrite(r.id);
      setCreated((s) => new Set(s).add(r.id));
    },
    onError: (e, v) => {
      patch((d) => ({ ...d, cards: d.cards.filter((c) => c.id !== v.tmp) }));
      fail(e);
    },
    onSettled: settle,
  });

  const edit = useMutation({
    mutationKey: BOARD_MUTATION,
    mutationFn: (v: { card: BoardCard; due?: string; dismissed?: boolean }) => {
      markOwnWrite(v.card.id);
      return api.updateTask(v.card.id, v.due ? { due: v.due } : { dismissed: !!v.dismissed });
    },
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      patch((d) => ({
        ...d,
        cards:
          v.dismissed === true
            ? d.cards.filter((c) => c.id !== v.card.id)
            : v.dismissed === false
              ? [...d.cards.filter((c) => c.id !== v.card.id), v.card] // undone: back where it was
              : d.cards.map((c) => (c.id === v.card.id ? { ...c, due: v.due ?? c.due } : c)),
      }));
    },
    onSuccess: (_r, v) => {
      if (v.due) toast(t('board.dueSet', { title: v.card.title, date: formatDate(v.due) }));
      else if (v.dismissed) toast(t('board.dismissed', { title: v.card.title }), { label: t('dnd.undo'), run: () => edit.mutate({ card: v.card, dismissed: false }) });
    },
    onError: fail,
    onSettled: settle,
  });

  /**
   * Puts `card` at `index` among the other visible cards of `status`. The key comes from the whole
   * column (cards a filter hides included), so it never collides. `undo` offers the way back.
   */
  const moveTo = (card: BoardCard, status: BoardStatus, index: number, opts: { focus?: boolean; undo?: boolean } = {}) => {
    if (card.id.startsWith('tmp-')) return;
    const vis = columns[status].filter((c) => c.id !== card.id);
    const at = Math.max(0, Math.min(index, vis.length));
    if (status === card.status && (status === 'done' || columns[status][at]?.id === card.id)) return;
    const rank = status === 'done' ? undefined : rankAt(ordered(cards, status).filter((c) => c.id !== card.id), vis, at);
    if (opts.focus) focusAfter.current = { id: card.id, status, rank };
    move.mutate({ id: card.id, status, rank });
    const said = status === 'done' ? t('board.movedDone', { title: card.title }) : t('board.moved', { title: card.title, column: colName(status), pos: at + 1, count: vis.length + 1 });
    setAnnounce(said);
    if (opts.undo) {
      const back: Move = { id: card.id, status: card.status, rank: card.status === 'done' ? undefined : card.rank };
      toast(said, { label: t('dnd.undo'), run: () => move.mutate(back) });
    }
  };
  /** Into another column: at its end (menu and Alt+←/→ alike). */
  const moveToColumn = (card: BoardCard, status: BoardStatus, opts: { focus?: boolean; undo?: boolean }) => moveTo(card, status, columns[status].length, opts);

  const addCard = (status: Open, title: string) => {
    // At the end of the whole column (also behind cards a filter hides).
    const last = ordered(cards, status).at(-1);
    create.mutate({ tmp: `tmp-${Date.now()}`, title, status, rank: rankBetween(last?.rank ?? null, null) });
  };
  const closeAdding = (status: Open, draft: string) => {
    setDrafts((d) => ({ ...d, [status]: draft }));
    setAdding(null);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`.kb-col.s-${status} .kb-add`)?.focus());
  };

  const onCardKey = (e: KeyboardEvent<HTMLElement>, card: BoardCard) => {
    if (e.target !== e.currentTarget) return;
    const ci = COLUMNS.indexOf(card.status);
    const col = columns[card.status];
    const i = col.findIndex((c) => c.id === card.id);
    const focus = (id: string | undefined) => id && document.querySelector<HTMLElement>(`[data-card="${id}"]`)?.focus();
    const shifted = e.altKey || e.shiftKey;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key === 'Enter') {
      handled();
      navigate(`/n/${card.id}`);
    } else if (e.key === 'm' || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      handled();
      e.currentTarget.querySelector<HTMLElement>('[aria-haspopup]')?.click();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      handled();
      const d = e.key === 'ArrowUp' ? -1 : 1;
      if (!shifted) focus(col[i + d]?.id);
      else if (card.status !== 'done' && col[i + d]) moveTo(card, card.status, i + d, { focus: true });
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      handled();
      const next = COLUMNS[ci + (e.key === 'ArrowLeft' ? -1 : 1)];
      if (!next) return;
      if (!shifted) focus(columns[next][Math.min(i, columns[next].length - 1)]?.id);
      else moveToColumn(card, next, { focus: true });
    }
  };

  /** Where among the column's cards (without the dragged one) the pointer is. */
  const indexAt = (e: DragEvent<HTMLElement>) => {
    const els = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-card]')].filter((el) => el.dataset.card !== dragId);
    const i = els.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    return i < 0 ? els.length : i;
  };
  const dragged = dragId ? cards.find((c) => c.id === dragId) : undefined;

  const menuFor = (c: BoardCard, i: number, col: BoardCard[]) => [
    ...(c.status !== 'done' && i > 0 ? [{ icon: ArrowUp, label: t('board.moveUp'), onSelect: () => moveTo(c, c.status, i - 1, { focus: true, undo: true }) }] : []),
    ...(c.status !== 'done' && i < col.length - 1 ? [{ icon: ArrowDown, label: t('board.moveDown'), onSelect: () => moveTo(c, c.status, i + 1, { focus: true, undo: true }) }] : []),
    ...COLUMNS.filter((s) => s !== c.status).map((s) => ({ icon: ArrowRight, label: t('board.moveTo', { column: colName(s) }), onSelect: () => moveToColumn(c, s, { focus: true, undo: true }) })),
    ...(c.status !== 'done'
      ? [
          { icon: CalendarClock, label: t('board.due'), onSelect: () => pickDate(c) },
          { icon: X, label: t('board.dismiss'), onSelect: () => edit.mutate({ card: c, dismissed: true }) },
        ]
      : []),
  ];
  // One date field for the page; the menu click is the user gesture showPicker needs.
  const dateRef = useRef<HTMLInputElement>(null);
  const dateFor = useRef<BoardCard | null>(null);
  const pickDate = (c: BoardCard) => {
    const el = dateRef.current;
    if (!el) return;
    dateFor.current = c;
    el.value = c.due ?? '';
    try {
      el.showPicker();
    } catch {
      el.focus();
    }
  };

  return (
    <div className="page wide kb-page">
      <PageHeader icon={SquareKanban} kicker={t('nav.workspace')} title={t('board.title')} lead={t('board.lead')} />

      <div className="kb-toolbar" role="group" aria-label={t('board.filters')}>
        <input className="field kb-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('board.search')} aria-label={t('board.search')} />
        <button type="button" className={`btn kb-filter-btn ${filtering ? 'on' : ''}`} aria-expanded={filtersOpen} aria-controls="kb-filters" onClick={() => setFiltersOpen((o) => !o)}>
          <SlidersHorizontal /> {t('board.filtersButton')}
        </button>
        <div id="kb-filters" className={`kb-filters ${filtersOpen ? 'open' : ''}`}>
          {hasCases && cases.length > 0 && (
            <select className="field" value={caseId} onChange={(e) => setCaseId(e.target.value)} aria-label={t('board.allCases')}>
              <option value="">{t('board.allCases')}</option>
              {cases.map(([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
          )}
          {people.length > 0 && (
            <select className="field" value={person} onChange={(e) => setPerson(e.target.value)} aria-label={t('board.allPeople')}>
              <option value="">{t('board.allPeople')}</option>
              {people.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className={`legend-chip kb-mine ${onlyMine ? 'on' : ''}`}
            aria-pressed={onlyMine}
            title={t('board.mineHint')}
            onClick={() => setOnlyMine((m) => !m)}
          >
            <i /> {t('board.mine')}
          </button>
          {filtering && (
            <button type="button" className="cal-more more-btn" onClick={resetFilters}>
              {t('board.resetFilters')}
            </button>
          )}
        </div>
      </div>
      <input
        ref={dateRef}
        type="date"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const c = dateFor.current;
          if (c && e.target.value) edit.mutate({ card: c, due: e.target.value });
          dateFor.current = null;
        }}
      />
      <p id="kb-help" className="sr-only">
        {t('board.help')}
      </p>
      <div className="sr-only" role="status" aria-live="polite">
        {announce}
      </div>
      {onlyMine && q.data && !q.data.linked && (
        <p className="kb-note">
          {t('board.mineHintUnlinked')}{' '}
          {qc.getQueryData<AuthStatus>(['auth'])?.authEnabled && (
            <button type="button" className="cal-more more-btn" onClick={() => openAccount()}>
              {t('board.mineLink')}
            </button>
          )}
        </p>
      )}
      {domain !== 'all' && (q.data?.outsideDomain ?? 0) > 0 && (
        <p className="kb-note">
          {t('board.outsideDomain', { count: q.data!.outsideDomain })}{' '}
          <button type="button" className="cal-more more-btn" onClick={() => setDomain('all')}>
            {t('board.showAllDomains')}
          </button>
        </p>
      )}
      {q.isError && !q.data ? (
        <div className="error-box" role="alert">
          {t('board.loadError')}{' '}
          <button type="button" className="cal-more more-btn" onClick={() => void q.refetch()}>
            {t('board.retry')}
          </button>
        </div>
      ) : (
        <>
          {q.data && cards.length === 0 && <p className="kb-note">{t('board.emptyBoard')}</p>}
          <div className={`kb-board ${dragId ? 'dragging' : ''}`} aria-busy={q.isPending}>
            {COLUMNS.map((status) => {
              const col = columns[status];
              const target = over?.status === status;
              // The insertion line sits before the card at `over.index` among the others (or after the last).
              const others = col.filter((c) => c.id !== dragId);
              const lineAt = target && status !== 'done' ? over.index : -1;
              // Roving focus: one tab stop per column.
              const activeId = col.some((c) => c.id === active[status]) ? active[status] : col[0]?.id;
              const truncated = q.data?.truncated?.[status] ?? 0;
              return (
                <section
                  key={status}
                  className={`kb-col panel s-${status} ${target ? 'drop-over' : ''}`}
                  aria-label={t('board.columnLabel', { column: colName(status), count: col.length })}
                  onDragOver={(e) => {
                    if (!dragged) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    const index = status === 'done' ? 0 : indexAt(e);
                    if (over?.status !== status || over.index !== index) setOver({ status, index });
                  }}
                  onDragLeave={(e) => {
                    // relatedTarget is often null in a drag, and the next column's dragenter can come
                    // first: the pointer position says whether it left, and only this column is cleared.
                    const r = e.currentTarget.getBoundingClientRect();
                    if (e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom) setOver((o) => (o?.status === status ? null : o));
                  }}
                  onDrop={(e) => {
                    if (!dragged) return;
                    e.preventDefault();
                    moveTo(dragged, status, status === 'done' ? 0 : indexAt(e));
                    setOver(null);
                    setDragId(null);
                    setBoardDragging(false, qc);
                  }}
                >
                  <h2 className="kb-col-head">
                    <i aria-hidden="true" /> {colName(status)} <b>{q.isPending ? '' : col.length}</b>
                  </h2>
                  <div className="kb-list" role="list">
                    {q.isPending &&
                      Array.from({ length: status === 'todo' ? 3 : 1 }, (_, i) => <span key={i} className="skeleton kb-skeleton" aria-hidden="true" />)}
                    {col.map((c, i) => (
                      <div key={c.id} role="listitem" className="kb-slot">
                        {lineAt >= 0 && c.id !== dragId && others.indexOf(c) === lineAt && <span className="kb-insert" aria-hidden="true" />}
                        {lineAt >= others.length && c.id === others.at(-1)?.id && <span className="kb-insert after" aria-hidden="true" />}
                        <Card
                          card={c}
                          dragging={c.id === dragId}
                          draggable={dragOk}
                          tabStop={c.id === activeId}
                          moveItems={menuFor(c, i, col)}
                          onFocus={() => setActive((a) => (a[status] === c.id ? a : { ...a, [status]: c.id }))}
                          onOpen={() => navigate(`/n/${c.id}`)}
                          onKeyDown={(e) => onCardKey(e, c)}
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/plain', c.title);
                            e.dataTransfer.effectAllowed = 'move';
                            setDragId(c.id);
                            setBoardDragging(true, qc);
                          }}
                          onDragEnd={() => {
                            setDragId(null);
                            setOver(null);
                            setBoardDragging(false, qc);
                          }}
                        />
                      </div>
                    ))}
                    {/* Stays while dragging over it: nothing under the pointer may vanish (or the drop is lost). */}
                    {!q.isPending && col.length === 0 &&
                      (filtering && cards.some((c) => c.status === status) ? (
                        <div className="kb-empty">
                          {t('board.noMatch')}{' '}
                          <button type="button" className="cal-more more-btn" onClick={resetFilters}>
                            {t('board.resetFilters')}
                          </button>
                        </div>
                      ) : (
                        <div className="kb-empty">{t('board.empty')}</div>
                      ))}
                  </div>
                  {truncated > 0 && <div className="kb-trunc">{t('board.truncated', { count: truncated })}</div>}
                  {status === 'done' ? (
                    (q.data?.hiddenDone ?? 0) > 0 || allDone ? (
                      <button type="button" className="cal-more more-btn kb-more" onClick={() => setAllDone((a) => !a)}>
                        {allDone ? t('board.showRecentDone') : t('board.showAllDone', { count: q.data?.hiddenDone ?? 0 })}
                      </button>
                    ) : null
                  ) : adding === status ? (
                    <NewCard draft={drafts[status] ?? ''} onAdd={(title) => addCard(status, title)} onClose={(draft) => closeAdding(status, draft)} />
                  ) : (
                    <button type="button" className="kb-add" onClick={() => setAdding(status)} aria-label={t('board.addTo', { column: colName(status) })}>
                      <Plus /> {drafts[status] ? <span className="kb-draft">{drafts[status]}</span> : t('board.add')}
                    </button>
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function Card({
  card: c,
  dragging,
  draggable,
  tabStop,
  moveItems,
  onFocus,
  onOpen,
  onKeyDown,
  onDragStart,
  onDragEnd,
}: {
  card: BoardCard;
  dragging: boolean;
  draggable: boolean;
  tabStop: boolean;
  moveItems: Array<{ icon: typeof ArrowRight; label: string; onSelect: () => void }>;
  onFocus: () => void;
  onOpen: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  onDragStart: (e: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
}) {
  const t = useT();
  const pending = c.id.startsWith('tmp-');
  return (
    <article
      data-card={c.id}
      data-rove
      className={`kb-card ${dragging ? 'is-dragging' : ''} ${c.status === 'done' ? 'is-done' : ''} ${pending ? 'is-pending' : ''}`}
      tabIndex={tabStop ? 0 : -1}
      draggable={draggable && !pending}
      aria-roledescription={t('board.cardRole')}
      aria-describedby="kb-help"
      onFocus={(e) => e.target === e.currentTarget && onFocus()}
      onKeyDown={onKeyDown}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      // The whole card opens it (a drag never ends in a click); its own links and menu keep theirs.
      onClick={(e) => !pending && !(e.target as HTMLElement).closest('a, button, [role="menu"], input') && onOpen()}
    >
      <div className="kb-card-head">
        {pending ? (
          <span className="kb-title">{c.title}</span>
        ) : (
          <Link to={`/n/${c.id}`} className="kb-title" tabIndex={-1} draggable={false}>
            {c.title}
          </Link>
        )}
        {!pending && <MoreMenu items={moveItems} tabIndex={-1} />}
      </div>
      {(c.due || c.assignee || c.case || c.machine) && (
        <div className="kb-meta">
          {c.due && c.status !== 'done' && <DueChip iso={c.due} kind={dueKind(c.kind)} />}
          {c.assignee && <span className="chip-tone kb-person">{c.assignee.title}</span>}
          {c.case && (
            <span className="chip-tone primary" title={c.case.title ?? undefined}>
              {c.case.title ?? t('common.untitled')}
            </span>
          )}
          {c.machine && (
            <span className="chip-tone kb-machine" title={t('board.machineHint')}>
              {t(`board.machine.${c.machine}`)}
            </span>
          )}
        </div>
      )}
    </article>
  );
}

/** Inline "new card": Enter adds and stays open for the next one; Esc closes and keeps what was typed as a draft. */
function NewCard({ draft, onAdd, onClose }: { draft: string; onAdd: (title: string) => void; onClose: (draft: string) => void }) {
  const t = useT();
  const [value, setValue] = useState(draft);
  return (
    <input
      className="field kb-new"
      autoFocus
      value={value}
      placeholder={t('board.newPlaceholder')}
      aria-label={t('board.add')}
      maxLength={300}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => !value.trim() && onClose('')}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose(value.trim() ? value : '');
        } else if (e.key === 'Enter' && value.trim()) {
          e.preventDefault();
          onAdd(value.trim());
          setValue('');
        }
      }}
    />
  );
}
