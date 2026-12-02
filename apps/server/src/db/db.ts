import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import { uuidv7 } from 'uuidv7';
import type { DB } from './types.js';

export type Db = Kysely<DB>;
export type Tx = Transaction<DB>;

export function createDb(connectionString: string, max = 10): { db: Db; pool: pg.Pool } {
  // No JIT: our queries are short OLTP lookups, and per-row RLS subplans inflate cost estimates past
  // jit_above_cost — compiling then took 0.2–0.8 s for a 100-row card lookup (measured, §16l).
  const pool = new pg.Pool({ connectionString, max, options: '-c jit=off' });
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  return { db, pool };
}

export const newId = (): string => uuidv7();

export function json(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/** Work for no person (pipeline, maintenance, statistics): sees the whole tenant, personal nodes included. */
export const asSystem = (tenantId: string) => ({ tenantId, userId: '' });

/**
 * Runs `fn` inside a transaction scoped to one tenant. The transaction switches to the
 * unprivileged `zettra_app` role, so row-level security is enforced even for superusers
 * (invariant 9). Every read and write on tenant data must go through here.
 *
 * The scope is the acting person (an Actor): RLS then also hides other people's personal nodes
 * (migration 0028). A bare tenant id is deliberately not accepted — system work says so with
 * `asSystem(tenantId)`, so a request path cannot widen its view by accident.
 */
export async function withTenant<T>(db: Db, scope: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const { tenantId } = scope;
  const userId = scope.userId || '';
  return db.transaction().execute(async (tx) => {
    await sql`set local role zettra_app`.execute(tx);
    await sql`select set_config('app.tenant_id', ${tenantId}, true), set_config('app.user_id', ${userId}, true)`.execute(tx);
    return fn(tx);
  });
}

/** Postgres vector literal for pgvector / halfvec columns. */
export function vectorLiteral(values: number[]): string {
  return `[${values.map((v) => (Number.isFinite(v) ? v : 0)).join(',')}]`;
}
