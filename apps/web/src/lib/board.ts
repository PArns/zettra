import { rankBetween } from '@zettra/core/rank';

/** The parts of a board card the ordering needs. */
export interface Ranked {
  id: string;
  status: string;
  rank: string;
  doneAt: string | null;
}

/** Cards of one column in board order: open columns by rank, "Erledigt" newest first; ties by id. */
export function ordered<T extends Ranked>(cards: T[], status: string): T[] {
  const byId = (a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const col = cards.filter((c) => c.status === status);
  return status === 'done'
    ? col.sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '') || byId(a, b))
    : col.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : byId(a, b)));
}

/**
 * The key for a card dropped at `at` among the `visible` (filtered) cards of a column. Its
 * neighbours come from the whole column: right after the visible card before the gap, and before
 * whatever follows that card in the full order — hidden cards included — so a filter never makes
 * two cards share a key. Both lists are in board order and exclude the moved card.
 */
export function rankAt<T extends Ranked>(full: T[], visible: T[], at: number): string {
  const a = visible[at - 1] ?? null;
  const b = a ? full[full.findIndex((c) => c.id === a.id) + 1] : full[0];
  return rankBetween(a?.rank ?? null, b?.rank ?? null);
}
