import { describe, expect, it } from 'vitest';
import { staleKeys } from './live';

describe('staleKeys', () => {
  it('refreshes the board only for what a card shows', () => {
    expect(staleKeys([{ k: 'node', ids: ['a'], ty: 'document' }]).board).toBe(false);
    expect(staleKeys([{ k: 'node', ids: ['a'], ty: 'task' }]).board).toBe(true);
    expect(staleKeys([{ k: 'edge', ids: ['a', 'b'], ty: 'assigned_to' }]).board).toBe(true);
    expect(staleKeys([{ k: 'board', ids: ['a'], ty: null }]).board).toBe(true);
  });

  it("marks each changed node's page once, never its editor document", () => {
    const s = staleKeys([
      { k: 'node', ids: ['a'], ty: 'note' },
      { k: 'edge', ids: ['a', 'b'], ty: 'mentions' },
    ]);
    expect(s.keys.filter((k) => k[0] === 'node')).toEqual([['node', 'a'], ['node', 'b']]);
    expect(s.keys.some((k) => k[0] === 'page')).toBe(false);
  });

  it('refreshes everything after a resync and nothing for no events', () => {
    expect(staleKeys([{ k: 'resync' }])).toMatchObject({ all: true, board: true });
    expect(staleKeys([])).toEqual({ all: false, board: false, keys: [] });
  });
});
