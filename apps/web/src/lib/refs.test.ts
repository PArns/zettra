import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invalidateNode, loadRef, seedRefs } from './refs';

afterEach(() => vi.unstubAllGlobals());

describe('live refs', () => {
  it('batches the refs asked for in one tick into one request; missing ones are null', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify([{ id: 'a', type: 'person', title: 'Anna' }]), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const [a, b, a2] = await Promise.all([loadRef('a'), loadRef('b'), loadRef('a')]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((fetch.mock.calls[0] as unknown[])[0]).toBe('/api/nodes/refs?ids=a,b');
    expect([a?.title, b, a2?.title]).toEqual(['Anna', null, 'Anna']);
  });

  it('invalidates the node’s mentions, lists and cards — not other refs, settings or the open page', async () => {
    const qc = new QueryClient();
    for (const k of [['ref', 'a'], ['ref', 'b'], ['card', 'c'], ['search', 'x'], ['auth'], ['page', 'p']]) qc.setQueryData(k, 1);
    await invalidateNode(qc, 'a');
    const stale = qc.getQueryCache().getAll().filter((q) => q.state.isInvalidated).map((q) => q.queryKey.join(':'));
    expect(stale.sort()).toEqual(['card:c', 'ref:a', 'search:x']);
  });

  it('seeds the refs from a page the server already relabelled, except hidden ones', () => {
    const qc = new QueryClient();
    seedRefs(qc, {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'a', label: 'Anna' } }, { type: 'mention', attrs: { id: 'b', label: '🔒' } }] }, { type: 'embed', attrs: { id: 'c', label: 'Vertrag' } }],
    });
    expect([qc.getQueryData(['ref', 'a']), qc.getQueryData(['ref', 'b']), qc.getQueryData(['ref', 'c'])]).toEqual([
      { id: 'a', type: 'mention', title: 'Anna' },
      undefined,
      { id: 'c', type: 'embed', title: 'Vertrag' },
    ]);
  });
});
