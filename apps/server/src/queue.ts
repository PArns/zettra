import { fromKysely, PgBoss } from 'pg-boss';
import { sql } from 'kysely';
import type pg from 'pg';
import type { Db, Tx } from './db/db.js';

export const PIPELINE_QUEUE = 'pipeline';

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

  constructor(connectionString: string) {
    this.boss = new PgBoss({ connectionString, schema: 'pgboss', max: 5 });
    this.boss.on('error', (err) => console.error('[queue]', err));
  }

  async start(db: Db): Promise<void> {
    await this.boss.start();
    await this.boss.createQueue(PIPELINE_QUEUE, {
      retryLimit: 3,
      retryDelay: 20,
      retryBackoff: true,
      expireInSeconds: 3600,
    }).catch((err: Error) => {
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
}
