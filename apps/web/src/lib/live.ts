import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect } from 'react';

/**
 * The live channel (design §10.1): the server pushes ids and kinds of changes over SSE
 * (`/api/events`), and this file decides which cached queries they make stale. Content never comes
 * this way — the views refetch it. Extend `staleKeys` when a view shows something new.
 */

export type LiveEvent = { k: 'node' | 'edge' | 'board'; ids: string[]; ty: string | null } | { k: 'resync' };

/** Lists and overviews that may show any node; only the ones on screen refetch. */
const LISTS: QueryKey[] = [
  ['dashboard'], ['attention'], ['brief'],['tasks-block'], ['recent'], ['notes'], ['nodes'], ['node-counts'], ['search'],
  ['calendar'], ['cases'], ['case'], ['review'], ['topics'], ['people'], ['meeting'], ['supertag-instances'], ['quarantine'], ['quarantine-count'],
];
/** Node types a board card shows (its own, its assignee's and its case's title). */
const BOARD_TYPES = new Set(['task', 'person', 'case']);

/**
 * What a burst of events makes stale: everything (`all`), the board, and keys. A node's own page
 * is `['node', id]`; its editor document (`['page', id]`) is never refetched under the cursor.
 */
export function staleKeys(events: LiveEvent[]): { all: boolean; board: boolean; keys: QueryKey[] } {
  if (events.some((e) => e.k === 'resync')) return { all: true, board: true, keys: [] };
  const changes = events.filter((e): e is Exclude<LiveEvent, { k: 'resync' }> => e.k !== 'resync');
  if (!changes.length) return { all: false, board: false, keys: [] };
  const board = changes.some((e) => e.k !== 'node' || BOARD_TYPES.has(e.ty ?? ''));
  const ids = [...new Set(changes.flatMap((e) => e.ids))];
  return { all: false, board, keys: [...ids.map((id) => ['node', id]), ...LISTS] };
}

// ---- Board hold: a refetch mid-move snaps cards back ----------------------------------------------

let dragging = false;
let boardWaiting = false;
const boardBusy = (qc: QueryClient) => dragging || qc.isMutating({ mutationKey: ['board'] }) > 0;
const refreshBoard = (qc: QueryClient) => {
  if (boardBusy(qc)) boardWaiting = true;
  else {
    boardWaiting = false;
    void qc.invalidateQueries({ queryKey: ['board'] });
  }
};
/** The board says when a card is being dragged; a change that arrived meanwhile is applied after. */
export function setBoardDragging(on: boolean, qc: QueryClient): void {
  dragging = on;
  if (!on && boardWaiting) refreshBoard(qc);
}

// ---- The stream -------------------------------------------------------------------------------

/** Collects events this long before refreshing, so a pipeline run's burst costs one refetch. */
const BURST_MS = 300;

/** Opens the one live stream of the app (mount once, in the Shell). */
export function useLive(): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    let es: EventSource | null = null;
    let batch: LiveEvent[] = [];
    let flushAt: ReturnType<typeof setTimeout> | null = null;
    let retryAt: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let connectedBefore = false;
    const flush = () => {
      flushAt = null;
      const s = staleKeys(batch);
      batch = [];
      if (s.all) void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'board' && q.queryKey[0] !== 'page' });
      else for (const key of s.keys) void qc.invalidateQueries({ queryKey: key });
      if (s.board) refreshBoard(qc);
    };
    const push = (e: LiveEvent) => {
      batch.push(e);
      flushAt ??= setTimeout(flush, BURST_MS);
    };
    const connect = () => {
      es = new EventSource('/api/events');
      es.addEventListener('ready', () => {
        attempt = 0;
        // Back after a break: whatever changed meanwhile was missed.
        if (connectedBefore) push({ k: 'resync' });
        connectedBefore = true;
      });
      es.onmessage = (m) => {
        try {
          push(JSON.parse(m.data as string) as LiveEvent);
        } catch {
          /* ignore a malformed event */
        }
      };
      es.onerror = () => {
        // The browser's own retry ignores backoff and stops on a 429: we reconnect ourselves.
        es?.close();
        retryAt = setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempt++));
      };
    };
    connect();
    // A board write that held a change back settles: apply it now.
    const unsub = qc.getMutationCache().subscribe(() => {
      if (boardWaiting && !boardBusy(qc)) refreshBoard(qc);
    });
    return () => {
      unsub();
      es?.close();
      if (flushAt) clearTimeout(flushAt);
      if (retryAt) clearTimeout(retryAt);
    };
  }, [qc]);
}
