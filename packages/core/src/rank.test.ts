import { describe, expect, it } from 'vitest';
import { RANK_RE, rankBetween } from './rank.js';

describe('rankBetween', () => {
  it('orders a key strictly between its neighbours', () => {
    const cases: Array<[string | null, string | null]> = [
      [null, null], [null, 'i'], ['i', null], ['a', 'b'], ['a', 'a1'], ['01', '02'], [null, '01'], ['az', 'b'], ['u2026v', 'u2027v'],
    ];
    for (const [a, b] of cases) {
      const k = rankBetween(a, b);
      expect(RANK_RE.test(k)).toBe(true);
      if (a !== null) expect(k > a).toBe(true);
      if (b !== null) expect(k < b).toBe(true);
    }
  });

  it('keeps working when inserting into the same gap many times', () => {
    let lo = 'a';
    let hi = 'b';
    const top: string[] = [];
    let first = 'm';
    for (let i = 0; i < 200; i++) {
      const k = rankBetween(lo, hi);
      expect(k > lo && k < hi).toBe(true);
      if (i % 2) lo = k;
      else hi = k;
      first = rankBetween(null, first);
      top.push(first);
    }
    expect([...top].sort().reverse()).toEqual(top);
    expect(top.every((k) => RANK_RE.test(k))).toBe(true);
  });

  it('places after `a` when the neighbours collide', () => {
    expect(rankBetween('m', 'm') > 'm').toBe(true);
  });
});
