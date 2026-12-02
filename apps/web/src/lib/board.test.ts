import { describe, expect, it } from 'vitest';
import { ordered, rankAt } from './board';

const card = (id: string, rank: string) => ({ id, status: 'todo', rank, doneAt: null });

describe('rankAt', () => {
  it('lands between the visible card and the next card of the whole column, hidden ones included', () => {
    const full = [card('a', 'b'), card('h', 'c'), card('z', 'd')]; // "h" is hidden by a filter
    const visible = [full[0]!, full[2]!];
    const k = rankAt(full, visible, 1);
    expect(k > 'b' && k < 'c').toBe(true);
    // Applied: a unique key, and the moved card sits right after "a".
    const next = ordered([...full, card('m', k)], 'todo').map((c) => c.id);
    expect(next).toEqual(['a', 'm', 'h', 'z']);
    expect(new Set([...full.map((c) => c.rank), k]).size).toBe(4);
  });

  it('puts a card at the very top and at the very end', () => {
    const full = [card('a', 'b'), card('b', 'c')];
    expect(rankAt(full, full, 0) < 'b').toBe(true);
    expect(rankAt(full, full, 2) > 'c').toBe(true);
    expect(rankAt([], [], 0)).toBeTruthy();
  });
});

describe('ordered', () => {
  it('breaks rank ties by id, so every view shows the same order', () => {
    const cards = [card('y', 'm'), card('x', 'm'), card('w', 'a')];
    expect(ordered(cards, 'todo').map((c) => c.id)).toEqual(['w', 'x', 'y']);
  });
});
