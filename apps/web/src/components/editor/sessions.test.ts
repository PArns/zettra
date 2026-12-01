import { describe, expect, it } from 'vitest';
import type { PageVersionInfo } from './pageApi';
import { groupSessions } from './sessions';

const v = (version: number, min: number, author: string | null = 'Pat', origin: PageVersionInfo['origin'] = 'user'): PageVersionInfo => ({
  version,
  origin,
  restored_from: null,
  chars: 0,
  created_at: new Date(Date.UTC(2026, 0, 1, 10, min)).toISOString(),
  author,
});

describe('groupSessions', () => {
  it('folds a burst of autosaves into its newest version', () => {
    const s = groupSessions([v(5, 12), v(4, 9), v(3, 6), v(2, 3), v(1, 0)]);
    expect(s.map((x) => [x.version, x.changes])).toEqual([[5, 5]]);
  });
  it('splits on a pause of five minutes, another author or a restore', () => {
    const s = groupSessions([v(6, 40), v(5, 30, 'Pat', 'restore'), v(4, 20), v(3, 19, 'Kim'), v(2, 18), v(1, 0)]);
    expect(s.map((x) => [x.version, x.changes])).toEqual([[6, 1], [5, 1], [4, 1], [3, 1], [2, 1], [1, 1]]);
  });
  it('measures the gap between neighbours, not from the session start', () => {
    const s = groupSessions([v(3, 8), v(2, 4), v(1, 0)]);
    expect(s).toHaveLength(1);
  });
});
