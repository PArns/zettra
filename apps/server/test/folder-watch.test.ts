import { describe, expect, it } from 'vitest';
import { nextRetry, watchStatus } from '../src/worker.js';

describe('folder watcher back-off', () => {
  it('doubles the wait per failed try up to the cap and logs only when the reason changes', () => {
    let e = nextRetry(undefined, 'quota_docs', 0, 5000, 60_000);
    expect([e.entry.nextAt, e.log]).toEqual([5000, true]);
    const waits = [];
    for (let i = 0; i < 6; i++) {
      e = nextRetry(e.entry, 'quota_docs', 0, 5000, 60_000);
      waits.push(e.entry.nextAt);
      expect(e.log).toBe(false);
    }
    expect(waits).toEqual([10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
    // Another reason starts over (and is logged once).
    e = nextRetry(e.entry, 'quota_bytes', 1000, 5000, 60_000);
    expect([e.entry.nextAt, e.entry.attempts, e.log]).toEqual([6000, 1, true]);
  });

  it('summarises the waiting files as one warning', () => {
    expect(watchStatus([])).toEqual({ blocked: null, waiting: 0, failing: 0 });
    const at = (state: 'quota_bytes' | 'quota_docs' | 'error') => ({ state, attempts: 1, nextAt: 0 });
    expect(watchStatus([at('quota_docs'), at('error')])).toEqual({ blocked: 'docs', waiting: 1, failing: 1 });
    expect(watchStatus([at('quota_docs'), at('quota_bytes')])).toEqual({ blocked: 'bytes', waiting: 2, failing: 0 });
  });
});

describe('folder watcher: freed room', () => {
  it('notices more room (smaller usage, raised or removed limit) but not less', async () => {
    const { roomGrew } = await import('../src/worker.js');
    expect(roomGrew({ bytes: 10, docs: 0 }, { bytes: 10, docs: 1 })).toBe(true);
    expect(roomGrew({ bytes: 10, docs: 0 }, { bytes: 20, docs: 0 })).toBe(true);
    expect(roomGrew({ bytes: 10, docs: 0 }, { bytes: null, docs: 0 })).toBe(true);
    expect(roomGrew({ bytes: 10, docs: 0 }, { bytes: 10, docs: 0 })).toBe(false);
    expect(roomGrew({ bytes: 10, docs: 2 }, { bytes: 5, docs: 1 })).toBe(false);
    expect(roomGrew({ bytes: null, docs: null }, { bytes: null, docs: null })).toBe(false);
  });
});
