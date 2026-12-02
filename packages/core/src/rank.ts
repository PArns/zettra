/**
 * Board order (Kanban): fractional keys over [0-9a-z], compared as plain strings (JS `<`, Postgres
 * `collate "C"`). A key strictly between two neighbours always exists, so moving a card is one row
 * update. Keys never end in '0' (nothing would fit between "a" and "a0"). Dependency-free, so the
 * web imports it too (`@zettra/core/rank`).
 */

const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';

export const RANK_RE = /^[0-9a-z]{0,199}[1-9a-z]$/;

/** A key after `a` and before `b` (null = open end). */
export function rankBetween(a: string | null, b: string | null): string {
  // shortcut: two clients moving into the same gap at once can leave equal keys; place after `a` then.
  if (a !== null && b !== null && a >= b) b = null;
  let out = '';
  for (let i = 0; ; i++) {
    const lo = a !== null && i < a.length ? DIGITS.indexOf(a[i]!) : 0;
    const hi = b !== null && i < b.length ? DIGITS.indexOf(b[i]!) : DIGITS.length;
    if (lo === hi) {
      out += DIGITS[lo];
      continue;
    }
    const mid = Math.floor((lo + hi) / 2);
    if (mid > lo) return out + DIGITS[mid];
    // Adjacent digits: keep a's digit; from here on only `a` bounds the rest.
    out += DIGITS[lo];
    b = null;
  }
}
