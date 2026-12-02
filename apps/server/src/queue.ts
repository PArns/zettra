import { fromKysely, PgBoss } from 'pg-boss';
import { sql } from 'kysely';
import type pg from 'pg';
import type { Db, Tx } from './db/db.js';

export const PIPELINE_QUEUE = 'pipeline';
/** A node's title changed: re-index the pages that mention it (one job per node at a time). */
export const MENTIONERS_QUEUE = 'mentioners';
/** "Passende Einträge finden": scan entries for a tag's description (one job per tag at a time). */
export const TAG_SCAN_QUEUE = 'tag-scan';

export interface TagScanJob {
  tenantId: string;
  /** The person who asked: the scan sees what they see. */
  userId: string;
  spaceId: string;
  tagId: string;
}

/** Seconds between pipeline runs triggered by page saves of the same node. */
export const PAGE_INDEX_DEBOUNCE_S = 10;

export interface PipelineJob {
  tenantId: string;
  nodeId: string;
  force?: boolean;
}

/**
 * Postgres-backed job queue (pg-boss). Jobs are enqueued inside the same transaction as the data
 * they refer to, so a node never exists without its pipeline job and vice versa.
 */
export class JobQueue {
  readonly boss: PgBoss;
  /**
   * The started queue of this process, for code deep inside a transaction that has no context at
   * hand (machine renames in cases / pipeline). shortcut: one queue per process; pass the queue
   * explicitly if that ever changes.
   */
  static current: JobQueue | undefined;

  constructor(connectionString: string) {
    this.boss = new PgBoss({ connectionString, schema: 'pgboss', max: 5 });
    this.boss.on('error', (err) => console.error('[queue]', err));
  }

  async start(db: Db): Promise<void> {
    await this.boss.start();
    JobQueue.current = this;
    await this.boss.createQueue(PIPELINE_QUEUE, {
      retryLimit: 3,
      retryDelay: 20,
      retryBackoff: true,
      expireInSeconds: 3600,
    }).catch((err: Error) => {
      if (!/exists/i.test(err.message)) throw err;
    });
    await this.boss.createQueue(MENTIONERS_QUEUE, { retryLimit: 3, retryDelay: 30, expireInSeconds: 600 }).catch((err: Error) => {
      if (!/exists/i.test(err.message)) throw err;
    });
    await this.boss.createQueue(TAG_SCAN_QUEUE, { retryLimit: 1, expireInSeconds: 900 }).catch((err: Error) => {
      if (!/exists/i.test(err.message)) throw err;
    });
    await this.boss.createQueue('sync', { retryLimit: 1, expireInSeconds: 1800 }).catch((err: Error) => {
      if (!/exists/i.test(err.message)) throw err;
    });
    // Tenant transactions run as `zettra_app`; let that role enqueue jobs.
    await sql`grant usage on schema pgboss to zettra_app`.execute(db);
    await sql`grant select, insert, update on all tables in schema pgboss to zettra_app`.execute(db);
    await sql`grant usage, select on all sequences in schema pgboss to zettra_app`.execute(db);
    await sql`grant execute on all functions in schema pgboss to zettra_app`.execute(db);
  }

  /** Installs or migrates the pg-boss schema over another (admin) connection, then lets go. */
  static async install(pool: pg.Pool): Promise<void> {
    const boss = new PgBoss({ db: { executeSql: (text: string, values?: unknown[]) => pool.query(text, values) }, schema: 'pgboss', supervise: false, schedule: false });
    boss.on('error', (err) => console.error('[queue]', err));
    await boss.start();
    await boss.stop({ graceful: false, close: false });
  }

  async stop(): Promise<void> {
    await this.boss.stop({ graceful: true, timeout: 10_000 }).catch(() => {});
  }

  async enqueuePipeline(tx: Tx, job: PipelineJob): Promise<void> {
    await this.boss.send(PIPELINE_QUEUE, job, { db: fromKysely(tx) });
  }

  /** After a page edit: at most one pipeline run per node per slot, so autosave does not flood it. */
  async enqueuePageIndex(tx: Tx, job: PipelineJob): Promise<void> {
    await this.boss.sendDebounced(PIPELINE_QUEUE, job, { db: fromKysely(tx) }, PAGE_INDEX_DEBOUNCE_S, `page:${job.nodeId}`);
  }

  /**
   * A title changed: one `mentioners` job per node per slot, however often it is renamed. With `tx`
   * it is part of that transaction (machine renames); without, it is sent after the commit.
   */
  async enqueueTagScan(job: TagScanJob): Promise<void> {
    await this.boss.send(TAG_SCAN_QUEUE, job, { singletonKey: `tag-scan:${job.tagId}` });
  }

  async enqueueMentioners(job: PipelineJob, tx?: Tx): Promise<void> {
    await this.boss.sendDebounced(MENTIONERS_QUEUE, job, tx ? { db: fromKysely(tx) } : {}, PAGE_INDEX_DEBOUNCE_S, `mentioners:${job.nodeId}`);
  }
}
