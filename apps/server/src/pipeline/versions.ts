import { diffFacts, diffSentences, VERSIONED_KEYS, type FactChange } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor } from '../context.js';
import { json, newId, type Tx } from '../db/db.js';

type Facts = Record<string, string | number | null>;

async function factsOf(tx: Tx, nodeId: string): Promise<Facts> {
  const rows = await tx
    .selectFrom('node_field')
    .select(['key', 'value_text', 'value_num', 'value_date'])
    .where('node_id', '=', nodeId)
    .where('key', 'in', [...VERSIONED_KEYS])
    .where('review', '<>', 'rejected')
    .orderBy('confidence', 'desc')
    .execute();
  const out: Facts = {};
  for (const r of rows) {
    if (r.key in out) continue;
    out[r.key] = r.value_num !== null ? Number(r.value_num) : r.value_date ? new Date(r.value_date).toISOString().slice(0, 10) : r.value_text;
  }
  return out;
}

const textOf = async (tx: Tx, nodeId: string) =>
  (await sql<{ t: string | null }>`select string_agg(text, ' ' order by ord) as t from chunk where node_id = ${nodeId}`.execute(tx)).rows[0]?.t ?? '';

/**
 * Version diff (design doc §18 #6): a document that shares a reference number with an older one
 * (contract, policy, terms) is compared with it. Changed facts — price, notice period, term — and
 * added/removed sentences become the evidence of a `follows_up` edge (newer → older), so the user
 * sees what a new letter actually changes. Machine output: unreviewed, a rejected edge stays out.
 */
export async function linkVersions(tx: Tx, actor: Actor, nodeId: string): Promise<number> {
  const me = await tx.selectFrom('node').select(['occurred_at', 'created_at', 'type']).where('id', '=', nodeId).executeTakeFirst();
  if (!me || me.type !== 'document') return 0;
  // Older documents linked by a shared reference number (either direction). The contract or policy
  // itself is the better "previous version" than an invoice that merely quotes its number.
  const older = (
    await sql<{ id: string }>`
      select o.id from edge e
      join node o on o.id = case when e.src = ${nodeId} then e.dst else e.src end
      left join node_field dt on dt.node_id = o.id and dt.key = 'doc_type' and dt.review <> 'rejected'
      where (e.src = ${nodeId} or e.dst = ${nodeId}) and e.kind = 'related' and e.review <> 'rejected'
        and o.type = 'document' and o.deleted_at is null
        and coalesce(o.occurred_at, o.created_at) < coalesce(${me.occurred_at ?? me.created_at}::timestamptz, now())
      order by (dt.value_text in ('contract', 'policy')) desc nulls last, (dt.value_text = 'invoice') asc nulls first,
               coalesce(o.occurred_at, o.created_at) desc
      limit 3`.execute(tx)
  ).rows;
  if (!older.length) return 0;
  const mine = await factsOf(tx, nodeId);
  const myText = await textOf(tx, nodeId);
  let linked = 0;
  for (const o of older) {
    const changes: FactChange[] = diffFacts(await factsOf(tx, o.id), mine);
    const text = diffSentences(await textOf(tx, o.id), myText, 8);
    // Only a real new version: changed facts, or a mostly shared text (new terms) with differences.
    // Two different letters that merely share a number (claim report, settlement) are not versions.
    if (!changes.length && !(text.overlap >= 0.5 && text.added.length > 0)) continue;
    const existing = await tx.selectFrom('edge').select(['id', 'review']).where('src', '=', nodeId).where('dst', '=', o.id).where('kind', '=', 'follows_up').executeTakeFirst();
    if (existing?.review === 'rejected' || existing?.review === 'confirmed' || existing?.review === 'corrected') continue;
    // A sentence diff only means something between two versions of the same text.
    const textual = text.overlap >= 0.5;
    const evidence = [{ reason: 'newer version', changes, added: textual ? text.added : [], removed: textual ? text.removed : [], overlap: Math.round(text.overlap * 100) / 100 }];
    if (existing) await tx.updateTable('edge').set({ evidence: json(evidence), updated_at: new Date() }).where('id', '=', existing.id).execute();
    else
      await tx
        .insertInto('edge')
        .values({ id: newId(), tenant_id: actor.tenantId, src: nodeId, dst: o.id, kind: 'follows_up', origin: 'heuristic', confidence: changes.length ? 0.8 : 0.6, review: 'unreviewed', evidence: json(evidence), extraction_id: null })
        .execute();
    linked++;
    // Only one previous version: drop stale machine links to others (user decisions stay).
    await tx
      .deleteFrom('edge')
      .where('src', '=', nodeId)
      .where('kind', '=', 'follows_up')
      .where('dst', '<>', o.id)
      .where('origin', '=', 'heuristic')
      .where('review', '=', 'unreviewed')
      .execute();
    break; // the best older version is the one that matters
  }
  return linked;
}
