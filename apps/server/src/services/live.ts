import pg from 'pg';

/**
 * Live channel (design §10.1): statement-level triggers (migration 0032) NOTIFY `zettra_change`
 * with ids and kinds of changed nodes, edges and board places; one LISTEN connection per API
 * process fans them out to the open /api/events streams. Content never travels here — the client
 * refetches through the normal, RLS-checked API.
 */

/** What a stream receives: a change, or `resync` (refetch everything: missed or too many changes). */
export type LiveEvent = { k: 'node' | 'edge' | 'board'; ids: string[]; ty: string | null } | { k: 'resync' };

interface Change {
  t: string;
  k: 'node' | 'edge' | 'board';
  ids?: string[];
  ty: string | null;
  /** Owner of a personal change: only that person may hear of it. */
  o: string | null;
  /** Too many ids for one NOTIFY: "something changed". */
  r?: boolean;
}

interface Sub {
  tenantId: string;
  userId: string;
  /** The session the stream belongs to (logout closes it). */
  session: string | undefined;
  send: (events: LiveEvent[]) => void;
  close: () => void;
  pending: Map<string, LiveEvent & { k: 'node' | 'edge' | 'board' }>;
  ids: number;
  resync: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Streams one person may hold open at a time (the web app keeps one per browser). */
export const MAX_STREAMS_PER_USER = 8;
/** A stream collects changes this long and sends them as one message. */
export const FLUSH_MS = 250;
/** More pending ids than this in one window: one `resync` instead of the list. */
export const MAX_IDS = 200;

/** Whether a change may reach `sub`: same tenant, and shared or the person's own (as RLS on node, 0028). */
export function reaches(c: Pick<Change, 't' | 'o'>, sub: Pick<Sub, 'tenantId' | 'userId'>): boolean {
  return c.t === sub.tenantId && (c.o === null || !sub.userId || c.o === sub.userId);
}

export class LiveHub {
  private client: pg.Client | null = null;
  private connecting: Promise<void> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  /** A connection was lost or never came up: the streams may have missed changes. */
  private missed = false;
  private readonly subs = new Set<Sub>();

  constructor(
    private readonly url: string,
    private readonly flushMs = FLUSH_MS,
  ) {}

  /** Registers a stream; null when the person already has MAX_STREAMS_PER_USER open. The result unsubscribes (idempotent). */
  subscribe(
    scope: { tenantId: string; userId: string; session?: string | undefined },
    send: Sub['send'],
    close: Sub['close'],
  ): (() => void) | null {
    let open = 0;
    for (const s of this.subs) if (s.tenantId === scope.tenantId && s.userId === scope.userId) open++;
    if (open >= MAX_STREAMS_PER_USER) return null;
    const sub: Sub = { tenantId: scope.tenantId, userId: scope.userId, session: scope.session, send, close, pending: new Map(), ids: 0, resync: false, timer: null };
    this.subs.add(sub);
    void this.connect();
    return () => {
      if (sub.timer) clearTimeout(sub.timer);
      this.subs.delete(sub);
    };
  }

  /** Ends every stream of a session (logout). */
  closeSession(session: string): void {
    for (const s of [...this.subs]) if (s.session === session) s.close();
  }

  /** Resolves once the LISTEN connection is up (tests; the endpoint does not wait). */
  ready(): Promise<void> {
    return this.connect();
  }

  get size(): number {
    return this.subs.size;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    for (const s of this.subs) {
      if (s.timer) clearTimeout(s.timer);
      s.close();
    }
    this.subs.clear();
    await this.client?.end().catch(() => undefined);
    this.client = null;
  }

  private connect(): Promise<void> {
    if (this.client || this.stopped) return Promise.resolve();
    this.connecting ??= (async () => {
      const client = new pg.Client({ connectionString: this.url, keepAlive: true });
      const lost = () => {
        if (this.client !== client) return;
        this.client = null;
        this.missed = true;
        void client.end().catch(() => undefined);
        this.later(3000);
      };
      client.on('error', (err) => {
        console.error('[live]', err.message);
        lost();
      });
      client.on('end', lost);
      client.on('notification', (m) => {
        if (m.channel !== 'zettra_change' || !m.payload) return;
        try {
          this.dispatch(JSON.parse(m.payload) as Change);
        } catch {
          /* not ours */
        }
      });
      try {
        await client.connect();
        await client.query('listen zettra_change');
        this.client = client;
        // Only now, with LISTEN back: whatever happened while it was down was missed.
        if (this.missed) {
          this.missed = false;
          for (const s of this.subs) this.queue(s, null);
        }
      } catch (err) {
        console.error('[live] listen failed:', (err as Error).message);
        this.missed = true;
        await client.end().catch(() => undefined);
        this.later(5000);
      }
    })().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private later(ms: number): void {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.connect();
    }, ms);
  }

  private dispatch(c: Change): void {
    for (const s of this.subs) if (reaches(c, s)) this.queue(s, c);
  }

  /** Adds a change (null: a resync) to a stream's window; the window is sent after flushMs. */
  private queue(s: Sub, c: Change | null): void {
    if (!c || c.r || !c.ids) s.resync = true;
    else if (!s.resync) {
      const key = `${c.k}|${c.ty ?? ''}`;
      const ev = s.pending.get(key) ?? { k: c.k, ty: c.ty, ids: [] };
      const known = new Set(ev.ids);
      for (const id of c.ids) if (!known.has(id)) {
        ev.ids.push(id);
        s.ids++;
      }
      s.pending.set(key, ev);
      if (s.ids > MAX_IDS) s.resync = true;
    }
    s.timer ??= setTimeout(() => this.flush(s), this.flushMs);
  }

  private flush(s: Sub): void {
    s.timer = null;
    const events: LiveEvent[] = s.resync ? [{ k: 'resync' }] : [...s.pending.values()];
    s.pending.clear();
    s.ids = 0;
    s.resync = false;
    if (events.length && this.subs.has(s)) s.send(events);
  }
}
