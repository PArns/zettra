import { quotaLevel, quotaRoom, type QuotaUsage } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { withTenant, type Tx } from '../db/db.js';

/**
 * Per-user storage and document limits. Counting and the authoritative check are done by the
 * `node` trigger of migration 0021 (race-free: the counter row is locked by the update); this
 * module reads usage and turns the trigger's error into a typed breach. Limits come from the
 * person's group (services/groups.ts).
 */

export interface QuotaBreach {
  limit: 'bytes' | 'docs';
  used: number;
  adding: number;
  max: number;
}

/** The breach behind a `ZQ001`/`ZQ002` database error, else undefined. */
export function quotaError(err: unknown): QuotaBreach | undefined {
  const e = err as { code?: string; detail?: string } | null;
  if (!e || (e.code !== 'ZQ001' && e.code !== 'ZQ002')) return undefined;
  try {
    return JSON.parse(e.detail ?? '') as QuotaBreach;
  } catch {
    return { limit: e.code === 'ZQ001' ? 'bytes' : 'docs', used: 0, adding: 0, max: 0 };
  }
}

export async function usageInTx(tx: Tx, userId: string): Promise<QuotaUsage> {
  const r = await sql<{ used_bytes: string | null; used_docs: number | null; max_bytes: string | null; max_docs: number | null }>`
    select q.used_bytes, q.used_docs, l.max_bytes, l.max_docs
    from zettra_quota_limits(${userId}::uuid) l left join user_usage q on q.user_id = ${userId}::uuid`.execute(tx);
  const row = r.rows[0];
  return {
    usedBytes: Number(row?.used_bytes ?? 0),
    usedDocs: row?.used_docs ?? 0,
    maxBytes: row?.max_bytes == null ? null : Number(row.max_bytes),
    maxDocs: row?.max_docs ?? null,
  };
}

/** The signed-in person's usage and limits, with the warning level per limit. */
export async function accountUsage(ctx: AppContext, actor: Actor) {
  const u = actor.userId ? await withTenant(ctx.db, actor.tenantId, (tx) => usageInTx(tx, actor.userId)) : { usedBytes: 0, usedDocs: 0, maxBytes: null, maxDocs: null };
  return { ...u, levels: { bytes: quotaLevel(u.usedBytes, u.maxBytes), docs: quotaLevel(u.usedDocs, u.maxDocs) } };
}

/**
 * Pre-check for bulk ingress (archives, mail attachments): how much is left for the actor. Not
 * authoritative (the trigger is), it keeps a ZIP from being unpacked into rejected writes.
 */
export async function roomFor(ctx: AppContext, actor: Actor): Promise<{ bytes: number | null; docs: number | null }> {
  if (!actor.userId) return { bytes: null, docs: null };
  return quotaRoom(await withTenant(ctx.db, actor.tenantId, (tx) => usageInTx(tx, actor.userId)));
}
