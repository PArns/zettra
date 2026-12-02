import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { rankBetween } from '@zettra/core/rank';
import { ArrowRight, Plus, SquareKanban } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type BoardCard, type BoardStatus } from '../api';
import { DueChip } from '../dash/due';
import { useDomain } from '../components/domain';
import { MoreMenu, PageHeader, useToast } from '../components/ui';
import { friendlyError, useFeature } from '../components/useMe';
import { useT } from '../i18n';
import { dueKind } from '../lib/due';

const COLUMNS: BoardStatus[] = ['backlog', 'todo', 'doing', 'done'];
type Open = Exclude<BoardStatus, 'done'>;
type BoardData = { cards: BoardCard[]; hiddenDone: number };

/** Cards of one column in board order: open columns by rank, "Erledigt" newest first. */
function ordered(cards: BoardCard[], status: BoardStatus): BoardCard[] {
  const col = cards.filter((c) => c.status === status);
  return status === 'done'
    ? col.sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''))
    : col.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
}

/** Kanban over every task: Backlog · Zu erledigen · In Arbeit · Erledigt. */
export function BoardPage() {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { domain } = useDomain();
  const hasCases = useFeature('cases');
  const [allDone, setAllDone] = useState(false);
  const key = ['board', allDone, domain];
  const q = useQuery({ queryKey: key, queryFn: () => api.board(allDone, domain) });

  const [query, setQuery] = useState('');
  const [caseId, setCaseId] = useState('');
  const [person, setPerson] = useState('');
  const [mine, setMine] = useState(false);
  const [announce, setAnnounce] = useState('');
  const [adding, setAdding] = useState<Open | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<{ status: BoardStatus; index: number } | null>(null);
  const focusAfter = useRef<{ id: string; status: BoardStatus; rank?: string | undefined } | null>(null);

  const cards = useMemo(() => q.data?.cards ?? [], [q.data]);
  const cases = useMemo(() => [...new Map(cards.flatMap((c) => (c.case ? [[c.case.id, c.case.title ?? t('common.untitled')] as const] : []))).entries()], [cards, t]);
  const people = useMemo(() => [...new Set(cards.flatMap((c) => (c.assignee ? [c.assignee.title] : [])))].sort(), [cards]);
  const needle = query.trim().toLowerCase();
  const visible = cards.filter(
    (c) =>
      (!needle || c.title.toLowerCase().includes(needle) || (c.case?.title ?? '').toLowerCase().includes(needle) || (c.assignee?.title ?? '').toLowerCase().includes(needle)) &&
      (!caseId || c.case?.id === caseId) &&
      (!person || c.assignee?.title === person) &&
      (!mine || c.mine),
  );
  const columns = Object.fromEntries(COLUMNS.map((s) => [s, ordered(visible, s)])) as Record<BoardStatus, BoardCard[]>;
  const colName = (s: BoardStatus) => t(`board.columns.${s}`);

  // A card moved by keyboard or menu keeps the focus once it is drawn at its new place.
  useEffect(() => {
    const f = focusAfter.current;
    const c = f && cards.find((x) => x.id === f.id);
    if (!f || !c || c.status !== f.status || (f.rank && c.rank !== f.rank)) return;
    document.querySelector<HTMLElement>(`[data-card="${f.id}"]`)?.focus();
    focusAfter.current = null;
  });

  const patch = (fn: (d: BoardData) => BoardData) => qc.setQueryData<BoardData>(key, (d) => (d ? fn(d) : d));
  const fail = (e: unknown) => toast(friendlyError(e) ?? t('common.error', { message: (e as Error).message }));

  const move = useMutation({
    mutationFn: (v: { id: string; status: BoardStatus; rank?: string }) => api.updateTask(v.id, { status: v.status, ...(v.rank ? { rank: v.rank } : {}) }),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<BoardData>(key);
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
  });

  const create = useMutation({
    mutationFn: (v: { tmp: string; title: string; status: Open; rank: string }) => api.createTask({ title: v.title, status: v.status, rank: v.rank }),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const card: BoardCard = { id: v.tmp, title: v.title, kind: 'todo', status: v.status, rank: v.rank, due: null, doneAt: null, assignee: null, case: null, machine: null, mine: true };
      patch((d) => ({ ...d, cards: [...d.cards, card] }));
      setAnnounce(t('board.created', { title: v.title, column: colName(v.status) }));
    },
    onError: (e, v) => {
      patch((d) => ({ ...d, cards: d.cards.filter((c) => c.id !== v.tmp) }));
      fail(e);
    },
  });

  /** Puts `card` at `index` among the other visible cards of `status` (one rank between its neighbours). */
  const moveTo = (card: BoardCard, status: BoardStatus, index: number, keepFocus = false) => {
    const col = columns[status].filter((c) => c.id !== card.id);
    const at = Math.max(0, Math.min(index, col.length));
    if (card.id.startsWith('tmp-')) return;
    if (status === card.status && (status === 'done' || columns[status][at]?.id === card.id)) return;
    const rank = status === 'done' ? undefined : rankBetween(col[at - 1]?.rank ?? null, col[at]?.rank ?? null);
    if (keepFocus) focusAfter.current = { id: card.id, status, rank };
    move.mutate({ id: card.id, status, ...(rank ? { rank } : {}) });
    setAnnounce(status === 'done' ? t('board.movedDone', { title: card.title }) : t('board.moved', { title: card.title, column: colName(status), pos: at + 1, count: col.length + 1 }));
  };

  const addCard = (status: Open, title: string) => {
    // At the end of the whole column (also behind cards a filter hides).
    const last = ordered(cards, status).at(-1);
    create.mutate({ tmp: `tmp-${Date.now()}`, title, status, rank: rankBetween(last?.rank ?? null, null) });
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
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      handled();
      const d = e.key === 'ArrowUp' ? -1 : 1;
      if (!shifted) focus(col[i + d]?.id);
      else if (card.status !== 'done' && col[i + d]) moveTo(card, card.status, i + d, true);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      handled();
      const next = COLUMNS[ci + (e.key === 'ArrowLeft' ? -1 : 1)];
      if (!next) return;
      if (!shifted) focus(columns[next][Math.min(i, columns[next].length - 1)]?.id);
      else moveTo(card, next, 0, true);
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

  return (
    <div className="page wide kb-page">
      <PageHeader icon={SquareKanban} kicker={t('nav.workspace')} title={t('board.title')} lead={t('board.lead')} />

      <div className="kb-toolbar" role="group" aria-label={t('board.filters')}>
        <input className="field kb-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('board.search')} aria-label={t('board.search')} />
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
          <>
            <select className="field" value={person} onChange={(e) => setPerson(e.target.value)} aria-label={t('board.allPeople')}>
              <option value="">{t('board.allPeople')}</option>
              {people.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <button type="button" className={`legend-chip kb-mine ${mine ? 'on' : ''}`} aria-pressed={mine} title={t('board.mineHint')} onClick={() => setMine((m) => !m)}>
              <i /> {t('board.mine')}
            </button>
          </>
        )}
      </div>
      <p id="kb-help" className="sr-only">
        {t('board.help')}
      </p>
      <div className="sr-only" role="status" aria-live="polite">
        {announce}
      </div>

      <div className={`kb-board ${dragId ? 'dragging' : ''}`}>
        {COLUMNS.map((status) => {
          const col = columns[status];
          const target = over?.status === status;
          // The insertion line sits before the card at `over.index` among the others (or at the end).
          const others = col.filter((c) => c.id !== dragId);
          const lineAt = target && status !== 'done' ? over.index : -1;
          return (
            <section
              key={status}
              className={`kb-col panel s-${status} drop-target ${target ? 'drop-over' : ''}`}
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
              }}
            >
              <h2 className="kb-col-head">
                <i aria-hidden="true" /> {colName(status)} <b>{col.length}</b>
              </h2>
              <div className="kb-list" role="list">
                {col.map((c) => (
                  <div key={c.id} role="listitem" className="kb-slot">
                    {lineAt >= 0 && c.id !== dragId && others.indexOf(c) === lineAt && <span className="kb-insert" aria-hidden="true" />}
                    {lineAt >= others.length && c.id === others.at(-1)?.id && <span className="kb-insert after" aria-hidden="true" />}
                    <Card
                      card={c}
                      dragging={c.id === dragId}
                      moveItems={COLUMNS.filter((s) => s !== status).map((s) => ({ icon: ArrowRight, label: t('board.moveTo', { column: colName(s) }), onSelect: () => moveTo(c, s, 0, true) }))}
                      onKeyDown={(e) => onCardKey(e, c)}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/plain', c.title);
                        e.dataTransfer.effectAllowed = 'move';
                        setDragId(c.id);
                      }}
                      onDragEnd={() => {
                        setDragId(null);
                        setOver(null);
                      }}
                    />
                  </div>
                ))}
                {/* Stays while dragging over it: nothing under the pointer may vanish (or the drop is lost). */}
                {others.length === 0 && <div className="kb-empty">{t('board.empty')}</div>}
              </div>
              {status === 'done' ? (
                (q.data?.hiddenDone ?? 0) > 0 || allDone ? (
                  <button type="button" className="cal-more more-btn kb-more" onClick={() => setAllDone((a) => !a)}>
                    {allDone ? t('board.showRecentDone') : t('board.showAllDone', { count: q.data?.hiddenDone ?? 0 })}
                  </button>
                ) : null
              ) : adding === status ? (
                <NewCard onAdd={(title) => addCard(status, title)} onClose={() => setAdding(null)} />
              ) : (
                <button type="button" className="kb-add" onClick={() => setAdding(status)} aria-label={t('board.addTo', { column: colName(status) })}>
                  <Plus /> {t('board.add')}
                </button>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function Card({
  card: c,
  dragging,
  moveItems,
  onKeyDown,
  onDragStart,
  onDragEnd,
}: {
  card: BoardCard;
  dragging: boolean;
  moveItems: Array<{ icon: typeof ArrowRight; label: string; onSelect: () => void }>;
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
      tabIndex={0}
      draggable={!pending}
      aria-roledescription={t('board.cardRole')}
      aria-describedby="kb-help"
      onKeyDown={onKeyDown}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    >
      <div className="kb-card-head">
        {pending ? (
          <span className="kb-title">{c.title}</span>
        ) : (
          <Link to={`/n/${c.id}`} className="kb-title" tabIndex={-1} draggable={false}>
            {c.title}
          </Link>
        )}
        {!pending && <MoreMenu items={moveItems} />}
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

/** Inline "new card": Enter adds and stays open for the next one, Esc (or leaving it empty) closes. */
function NewCard({ onAdd, onClose }: { onAdd: (title: string) => void; onClose: () => void }) {
  const t = useT();
  const [value, setValue] = useState('');
  return (
    <input
      className="field kb-new"
      autoFocus
      value={value}
      placeholder={t('board.newPlaceholder')}
      aria-label={t('board.add')}
      maxLength={300}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => !value.trim() && onClose()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        } else if (e.key === 'Enter' && value.trim()) {
          e.preventDefault();
          onAdd(value.trim());
          setValue('');
        }
      }}
    />
  );
}
