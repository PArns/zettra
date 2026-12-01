import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import { uuidv7 } from 'uuidv7';
import type { DB } from './types.js';

export type Db = Kysely<DB>;
export type Tx = Transaction<DB>;

export function createDb(connectionString: string, max = 10): { db: Db; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString, max });
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  return { db, pool };
}

export const newId = (): string => uuidv7();

export function json(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/**
 * Runs `fn` inside a transaction scoped to one tenant. The transaction switches to the
 * unprivileged `zettra_app` role, so row-level security is enforced even for superusers
 * (invariant 9). Every read and write on tenant data must go through here.
 */
export async function withTenant<T>(db: Db, tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (tx) => {
    await sql`set local role zettra_app`.execute(tx);
    await sql`select set_config('app.tenant_id', ${tenantId}, true)`.execute(tx);
    return fn(tx);
  });
}

/** Postgres vector literal for pgvector / halfvec columns. */
export function vectorLiteral(values: number[]): string {
  return `[${values.map((v) => (Number.isFinite(v) ? v : 0)).join(',')}]`;
}
