import { describe, expect, it } from 'vitest';
import type { QuarantineItem } from '../api';
import { filterQuarantine, reasonsOf } from './quarantine';

const item = (over: Partial<QuarantineItem>): QuarantineItem => ({
  id: 'x', name: 'a', mime: null, sizeBytes: 1, sha256: null, receivedAt: '2026-12-01T10:00:00Z', ownerId: null, owner: null, source: 'upload', parent: null,
  flags: [], reasons: [], av: null, scannedAt: null, canRelease: true, ...over,
});

describe('reasonsOf', () => {
  it('puts a scanner hit first, then the flags in a fixed order; unknown → other', () => {
    expect(reasonsOf(item({ av: { status: 'infected', signature: 'Eicar' }, flags: ['script', 'double_extension'] }))).toEqual(['virus', 'script', 'double_extension']);
    expect(reasonsOf(item({ flags: ['something_new'] }))).toEqual(['other']);
  });
});

describe('filterQuarantine', () => {
  const now = new Date('2026-12-02T10:00:00Z').getTime();
  const list = [
    item({ id: 'a', flags: ['zip_bomb'], source: 'email' }),
    item({ id: 'b', av: { status: 'infected' }, source: 'upload', receivedAt: '2026-10-01T10:00:00Z' }),
  ];
  it('filters by reason, source and period', () => {
    expect(filterQuarantine(list, { reason: 'virus', source: 'all', days: 0 }, now).map((i) => i.id)).toEqual(['b']);
    expect(filterQuarantine(list, { reason: 'all', source: 'email', days: 0 }, now).map((i) => i.id)).toEqual(['a']);
    expect(filterQuarantine(list, { reason: 'all', source: 'all', days: 7 }, now).map((i) => i.id)).toEqual(['a']);
  });
});
