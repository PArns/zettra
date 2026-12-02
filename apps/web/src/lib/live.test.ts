import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEvents, LiveTab, markOwnWrite, staleKeys, withoutEchoes, type ChannelLike, type LiveEvent, type SourceLike } from './live';

describe('tag pages and folders', () => {
  it('a membership change refreshes tag pages, folders and the tag list', () => {
    const keys = staleKeys([{ k: 'edge', ids: ['e'], ty: 'tagged_with' }]).keys;
    expect(keys).toEqual(expect.arrayContaining([['folder'], ['tag'], ['tags']]));
    expect(staleKeys([{ k: 'node', ids: ['t'], ty: 'tag' }]).keys).toEqual(expect.arrayContaining([['folder'], ['tag'], ['tags']]));
  });
});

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

  it("a node event refreshes that node's mentions (its ref) — not other refs, not the editor document", () => {
    const s = staleKeys([
      { k: 'node', ids: ['p'], ty: 'person' },
      { k: 'edge', ids: ['x', 'y'], ty: 'tagged_with' },
    ]);
    expect(s.keys.filter((k) => k[0] === 'ref')).toEqual([['ref', 'p']]);
    expect(s.keys.some((k) => k[0] === 'page')).toBe(false);
  });

  it('a resync refreshes refs too, never an editor document', async () => {
    const { QueryClient } = await import('@tanstack/react-query');
    const qc = new QueryClient();
    for (const k of [['ref', 'p'], ['page', 'n'], ['board']]) qc.setQueryData(k, 1);
    applyEvents(qc, [{ k: 'resync' }]);
    const stale = qc.getQueryCache().getAll().filter((q) => q.state.isInvalidated).map((q) => q.queryKey[0]);
    expect(stale).toContain('ref');
    expect(stale).not.toContain('page');
  });

  it('narrows the lists by node type', () => {
    const lists = (ty: string) => staleKeys([{ k: 'node', ids: ['a'], ty }]).keys.filter((k) => k.length === 1).map((k) => k[0]);
    expect(lists('task')).toContain('tasks-block');
    expect(lists('task')).not.toContain('search');
    expect(lists('person')).not.toContain('dashboard');
    expect(staleKeys([{ k: 'board', ids: ['a'], ty: null }]).keys.filter((k) => k.length === 1)).toEqual([]);
  });

  it('refreshes everything after a resync and nothing for no events', () => {
    expect(staleKeys([{ k: 'resync' }])).toMatchObject({ all: true, board: true });
    expect(staleKeys([])).toEqual({ all: false, board: false, keys: [] });
  });

  it("ignores the echo of this tab's own writes for a while", () => {
    markOwnWrite('own');
    const ev: LiveEvent[] = [{ k: 'board', ids: ['own'], ty: null }, { k: 'node', ids: ['own', 'other'], ty: 'task' }, { k: 'resync' }];
    expect(withoutEchoes(ev)).toEqual(ev.slice(1));
    expect(withoutEchoes(ev, Date.now() + 60_000)).toEqual(ev);
  });
});

// ---- The relay between tabs, with fakes for EventSource, BroadcastChannel and Web Locks ----------

class FakeSource implements SourceLike {
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  private ready: Array<() => void> = [];
  addEventListener(_t: 'ready', fn: () => void) {
    this.ready.push(fn);
  }
  close() {
    this.closed = true;
  }
  open() {
    for (const f of this.ready) f();
  }
  send(events: LiveEvent[]) {
    this.onmessage?.({ data: JSON.stringify(events) });
  }
}

/** A BroadcastChannel network: a message reaches every other open member, never the sender. */
function network() {
  const members = new Set<ChannelLike>();
  return () => {
    const ch: ChannelLike = {
      onmessage: null,
      postMessage: (data) => {
        for (const m of members) if (m !== ch) m.onmessage?.({ data: structuredClone(data) });
      },
      close: () => members.delete(ch),
    };
    members.add(ch);
    return ch;
  };
}

/** An exclusive lock: the first requester leads, the next is granted the lock once it is released. */
function webLock() {
  let held = false;
  const queue: Array<() => void> = [];
  return (lead: (waited: boolean) => Promise<void>) => {
    const run = (waited: boolean) => {
      held = true;
      void lead(waited).then(() => {
        held = false;
        queue.shift()?.();
      });
    };
    if (!held) run(false);
    else queue.push(() => run(true));
  };
}

function tabs(n: number, hiddenMs = 60_000) {
  const join = network();
  const lock = webLock();
  return Array.from({ length: n }, () => {
    const got: LiveEvent[] = [];
    const sources: FakeSource[] = [];
    const state = { visible: true };
    const tab = new LiveTab({
      source: () => {
        const s = new FakeSource();
        sources.push(s);
        return s;
      },
      channel: join(),
      lock,
      visible: () => state.visible,
      onEvents: (e) => got.push(...e),
      hiddenMs,
    });
    tab.start();
    return { tab, got, sources, state };
  });
}

describe('LiveTab', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens one stream per browser and relays its events to the other tabs', () => {
    const [a, b, c] = tabs(3);
    expect(a!.sources).toHaveLength(1);
    expect(b!.sources).toHaveLength(0);
    expect(c!.sources).toHaveLength(0);
    a!.sources[0]!.open();
    const ev: LiveEvent[] = [{ k: 'node', ids: ['x'], ty: 'task' }];
    a!.sources[0]!.send(ev);
    expect(a!.got).toEqual(ev);
    expect(b!.got).toEqual(ev);
    expect(c!.got).toEqual(ev);
  });

  it('hands the stream to another tab when the leader closes, which resyncs', async () => {
    const [a, b, c] = tabs(3);
    a!.sources[0]!.open();
    a!.tab.stop();
    for (let i = 0; i < 5; i++) await Promise.resolve(); // the lock is released asynchronously
    expect(a!.sources[0]!.closed).toBe(true);
    expect(b!.sources).toHaveLength(1);
    // The new leader missed what happened in between, and tells everyone.
    expect(b!.got).toEqual([{ k: 'resync' }]);
    expect(c!.got).toEqual([{ k: 'resync' }]);
    b!.sources[0]!.send([{ k: 'board', ids: ['y'], ty: null }]);
    expect(c!.got).toContainEqual({ k: 'board', ids: ['y'], ty: null });
  });

  it('closes the stream while every tab is hidden and resyncs once one is visible again', () => {
    const [a, b] = tabs(2, 60_000);
    a!.sources[0]!.open();
    a!.state.visible = false;
    a!.tab.visibilityChanged();
    vi.advanceTimersByTime(120_000);
    expect(a!.sources[0]!.closed).toBe(false); // b is still visible
    b!.state.visible = false;
    b!.tab.visibilityChanged();
    vi.advanceTimersByTime(59_000);
    expect(a!.sources[0]!.closed).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(a!.sources[0]!.closed).toBe(true);
    b!.state.visible = true;
    b!.tab.visibilityChanged();
    expect(a!.sources).toHaveLength(2);
    a!.sources[1]!.open();
    expect(b!.got).toContainEqual({ k: 'resync' });
  });

  it('reconnects with backoff after an error and resyncs on the way back', () => {
    const [a] = tabs(1);
    a!.sources[0]!.open();
    a!.sources[0]!.onerror?.();
    expect(a!.sources[0]!.closed).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(a!.sources).toHaveLength(2);
    a!.sources[1]!.open();
    expect(a!.got).toEqual([{ k: 'resync' }]);
  });

  it('without Web Locks, every tab keeps its own stream (and no relay)', () => {
    const got: LiveEvent[] = [];
    const s = new FakeSource();
    const tab = new LiveTab({ source: () => s, channel: null, lock: null, visible: () => true, onEvents: (e) => got.push(...e) });
    tab.start();
    s.open();
    s.send([{ k: 'board', ids: ['z'], ty: null }]);
    expect(got).toEqual([{ k: 'board', ids: ['z'], ty: null }]);
    tab.stop();
    expect(s.closed).toBe(true);
  });
});
