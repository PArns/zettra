import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect } from 'react';

/**
 * The live channel (design §10.1): the server pushes ids and kinds of changes over SSE
 * (`/api/events`), and this file decides which cached queries they make stale. Content never comes
 * this way — the views refetch it. Extend `staleKeys` when a view shows something new.
 *
 * One tab per browser holds the stream (a Web Lock elects it) and relays the events to the others
 * over a BroadcastChannel: an EventSource per tab would use up the browser's six connections per
 * host on HTTP/1.1 and freeze the app at the sixth tab.
 */

export type LiveEvent = { k: 'node' | 'edge' | 'board'; ids: string[]; ty: string | null } | { k: 'resync' };
type Change = Exclude<LiveEvent, { k: 'resync' }>;

// ---- Which queries a change makes stale -----------------------------------------------------------

/** Lists that show nodes of a type. A type not named here gets DEFAULT_LISTS. */
const TYPE_LISTS: Record<string, string[]> = {
  task: ['tasks-block', 'attention', 'brief', 'dashboard', 'calendar', 'case'],
  reminder: ['attention', 'brief', 'dashboard', 'calendar'],
  event: ['calendar', 'attention', 'brief', 'dashboard', 'meeting'],
  note: ['notes', 'recent', 'dashboard', 'search'],
  meeting: ['meeting', 'notes', 'recent', 'calendar'],
  case: ['cases', 'case', 'dashboard'],
  person: ['people', 'case'],
  organization: ['people', 'case'],
  topic: ['topics', 'node-counts', 'tags', 'tag', 'folder'],
  tag: ['topics', 'node-counts', 'tags', 'tag', 'folder'],
  domain: ['domains'],
};
const DEFAULT_LISTS = ['recent', 'nodes', 'node-counts', 'dashboard', 'attention', 'review', 'search', 'quarantine', 'quarantine-count', 'supertag-instances', 'case', 'folder', 'tag'];
/** A link between two nodes changes what their pages, the review queue and cases show. */
const EDGE_LISTS = ['review', 'case', 'cases', 'topics', 'tasks-block', 'folder', 'tag', 'tags'];
/** Node types a board card shows (its own, its assignee's and its case's title). */
const BOARD_TYPES = new Set(['task', 'person', 'case']);

/**
 * What a burst of events makes stale: everything (`all`), the board, and keys. A node's own page
 * is `['node', id]` (and its card `['card', id]`, its mentions elsewhere `['ref', id]`); its editor
 * document (`['page', id]`) is never refetched under the cursor. A resync refreshes all of it but
 * the board (held during a drag) and the editor documents.
 */
export function staleKeys(events: LiveEvent[]): { all: boolean; board: boolean; keys: QueryKey[] } {
  if (events.some((e) => e.k === 'resync')) return { all: true, board: true, keys: [] };
  const changes = events.filter((e): e is Change => e.k !== 'resync');
  if (!changes.length) return { all: false, board: false, keys: [] };
  const board = changes.some((e) => e.k !== 'node' || BOARD_TYPES.has(e.ty ?? ''));
  const ids = [...new Set(changes.flatMap((e) => e.ids))];
  const lists = new Set<string>();
  for (const e of changes) {
    const add = e.k === 'node' ? (TYPE_LISTS[e.ty ?? ''] ?? DEFAULT_LISTS) : e.k === 'edge' ? EDGE_LISTS : [];
    for (const l of add) lists.add(l);
  }
  // A changed node's title, wherever a page mentions it (`useRefTitle`): only that ref, never the page.
  const renamed = [...new Set(changes.filter((e) => e.k === 'node').flatMap((e) => e.ids))];
  return { all: false, board, keys: [...ids.flatMap((id) => [['node', id], ['card', id]]), ...renamed.map((id) => ['ref', id]), ...[...lists].map((l) => [l])] };
}

// ---- Own writes: the echo of a change this tab just made is not news --------------------------------

const ECHO_MS = 4000;
const ownWrites = new Map<string, number>();
/** A view that wrote these nodes refreshes itself; their live echo is ignored for a few seconds. */
export function markOwnWrite(...ids: string[]): void {
  const until = Date.now() + ECHO_MS;
  for (const id of ids) ownWrites.set(id, until);
}
/** Drops changes that only echo this tab's own recent writes. */
export function withoutEchoes(events: LiveEvent[], now = Date.now()): LiveEvent[] {
  for (const [id, until] of ownWrites) if (until < now) ownWrites.delete(id);
  return events.filter((e) => e.k === 'resync' || e.ids.some((id) => !ownWrites.has(id)));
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

// ---- One stream per browser -------------------------------------------------------------------------

export interface SourceLike {
  onmessage: ((m: { data: string }) => void) | null;
  onerror: (() => void) | null;
  addEventListener(type: 'ready', fn: () => void): void;
  close(): void;
}
export interface ChannelLike {
  onmessage: ((m: { data: unknown }) => void) | null;
  postMessage(data: unknown): void;
  close(): void;
}
type Msg = { t: 'ev'; events: LiveEvent[] } | { t: 'vis'; id: string; visible: boolean } | { t: 'who' } | { t: 'bye'; id: string };

export interface LiveTabDeps {
  /** Opens the SSE stream. */
  source: () => SourceLike;
  /** Talks to the other tabs; null when the browser has none (then every tab is on its own). */
  channel: ChannelLike | null;
  /** Runs `lead` while this tab holds the browser-wide lock; `waited` when another tab held it first. Null: no locks (lead at once). */
  lock: ((lead: (waited: boolean) => Promise<void>) => void) | null;
  visible: () => boolean;
  /** Changes for this tab's queries. */
  onEvents: (events: LiveEvent[]) => void;
  /** Every tab hidden this long: the stream closes until one is visible again. */
  hiddenMs?: number;
}

/**
 * One tab's part of the live channel. The leader (lock holder) owns the EventSource, hands every
 * message to its own queries and to the other tabs, reconnects with backoff, and pauses the
 * stream while all tabs are hidden. A tab that takes over the lead, or a stream that reconnects,
 * reports `resync`: changes in between were missed.
 */
export class LiveTab {
  readonly id = Math.random().toString(36).slice(2);
  private src: SourceLike | null = null;
  private leading = false;
  private release: (() => void) | null = null;
  private visibleTabs = new Set<string>();
  private retry: ReturnType<typeof setTimeout> | null = null;
  private pauseAt: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private connectedBefore = false;
  private stopped = false;

  constructor(private readonly d: LiveTabDeps) {}

  start(): void {
    if (this.d.channel) this.d.channel.onmessage = (m) => this.onMessage(m.data as Msg);
    this.post({ t: 'vis', id: this.id, visible: this.d.visible() });
    if (this.d.lock) this.d.lock((waited) => this.lead(waited));
    else void this.lead(false);
  }

  /** Call on visibilitychange. */
  visibilityChanged(): void {
    const visible = this.d.visible();
    this.post({ t: 'vis', id: this.id, visible });
    if (this.leading) this.setVisible(this.id, visible);
  }

  stop(): void {
    this.stopped = true;
    this.post({ t: 'bye', id: this.id });
    this.closeSource();
    if (this.retry) clearTimeout(this.retry);
    if (this.pauseAt) clearTimeout(this.pauseAt);
    this.leading = false;
    this.release?.();
    this.d.channel?.close();
  }

  private post(m: Msg): void {
    this.d.channel?.postMessage(m);
  }

  private onMessage(m: Msg): void {
    if (m.t === 'ev') {
      if (!this.leading) this.d.onEvents(m.events);
    } else if (this.leading) {
      if (m.t === 'vis') this.setVisible(m.id, m.visible);
      else if (m.t === 'bye') this.setVisible(m.id, false);
    } else if (m.t === 'who') this.post({ t: 'vis', id: this.id, visible: this.d.visible() });
  }

  private lead(waited: boolean): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.leading = true;
    this.visibleTabs = new Set(this.d.visible() ? [this.id] : []);
    this.post({ t: 'who' });
    if (waited) this.emit([{ k: 'resync' }]);
    this.open();
    this.checkVisible();
    return new Promise((r) => (this.release = r));
  }

  private emit(events: LiveEvent[]): void {
    this.d.onEvents(events);
    this.post({ t: 'ev', events });
  }

  private open(): void {
    if (this.stopped || this.src) return;
    const s = this.d.source();
    this.src = s;
    s.addEventListener('ready', () => {
      this.attempt = 0;
      // Back after a break: whatever changed meanwhile was missed.
      if (this.connectedBefore) this.emit([{ k: 'resync' }]);
      this.connectedBefore = true;
    });
    s.onmessage = (m) => {
      try {
        const data = JSON.parse(m.data) as LiveEvent | LiveEvent[];
        this.emit(Array.isArray(data) ? data : [data]);
      } catch {
        /* ignore a malformed event */
      }
    };
    s.onerror = () => {
      // The browser's own retry ignores backoff and stops on a 429: we reconnect ourselves.
      this.closeSource();
      this.retry = setTimeout(() => {
        this.retry = null;
        if (this.visibleTabs.size || !this.pauseAt) this.open();
      }, Math.min(30_000, 1000 * 2 ** this.attempt++));
    };
  }

  private closeSource(): void {
    this.src?.close();
    this.src = null;
  }

  private setVisible(id: string, visible: boolean): void {
    if (visible) this.visibleTabs.add(id);
    else this.visibleTabs.delete(id);
    this.checkVisible();
  }

  /** All tabs hidden for hiddenMs: close the stream; one visible again: reopen (and resync on ready). */
  private checkVisible(): void {
    if (this.visibleTabs.size) {
      if (this.pauseAt) clearTimeout(this.pauseAt);
      this.pauseAt = null;
      if (!this.src && !this.retry) this.open();
    } else if (!this.pauseAt) {
      this.pauseAt = setTimeout(() => {
        if (this.visibleTabs.size) return;
        if (this.retry) clearTimeout(this.retry);
        this.retry = null;
        this.closeSource();
      }, this.d.hiddenMs ?? 60_000);
    }
  }
}

// ---- The hook -----------------------------------------------------------------------------------

/** Collects events, then refreshes after this quiet time… */
const QUIET_MS = 300;
/** …but at least this often during a steady stream. */
const MAX_WAIT_MS = 2000;

/** Applies one batch of changes to the query cache. */
export function applyEvents(qc: QueryClient, events: LiveEvent[]): void {
  const s = staleKeys(withoutEchoes(events));
  if (s.all) void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'board' && q.queryKey[0] !== 'page' });
  else for (const key of s.keys) void qc.invalidateQueries({ queryKey: key });
  if (s.board) refreshBoard(qc);
}

/** Joins this browser's live channel (mount once, in the Shell). */
export function useLive(): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    let batch: LiveEvent[] = [];
    let quiet: ReturnType<typeof setTimeout> | null = null;
    let maxWait: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      if (quiet) clearTimeout(quiet);
      if (maxWait) clearTimeout(maxWait);
      quiet = maxWait = null;
      const events = batch;
      batch = [];
      if (events.length) applyEvents(qc, events);
    };
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    const tab = new LiveTab({
      source: () => new EventSource('/api/events') as unknown as SourceLike,
      channel: locks && typeof BroadcastChannel !== 'undefined' ? (new BroadcastChannel('zettra-live') as unknown as ChannelLike) : null,
      lock: locks
        ? (lead) =>
            void locks.request('zettra-live', { ifAvailable: true }, async (l) => {
              if (l) return lead(false);
              await locks.request('zettra-live', () => lead(true));
            })
        : null,
      visible: () => document.visibilityState === 'visible',
      onEvents: (events) => {
        batch.push(...events);
        if (quiet) clearTimeout(quiet);
        quiet = setTimeout(flush, QUIET_MS);
        maxWait ??= setTimeout(flush, MAX_WAIT_MS);
      },
    });
    tab.start();
    // Also how a closing tab drops out: it turns hidden first.
    const onVis = () => tab.visibilityChanged();
    document.addEventListener('visibilitychange', onVis);
    // A board write that held a change back settles: apply it now.
    const unsub = qc.getMutationCache().subscribe(() => {
      if (boardWaiting && !boardBusy(qc)) refreshBoard(qc);
    });
    return () => {
      unsub();
      document.removeEventListener('visibilitychange', onVis);
      tab.stop();
      if (quiet) clearTimeout(quiet);
      if (maxWait) clearTimeout(maxWait);
    };
  }, [qc]);
}
