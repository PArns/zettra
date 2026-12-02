import pg from 'pg';

/**
 * Live channel (design §10.1): Postgres triggers (migration 0032) NOTIFY `zettra_change` with ids
 * and kinds of a changed node, edge or board place; one LISTEN connection per API process fans
 * them out to the open /api/events streams. Content never travels here — the client refetches
 * through the normal, RLS-checked API.
 */

/** What a stream receives: a change, or `resync` after the channel was down (refetch everything). */
export type LiveEvent = { k: 'node' | 'edge' | 'board'; ids: string[]; ty: string | null } | { k: 'resync' };

interface Change {
  t: string;
  k: 'node' | 'edge' | 'board';
  ids: string[];
  ty: string | null;
  /** Owner of a personal change: only that person may hear of it. */
  o: string | null;
}

interface Sub {
  tenantId: string;
  userId: string;
  send: (e: LiveEvent) => void;
  close: () => void;
}

/** Streams one person may hold open at a time (tabs, devices). */
export const MAX_STREAMS_PER_USER = 8;

/** Whether a change may reach `sub`: same tenant, and shared or the person's own (as RLS on node, 0028). */
export function reaches(c: Pick<Change, 't' | 'o'>, sub: Pick<Sub, 'tenantId' | 'userId'>): boolean {
  return c.t === sub.tenantId && (c.o === null || !sub.userId || c.o === sub.userId);
}

export class LiveHub {
  private client: pg.Client | null = null;
  private connecting: Promise<void> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private readonly subs = new Set<Sub>();

  constructor(private readonly url: string) {}

  /** Registers a stream; null when the person already has MAX_STREAMS_PER_USER open. The result unsubscribes (idempotent). */
  subscribe(scope: { tenantId: string; userId: string }, send: Sub['send'], close: Sub['close']): (() => void) | null {
    const key = `${scope.tenantId}/${scope.userId}`;
    if ([...this.subs].filter((s) => `${s.tenantId}/${s.userId}` === key).length >= MAX_STREAMS_PER_USER) return null;
    const sub: Sub = { tenantId: scope.tenantId, userId: scope.userId, send, close };
    this.subs.add(sub);
    void this.connect();
    return () => {
      this.subs.delete(sub);
    };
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
    for (const s of this.subs) s.close();
    this.subs.clear();
    await this.client?.end().catch(() => undefined);
    this.client = null;
  }

  private connect(): Promise<void> {
    if (this.client || this.stopped) return Promise.resolve();
    this.connecting ??= (async () => {
      const client = new pg.Client({ connectionString: this.url });
      const lost = () => {
        if (this.client !== client) return;
        this.client = null;
        void client.end().catch(() => undefined);
        if (!this.stopped) this.retry = setTimeout(() => void this.connect().then(() => this.broadcast({ k: 'resync' })), 3000);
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
      } catch (err) {
        console.error('[live] listen failed:', (err as Error).message);
        await client.end().catch(() => undefined);
        if (!this.stopped) this.retry = setTimeout(() => void this.connect(), 5000);
      }
    })().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private dispatch(c: Change): void {
    const e: LiveEvent = { k: c.k, ids: c.ids, ty: c.ty };
    for (const s of this.subs) if (reaches(c, s)) s.send(e);
  }

  private broadcast(e: LiveEvent): void {
    for (const s of this.subs) s.send(e);
  }
}
