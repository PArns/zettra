import { memoryKey, questionTerms, reciprocalRankFusion, type MemoryKind } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { json, newId, vectorLiteral, withTenant, type Tx } from '../db/db.js';

/**
 * Zia's memory (design doc §16g): short statements about the user's life, indexed for recall.
 *
 * - Origins: `user` (explicit "merk dir …", confirmed), `zia` (proposed in an answer) and `agent`
 *   (MCP) — the last two are unreviewed (invariants 2, 13) until the user confirms them.
 * - One row per meaning (`key` = normalised words): saying it again strengthens it instead of
 *   duplicating; a forgotten memory is kept as `rejected` so Zia never re-learns it (invariant 4).
 * - Recall fuses full text, trigram and (when configured) embeddings, then ranks by relevance,
 *   review state, pin and recent use — within a small budget, so the prompt stays cheap.
 */

export interface Memory {
  id: string;
  kind: string;
  text: string;
  origin: string;
  review: string;
  pinned: boolean;
  confidence: number;
  subjectId: string | null;
  useCount: number;
  lastUsedAt: Date | null;
  createdAt: Date;
}

type Row = {
  id: string;
  kind: string;
  text: string;
  origin: string;
  review: string;
  pinned: boolean;
  confidence: number;
  subject_id: string | null;
  use_count: number;
  last_used_at: Date | null;
  created_at: Date;
};
const toMemory = (r: Row): Memory => ({
  id: r.id,
  kind: r.kind,
  text: r.text,
  origin: r.origin,
  review: r.review,
  pinned: r.pinned,
  confidence: r.confidence,
  subjectId: r.subject_id,
  useCount: r.use_count,
  lastUsedAt: r.last_used_at,
  createdAt: r.created_at,
});
const COLUMNS = ['id', 'kind', 'text', 'origin', 'review', 'pinned', 'confidence', 'subject_id', 'use_count', 'last_used_at', 'created_at'] as const;

/** Visible to this actor: shared memories and their own. */
const visibleTo = (actor: Actor) => sql<boolean>`(user_id is null or user_id = ${actor.userId || null})`;

async function embedOne(ctx: AppContext, text: string): Promise<string | null> {
  if (!ctx.router.available('embed')) return null;
  try {
    const [v] = await ctx.router.embed([text], { purpose: 'memory', policy: 'local_only' });
    return v ? vectorLiteral(v) : null;
  } catch {
    return null;
  }
}

export type RememberResult = { status: 'created' | 'strengthened' | 'confirmed' | 'suppressed'; memory?: Memory };

/**
 * Stores a memory. The same meaning again strengthens it (and a user statement confirms a memory
 * Zia only guessed); a meaning the user told Zia to forget is never stored again by Zia or agents.
 */
export async function remember(
  ctx: AppContext,
  actor: Actor,
  input: { text: string; kind: MemoryKind; origin: 'user' | 'zia' | 'agent'; subjectId?: string | null; personal?: boolean; evidence?: unknown },
): Promise<RememberResult> {
  const text = input.text.replace(/\s+/g, ' ').trim().slice(0, 500);
  const key = memoryKey(text);
  if (key.length < 3) return { status: 'suppressed' };
  const embedding = await embedOne(ctx, text);
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const existing = await tx.selectFrom('zia_memory').select([...COLUMNS]).where('key', '=', key).executeTakeFirst();
    if (existing) {
      if (existing.review === 'rejected' && input.origin !== 'user') return { status: 'suppressed' };
      const confirm = input.origin === 'user';
      const r = await tx
        .updateTable('zia_memory')
        .set({
          ...(confirm ? { review: 'confirmed', origin: 'user', confidence: 1, text } : { confidence: sql`least(1, confidence + 0.1)` }),
          updated_at: new Date(),
        })
        .where('id', '=', existing.id)
        .returning([...COLUMNS])
        .executeTakeFirstOrThrow();
      return { status: confirm && existing.review !== 'confirmed' ? 'confirmed' : 'strengthened', memory: toMemory(r) };
    }
    const r = await tx
      .insertInto('zia_memory')
      .values({
        id: newId(),
        tenant_id: actor.tenantId,
        user_id: input.personal ? actor.userId || null : null,
        kind: input.kind,
        text,
        key,
        subject_id: input.subjectId ?? null,
        origin: input.origin,
        review: input.origin === 'user' ? 'confirmed' : 'unreviewed',
        confidence: input.origin === 'user' ? 1 : 0.6,
        evidence: json(input.evidence ? [input.evidence] : []),
        embedding,
      })
      .returning([...COLUMNS])
      .executeTakeFirstOrThrow();
    return { status: 'created', memory: toMemory(r) };
  });
}

/**
 * The memories that matter for a question: relevant ones (full text + trigram + vector, fused)
 * plus pinned ones, best first, within `budget` characters. Rejected memories never come back.
 */
export async function recall(ctx: AppContext, actor: Actor, query: string, opts: { limit?: number; budget?: number; subjectId?: string } = {}): Promise<Memory[]> {
  const limit = opts.limit ?? 8;
  const budget = opts.budget ?? 1500;
  // Key terms joined with OR — a question rarely repeats a memory's exact words.
  const terms = questionTerms(query);
  const q = terms.length ? terms.join(' or ') : query.trim();
  const vector = query.trim() ? await embedOne(ctx, query.trim()) : null;
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const base = (tx: Tx) => tx.selectFrom('zia_memory').select([...COLUMNS]).where('review', '<>', 'rejected').where(visibleTo(actor));
    const lists: Record<string, Array<{ id: string }>> = {};
    if (q) {
      lists.fts = await base(tx)
        .where(sql<boolean>`tsv @@ (websearch_to_tsquery('german', ${q}) || websearch_to_tsquery('simple', ${q}))`)
        .orderBy(sql`ts_rank_cd(tsv, websearch_to_tsquery('german', ${q}) || websearch_to_tsquery('simple', ${q}))`, 'desc')
        .limit(20)
        .execute();
      lists.trgm = await base(tx).where(sql<boolean>`${query.trim()} <% text`).orderBy(sql`word_similarity(${query.trim()}, text)`, 'desc').limit(20).execute();
      if (vector) lists.vector = await base(tx).where('embedding', 'is not', null).orderBy(sql`embedding <=> ${vector}::halfvec`).limit(20).execute();
    }
    if (opts.subjectId) lists.subject = await base(tx).where('subject_id', '=', opts.subjectId).limit(20).execute();
    const pinned = await base(tx).where('pinned', '=', true).limit(10).execute();
    const all = new Map<string, Row>();
    for (const l of [...Object.values(lists), pinned]) for (const r of l as Row[]) all.set(r.id, r);
    const fused = reciprocalRankFusion(Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, v.map((r) => ({ id: r.id }))])));
    const score = (r: Row) => {
      const rel = fused.find((f) => f.id === r.id)?.score ?? 0;
      return rel + (r.pinned ? 0.05 : 0) + (r.review === 'confirmed' ? 0.02 : 0) + Math.min(r.use_count, 20) * 0.0005;
    };
    const ranked = [...all.values()].sort((a, b) => score(b) - score(a));
    const out: Memory[] = [];
    let used = 0;
    for (const r of ranked) {
      if (out.length >= limit || used + r.text.length > budget) continue;
      out.push(toMemory(r));
      used += r.text.length;
    }
    if (out.length) {
      await tx
        .updateTable('zia_memory')
        .set({ use_count: sql`use_count + 1`, last_used_at: new Date() })
        .where('id', 'in', out.map((m) => m.id))
        .execute();
    }
    return out;
  });
}

/** "Vergiss …": the best-matching memory becomes rejected (kept, so it is never re-learned). */
export async function forgetByText(ctx: AppContext, actor: Actor, text: string): Promise<Memory | undefined> {
  const [best] = await recall(ctx, actor, text, { limit: 1 });
  if (!best) return undefined;
  await setReview(ctx, actor, best.id, 'rejected');
  return { ...best, review: 'rejected' };
}

export async function setReview(ctx: AppContext, actor: Actor, id: string, review: 'confirmed' | 'rejected'): Promise<boolean> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const r = await tx
      .updateTable('zia_memory')
      .set({ review, pinned: review === 'rejected' ? false : sql`pinned`, ...(review === 'confirmed' ? { confidence: 1 } : {}), updated_at: new Date() })
      .where('id', '=', id)
      .where(visibleTo(actor))
      .executeTakeFirst();
    if (Number(r.numUpdatedRows) !== 1) return false;
    await tx
      .insertInto('feedback')
      .values({ id: newId(), tenant_id: actor.tenantId, user_id: actor.userId || null, target_type: 'memory', target_id: id, verdict: review === 'confirmed' ? 'correct' : 'wrong' })
      .execute();
    return true;
  });
}

/** The user edits a memory: their wording, confirmed. */
export async function updateMemory(ctx: AppContext, actor: Actor, id: string, patch: { text?: string; kind?: MemoryKind; pinned?: boolean }): Promise<Memory | undefined> {
  const embedding = patch.text ? await embedOne(ctx, patch.text) : undefined;
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const r = await tx
      .updateTable('zia_memory')
      .set({
        ...(patch.text ? { text: patch.text.trim().slice(0, 500), key: memoryKey(patch.text), review: 'confirmed', origin: 'user', confidence: 1, embedding: embedding ?? null } : {}),
        ...(patch.kind ? { kind: patch.kind } : {}),
        ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .where(visibleTo(actor))
      .returning([...COLUMNS])
      .executeTakeFirst();
    return r ? toMemory(r) : undefined;
  });
}

/** Everything Zia remembers (for the memory page), newest first; rejected only on request. */
export async function listMemories(ctx: AppContext, actor: Actor, opts: { includeForgotten?: boolean; review?: 'unreviewed' | 'confirmed' } = {}): Promise<Memory[]> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    let q = tx.selectFrom('zia_memory').select([...COLUMNS]).where(visibleTo(actor)).orderBy('pinned', 'desc').orderBy('updated_at', 'desc').limit(500);
    if (!opts.includeForgotten) q = q.where('review', '<>', 'rejected');
    if (opts.review) q = q.where('review', '=', opts.review);
    return (await q.execute()).map(toMemory);
  });
}
