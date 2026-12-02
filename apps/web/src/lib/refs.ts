import type { JSONContent } from '@tiptap/core';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { request } from '../api';

/** A referenced node as the viewer may see it now; missing = invisible (RLS) or deleted. */
export interface NodeRef {
  id: string;
  type: string;
  title: string | null;
}

let pending: Map<string, Array<{ ok: (r: NodeRef | null) => void; fail: (e: unknown) => void }>> | null = null;

async function flush(batch: NonNullable<typeof pending>) {
  const ids = [...batch.keys()];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    try {
      const found = new Map((await request<NodeRef[]>(`/api/nodes/refs?ids=${part.join(',')}`)).map((r) => [r.id, r]));
      for (const id of part) for (const w of batch.get(id)!) w.ok(found.get(id) ?? null);
    } catch (e) {
      for (const id of part) for (const w of batch.get(id)!) w.fail(e);
    }
  }
}

/** One request for every ref asked for in the same tick (a page with 30 mentions → one call). */
export function loadRef(id: string): Promise<NodeRef | null> {
  return new Promise((ok, fail) => {
    if (!pending) {
      const batch = new Map<string, Array<{ ok: (r: NodeRef | null) => void; fail: (e: unknown) => void }>>();
      pending = batch;
      setTimeout(() => {
        pending = null;
        void flush(batch);
      });
    }
    pending.set(id, [...(pending.get(id) ?? []), { ok, fail }]);
  });
}

/** The live title of a referenced node, or undefined (then the stored label is the fallback). */
export function useRefTitle(id: string): string | undefined {
  const q = useQuery({ queryKey: ['ref', id], queryFn: () => loadRef(id), enabled: !!id, staleTime: 30_000, retry: false });
  return q.data?.title ?? undefined;
}

/**
 * The page arrives with live labels already (the server relabels it for this person): those
 * become the refs' cached titles, so opening a page costs no second lookup. Hidden (🔒) refs
 * are left to the lookup, which finds nothing and keeps the lock.
 */
export function seedRefs(qc: QueryClient, doc: JSONContent) {
  const walk = (n: JSONContent) => {
    const id = n.attrs?.id;
    const label = n.attrs?.label;
    if ((n.type === 'mention' || n.type === 'embed') && typeof id === 'string' && typeof label === 'string' && label && label !== '🔒')
      qc.setQueryData<NodeRef | null>(['ref', id], () => ({ id, type: String(n.type), title: label }));
    n.content?.forEach(walk);
  };
  walk(doc);
}

/** Queries that never show another node's title or tags (settings, status, admin). */
const NO_TITLES = new Set([
  'auth', 'me', 'onboarding', 'admin', 'admin-groups', 'mcp-tokens', 'google-status', 'folder-watch', 'ai-status', 'reminders',
  'quarantine-count', 'dashboard-layout', 'jobs', 'runs', 'quality', 'accounts', 'account-groups', 'fab-upload',
  // The open editor's document: refetching it under the cursor would reset it; its mentions follow `ref`.
  'page',
]);
/**
 * A node's title or tags changed: every view that may show them refetches — its mentions (`ref`,
 * only this node's), embeds (`card`: also other cards, their excerpt shows mention labels), lists,
 * chips, boards, search. Only active queries refetch now. Also meant for live (push) updates.
 */
export function invalidateNode(qc: QueryClient, id: string) {
  return qc.invalidateQueries({
    predicate: ({ queryKey: [k, x] }) => (k === 'ref' ? x === id : !NO_TITLES.has(String(k))),
  });
}
