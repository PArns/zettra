import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, EyeOff, GripVertical, type LucideIcon } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, type DashboardLayout } from '../api';
import { useToast } from '../components/ui';
import { useT, type MessageKey } from '../i18n';

/** The cards, grouped by the column they live in on wide screens. Order and visibility are the person's choice. */
export const COLUMNS = {
  main: ['feed', 'contracts'],
  side: ['mails', 'recent', 'calendar', 'cases', 'ledger'],
  full: ['links', 'system'],
} as const;
export type CardId = (typeof COLUMNS)[keyof typeof COLUMNS][number];
export type Column = keyof typeof COLUMNS;

export const CARD_TITLE: Record<CardId, MessageKey> = {
  feed: 'zia.feed.title',
  mails: 'dash.mails.title',
  recent: 'dash.recent.title',
  contracts: 'zia.contracts.title',
  calendar: 'dash.calendar.title',
  cases: 'cases.active',
  ledger: 'zia.ledger.title',
  links: 'zia.links.title',
  system: 'zia.system.title',
};

/**
 * The default sequence. Below 1100 px the cards form one list in this (or the person's) order:
 * mail and appointments first, so they are not buried under a long reminder list.
 */
const ALL: CardId[] = ['mails', 'feed', 'recent', 'calendar', 'cases', 'contracts', 'ledger', 'links', 'system'];
/** The system card lives in the head's "Zia arbeitet" chip; it can be brought back via Anpassen. */
const DEFAULT: DashboardLayout = { order: ALL, hidden: ['system'], collapsed: [] };
const CARD_MIME = 'application/x-zettra-card';

interface CardsApi {
  editing: boolean;
  setEditing: (v: boolean) => void;
  /** Visible cards of a column, in the person's order. */
  column: (c: Column) => CardId[];
  /** Position in the single-column (narrow screen) order. */
  rank: (id: CardId) => number;
  hidden: CardId[];
  isHidden: (id: CardId) => boolean;
  isCollapsed: (id: CardId) => boolean;
  setCollapsed: (id: CardId, v: boolean) => void;
  move: (id: CardId, dir: -1 | 1) => void;
  moveBefore: (id: CardId, before: CardId) => void;
  setHidden: (id: CardId, hidden: boolean) => void;
  reset: () => void;
  isDefault: boolean;
}

const Ctx = createContext<CardsApi | null>(null);
export const useCards = () => useContext(Ctx)!;

const columnOf = (id: CardId): Column => (Object.keys(COLUMNS) as Column[]).find((c) => (COLUMNS[c] as readonly string[]).includes(id))!;

/** Known ids in the saved order, then cards added since (in default order). */
export function flatOrder(layout: DashboardLayout): CardId[] {
  const known = layout.order.filter((id): id is CardId => (ALL as string[]).includes(id));
  return [...new Set([...known, ...ALL])];
}

export function CardsProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const toast = useToast();
  const t = useT();
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: ['dashboard-layout'], queryFn: api.dashboardLayout, staleTime: Infinity });
  const layout = q.data?.layout ?? DEFAULT;
  const save = useMutation({
    mutationFn: (next: DashboardLayout | null) => api.saveDashboardLayout(next),
    onMutate: (next) => {
      const prev = qc.getQueryData(['dashboard-layout']);
      qc.setQueryData(['dashboard-layout'], { layout: next });
      return { prev };
    },
    onError: (e, _n, c) => {
      qc.setQueryData(['dashboard-layout'], c?.prev);
      toast(t('common.error', { message: (e as Error).message }));
    },
  });
  const value = useMemo<CardsApi>(() => {
    const full = (c: Column) => flatOrder(layout).filter((id) => columnOf(id) === c);
    const commit = (patch: Partial<DashboardLayout>) => save.mutate({ ...layout, ...patch });
    const reorder = (c: Column, ids: CardId[]) => {
      // This column's cards swap among their own slots, so the other cards keep their places.
      const order = flatOrder(layout);
      const slots = order.flatMap((x, i) => (columnOf(x) === c ? [i] : []));
      ids.forEach((id, k) => (order[slots[k]!] = id));
      commit({ order });
    };
    return {
      editing,
      setEditing,
      column: (c) => full(c).filter((id) => !layout.hidden.includes(id)),
      rank: (id) => flatOrder(layout).indexOf(id),
      hidden: ALL.filter((id) => layout.hidden.includes(id)),
      isHidden: (id) => layout.hidden.includes(id),
      isCollapsed: (id) => layout.collapsed.includes(id),
      setCollapsed: (id, v) => commit({ collapsed: v ? [...new Set([...layout.collapsed, id])] : layout.collapsed.filter((x) => x !== id) }),
      move: (id, dir) => {
        const c = columnOf(id);
        const visible = full(c).filter((x) => !layout.hidden.includes(x));
        const i = visible.indexOf(id);
        const j = i + dir;
        if (j < 0 || j >= visible.length) return;
        const ids = full(c);
        const a = ids.indexOf(visible[i]!);
        const b = ids.indexOf(visible[j]!);
        [ids[a], ids[b]] = [ids[b]!, ids[a]!];
        reorder(c, ids);
      },
      moveBefore: (id, before) => {
        const c = columnOf(id);
        if (id === before || columnOf(before) !== c) return;
        const ids = full(c).filter((x) => x !== id);
        ids.splice(ids.indexOf(before), 0, id);
        reorder(c, ids);
      },
      setHidden: (id, hide) => commit({ hidden: hide ? [...layout.hidden, id] : layout.hidden.filter((x) => x !== id) }),
      reset: () => save.mutate(null),
      isDefault: !q.data?.layout,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, editing, q.data]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * The frame of every dashboard card: icon, title, a count, an optional link and a fold toggle.
 * A card with nothing to show (`empty`) is one quiet line that says so. In "Anpassen" mode the icon
 * becomes a drag handle (same size, so nothing moves) and ↑ ↓ and "Ausblenden" replace the link.
 * The body folds with a grid-rows transition, so neighbours move smoothly instead of jumping.
 */
export function DashCard({
  id,
  icon: Icon,
  title: titleOverride,
  count,
  more,
  empty,
  className = '',
  children,
}: {
  id: CardId;
  icon: LucideIcon;
  title?: string;
  /** A short status after the title ("3 offen"); stays visible when the card is folded. */
  count?: ReactNode;
  more?: ReactNode;
  /** Shown instead of the count when there is nothing to list; the card is then a single line. */
  empty?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const t = useT();
  const cards = useCards();
  // The fold answers the click at once; the saved layout catches up.
  const saved = cards.isCollapsed(id);
  const [local, setLocal] = useState<boolean | null>(null);
  useEffect(() => setLocal(null), [saved]);
  const collapsed = local ?? saved;
  const [animating, setAnimating] = useState(false);
  const [over, setOver] = useState(false);
  const title = titleOverride ?? t(CARD_TITLE[id]);
  const col = cards.column(columnOf(id));
  const pos = col.indexOf(id);
  const isEmpty = empty !== undefined && empty !== null && empty !== false;
  const drag = cards.editing
    ? {
        onDragOver: (e: React.DragEvent) => {
          if (!e.dataTransfer.types.includes(CARD_MIME)) return;
          e.preventDefault();
          setOver(true);
        },
        onDragLeave: () => setOver(false),
        onDrop: (e: React.DragEvent) => {
          setOver(false);
          const from = e.dataTransfer.getData(CARD_MIME) as CardId;
          if (from) {
            e.preventDefault();
            cards.moveBefore(from, id);
          }
        },
      }
    : {};
  return (
    <section
      className={`glass card dcard ${isEmpty ? 'is-empty' : ''} ${collapsed ? 'collapsed' : ''} ${collapsed || animating ? 'clip' : ''} ${cards.editing ? 'editing' : ''} ${over ? 'card-over' : ''} ${className}`}
      aria-label={title}
      data-card={id}
      tabIndex={-1}
      style={{ '--o': cards.rank(id) } as React.CSSProperties}
      {...drag}
    >
      <div className="card-head">
        {cards.editing ? (
          <span
            className="ico card-grip"
            draggable
            title={t('dash.layout.drag')}
            aria-hidden="true"
            onDragStart={(e) => {
              e.dataTransfer.setData(CARD_MIME, id);
              e.dataTransfer.effectAllowed = 'move';
            }}
          >
            <GripVertical />
          </span>
        ) : (
          <span className="ico">
            <Icon />
          </span>
        )}
        <span className="card-title">{title}</span>
        {isEmpty ? <span className="card-count">{empty}</span> : count !== undefined && <span className="card-count">{count}</span>}
        {cards.editing ? (
          <span className="card-tools">
            <button type="button" className="icon-btn" disabled={pos <= 0} onClick={() => cards.move(id, -1)} title={t('dash.layout.up')} aria-label={t('dash.layout.upNamed', { title })}>
              <ChevronUp />
            </button>
            <button type="button" className="icon-btn" disabled={pos === col.length - 1} onClick={() => cards.move(id, 1)} title={t('dash.layout.down')} aria-label={t('dash.layout.downNamed', { title })}>
              <ChevronDown />
            </button>
            <button type="button" className="icon-btn" onClick={() => cards.setHidden(id, true)} title={t('dash.layout.hide')} aria-label={t('dash.layout.hideNamed', { title })}>
              <EyeOff />
            </button>
          </span>
        ) : (
          <span className="card-tools">
            {more}
            {!isEmpty && (
              <button
                type="button"
                className="icon-btn card-fold"
                aria-expanded={!collapsed}
                title={collapsed ? t('dash.layout.expand') : t('dash.layout.collapse')}
                aria-label={collapsed ? t('dash.layout.expandNamed', { title }) : t('dash.layout.collapseNamed', { title })}
                onClick={() => {
                  // Clip only while folding/unfolding, so menus inside an open card are never cut off.
                  setAnimating(true);
                  setTimeout(() => setAnimating(false), 350);
                  setLocal(!collapsed);
                  cards.setCollapsed(id, !collapsed);
                }}
              >
                <ChevronDown />
              </button>
            )}
          </span>
        )}
      </div>
      {!isEmpty && (
        <div className="card-body">
          <div className="card-body-in" inert={collapsed}>
            {children}
          </div>
        </div>
      )}
    </section>
  );
}

/** Scrolls to a card (unfolding it) and gives it focus — the target of the head's chips. */
export function useShowCard() {
  const cards = useCards();
  return (id: CardId) => {
    if (cards.isHidden(id)) cards.setHidden(id, false);
    else if (cards.isCollapsed(id)) cards.setCollapsed(id, false);
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-card="${id}"]`);
      if (!el) return;
      el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      el.focus({ preventScroll: true });
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    });
  };
}

/**
 * One tab stop per list: ↑ ↓ Home End move between rows (`data-rove`), Enter opens the row.
 * Row actions stay mouse/touch shortcuts; the side panel offers all of them to the keyboard.
 */
export function roving(e: React.KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-rove]')];
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const j = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
  items.forEach((x, k) => (x.tabIndex = k === j ? 0 : -1));
  items[j]!.focus();
}
