import { describe, expect, it } from 'vitest';
import { quotaLevel, quotaRoom, quotaWorst, takeWithinRoom } from './quota.js';

describe('quota', () => {
  it('levels: unlimited is ok, 90 % warns, the limit itself is full', () => {
    expect(quotaLevel(10_000, null)).toBe('ok');
    expect(quotaLevel(89, 100)).toBe('ok');
    expect(quotaLevel(90, 100)).toBe('warn');
    expect(quotaLevel(100, 100)).toBe('full');
    expect(quotaLevel(120, 100)).toBe('full');
    expect(quotaLevel(0, 0)).toBe('full');
  });

  it('the worse of both limits wins', () => {
    expect(quotaWorst({ usedBytes: 95, maxBytes: 100, usedDocs: 1, maxDocs: 10 })).toBe('warn');
    expect(quotaWorst({ usedBytes: 1, maxBytes: 100, usedDocs: 10, maxDocs: 10 })).toBe('full');
    expect(quotaWorst({ usedBytes: 1, maxBytes: null, usedDocs: 1, maxDocs: null })).toBe('ok');
  });

  it('room never goes negative and keeps unlimited as null', () => {
    expect(quotaRoom({ usedBytes: 120, maxBytes: 100, usedDocs: 3, maxDocs: null })).toEqual({ bytes: 0, docs: null });
  });

  it('takes what fits, skipping items too large for the bytes left', () => {
    const sizes = [40, 80, 30, 20];
    expect(takeWithinRoom(sizes, (s) => s, { bytes: 100, docs: null })).toEqual({ take: [40, 30, 20], dropped: 1 });
    expect(takeWithinRoom(sizes, (s) => s, { bytes: null, docs: 2 })).toEqual({ take: [40, 80], dropped: 2 });
    expect(takeWithinRoom(sizes, (s) => s, { bytes: null, docs: null }).dropped).toBe(0);
    expect(takeWithinRoom(sizes, (s) => s, { bytes: 0, docs: 5 }).take).toEqual([]);
  });
});
