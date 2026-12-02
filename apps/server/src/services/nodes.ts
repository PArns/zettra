import { isSingleValuedSlot } from '@zettra/core';
import { NOT_CONNECTIONS } from './node-meta.js';
import { can } from './groups.js';
import { reindexMentioners } from './pages.js';
import { actionSuggestions, reviewActionWhere } from '../pipeline/meeting-actions.js';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant, type Tx } from '../db/db.js';

export async function listNodes(
  ctx: AppContext,
  actor: Actor,
  opts: { types?: string[]; limit?: number; before?: string; status?: string; mailClass?: string; security?: string; includeSpam?: boolean },
) {
  return withTenant(ctx.db, actor, async (tx) => {
    let q = tx
      .selectFrom('node')
      .select(['id', 'type', 'title', 'summary', 'status', 'error', 'occurred_at', 'created_at', 'content_kind', 'source', 'original_name', 'security', 'mail_class'])
      // The case (Vorgang) a row belongs to, for a chip in lists.
      .select(
        sql<{ id: string; title: string | null } | null>`(select json_build_object('id', c.id, 'title', c.title) from edge e join node c on c.id = e.dst and c.type = 'case' and c.deleted_at is null
           where e.src = node.id and e.kind = 'in_case' and e.review <> 'rejected' order by e.created_at limit 1)`.as('case'),
      )
      .where('deleted_at', 'is', null)
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(Math.min(opts.limit ?? 50, 200));
    if (opts.types?.length) q = q.where('type', 'in', opts.types);
    if (opts.status) q = q.where('status', '=', opts.status);
    if (opts.security) q = q.where('security', '=', opts.security);
    if (opts.mailClass) q = q.where('mail_class', '=', opts.mailClass);
    else if (!opts.includeSpam) q = q.where(sql<boolean>`mail_class is distinct from 'spam'`);
    if (opts.before) q = q.where('created_at', '<', new Date(opts.before));
    return q.execute();
  });
}

export async function getNode(ctx: AppContext, actor: Actor, id: string) {
  return withTenant(ctx.db, actor, async (tx) => {
    const node = await tx.selectFrom('node').selectAll().where('id', '=', id).where('deleted_at', 'is', null).executeTakeFirst();
    if (!node) return undefined;

    const fields = await tx
      .selectFrom('node_field')
      .select(['id', 'key', 'value_text', 'value_num', 'value_date', 'value_node', 'value_bool', 'origin', 'confidence', 'review', 'evidence', 'updated_at'])
      .where('node_id', '=', id)
      .orderBy('key')
      .execute();

    // What a chip for the other end needs: its kind, security state and whether a thumbnail exists.
    const otherMeta = sql`n.content_kind as other_kind, n.security as other_security,
      coalesce(n.blob_sha256 is not null and n.security = 'clean'
       and (n.content_kind in ('pdf', 'image', 'scan') or n.mime like 'image/%' or n.mime = 'application/pdf'), false) as other_thumb`;
    const edges = await sql<{
      id: string;
      kind: string;
      direction: 'out' | 'in';
      origin: string;
      confidence: number;
      review: string;
      evidence: unknown;
      other_id: string;
      other_type: string;
      other_title: string | null;
      other_kind: string | null;
      other_security: string | null;
      other_thumb: boolean;
    }>`
      select e.id, e.kind, 'out' as direction, e.origin, e.confidence, e.review, e.evidence,
             n.id as other_id, n.type as other_type, n.title as other_title, ${otherMeta}
      from edge e join node n on n.id = e.dst and n.deleted_at is null
      where e.src = ${id}
      union all
      select e.id, e.kind, 'in' as direction, e.origin, e.confidence, e.review, e.evidence,
             n.id as other_id, n.type as other_type, n.title as other_title, ${otherMeta}
      from edge e join node n on n.id = e.src and n.deleted_at is null
      where e.dst = ${id}
      order by kind, other_title
      limit 500`.execute(tx);

    const extractions = await tx
      .selectFrom('extraction')
      .select(['id', 'step', 'step_version', 'input_hash', 'model', 'status', 'error', 'started_at', 'finished_at', 'output'])
      .where('node_id', '=', id)
      .orderBy('started_at', 'desc')
      .execute();

    const chunkStats = await tx
      .selectFrom('chunk')
      .select([sql<number>`count(*)::int`.as('count'), sql<number>`count(embedding)::int`.as('embedded')])
      .where('node_id', '=', id)
      .executeTakeFirstOrThrow();

    // The readable text = the newest successful text-producing extraction.
    const textSource = extractions.find((x) => x.status === 'succeeded' && Array.isArray(x.output?.pages));
    const pages = (textSource?.output?.pages ?? []) as Array<{ page?: number; text: string }>;

    return {
      node,
      fields,
      edges: edges.rows,
      // Same count as search cards and the palette (node-meta): active links to other entries.
      connections: edges.rows.filter((e) => e.review !== 'rejected' && !NOT_CONNECTIONS.includes(e.kind)).length,
      pages,
      chunks: chunkStats,
      extractions: extractions.map((x) => ({
        ...x,
        // Keep the debug payload light; page texts are returned separately.
        output: x.output?.pages ? { ...x.output, pages: `[${(x.output.pages as unknown[]).length} pages]` } : x.output,
      })),
    };
  });
}

export async function updateNode(
  ctx: AppContext,
  actor: Actor,
  id: string,
  patch: { title?: string; summary?: string; occurredAt?: string | null },
) {
  const ok = await withTenant(ctx.db, actor, async (tx) => {
    const node = await tx.selectFrom('node').select(['title', 'summary', 'occurred_at', 'props']).where('id', '=', id).executeTakeFirst();
    if (!node) return false;
    const props = { ...(node.props ?? {}) } as Record<string, unknown>;
    // Mark user-owned attributes so pipeline re-runs never overwrite them (invariant 5).
    if (patch.title !== undefined) props.titleSource = 'user';
    if (patch.summary !== undefined) props.summarySource = 'user';
    if (patch.occurredAt !== undefined) props.dateSource = 'user';
    await tx
      .updateTable('node')
      .set({
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
        ...(patch.occurredAt !== undefined ? { occurred_at: patch.occurredAt } : {}),
        props: json(props),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    await recordFeedback(tx, actor, 'node', id, 'partial', { title: node.title, summary: node.summary }, patch);
    return { renamed: patch.title !== undefined && patch.title !== node.title };
  });
  if (!ok) return false;
  if (ok.renamed) await reindexMentioners(ctx, actor.tenantId, id);
  return true;
}

/**
 * Moves a node to the trash (soft delete: the original stays, invariant 1) together with what
 * only exists because of it: its attachments (and theirs), the open machine tasks derived from it,
 * and the open to-dos of a note or meeting (written in it, or accepted from its recording). Tasks the
 * user created elsewhere and only linked to it stay. Everything gets the same `deleted_at`, so `restoreNode` brings back exactly this batch.
 */
/** Parts that go to the trash with their node: attachments and a meeting note's recording. */
const PART_EDGES = ['attachment_of', 'transcript_of'];

export async function deleteNode(ctx: AppContext, actor: Actor, id: string) {
  return withTenant(ctx.db, actor, async (tx) => {
    const at = new Date();
    const r = await tx.updateTable('node').set({ deleted_at: at }).where('id', '=', id).where('deleted_at', 'is', null).executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) return false;
    // A voiceprint is biometric data: it goes with the person for good (undo does not bring it back).
    await tx.deleteFrom('voiceprint').where('person_id', '=', id).execute();
    await sql`
      with recursive parts as (
        select e.src as id, 1 as depth from edge e where e.dst = ${id} and e.kind = any(${PART_EDGES}::text[])
        union
        select e.src, p.depth + 1 from edge e join parts p on e.dst = p.id where e.kind = any(${PART_EDGES}::text[]) and p.depth < 5
      )
      update node set deleted_at = ${at} where deleted_at is null and (
        id in (select id from parts)
        or (type = 'task' and coalesce((props->>'done')::boolean, false) = false
            and ((source = 'action' and coalesce((props->>'userEdited')::boolean, false) = false) or source in ('note', 'meeting'))
            and id in (select e.src from edge e where e.kind = 'due_for' and (e.dst = ${id} or e.dst in (select id from parts))))
      )`.execute(tx);
    return true;
  });
}

/** Undo a delete: restores the node and everything that went to the trash with it. */
export async function restoreNode(ctx: AppContext, actor: Actor, id: string) {
  return withTenant(ctx.db, actor, async (tx) => {
    const n = await tx.selectFrom('node').select('deleted_at').where('id', '=', id).executeTakeFirst();
    if (!n?.deleted_at) return false;
    await tx.updateTable('node').set({ deleted_at: null }).where('deleted_at', '=', n.deleted_at).execute();
    return true;
  });
}

async function recordFeedback(
  tx: Tx,
  actor: Actor,
  targetType: string,
  targetId: string,
  verdict: 'correct' | 'wrong' | 'partial',
  previous: unknown,
  correction: unknown,
  note?: string,
) {
  await tx
    .insertInto('feedback')
    .values({
      id: newId(),
      tenant_id: actor.tenantId,
      user_id: actor.userId,
      target_type: targetType,
      target_id: targetId,
      verdict,
      previous: json(previous),
      correction: correction === undefined ? null : json(correction),
      note: note ?? null,
    })
    .execute();
}

export type EdgeVerdict = 'confirmed' | 'rejected';

/**
 * Review an edge. Rejected edges stay stored (negative signal) but leave the active graph. The same
 * verdict twice is one decision (no second feedback row). An agent never decides (invariant 13): its
 * verdict on an open suggestion is only noted in the evidence as its opinion — review state, feedback
 * and learning are untouched, the user decides in Prüfen; decided or user-made connections are refused.
 */
export async function reviewEdge(ctx: AppContext, actor: Actor, edgeId: string, verdict: EdgeVerdict, note?: string, by: 'user' | 'agent' = 'user'): Promise<boolean | 'decided' | 'noted'> {
  return withTenant(ctx.db, actor, async (tx) => {
    const edge = await tx.selectFrom('edge').selectAll().where('id', '=', edgeId).executeTakeFirst();
    if (!edge) return false;
    if (by === 'agent') {
      if (edge.origin === 'user' || edge.review !== 'unreviewed') return 'decided';
      const evidence = Array.isArray(edge.evidence) ? edge.evidence : [];
      await tx.updateTable('edge').set({ evidence: json([...evidence, { agent: 'mcp-agent', opinion: verdict, ...(note ? { note } : {}) }]) }).where('id', '=', edgeId).execute();
      return 'noted';
    }
    if (edge.review === verdict) return true;
    await tx.updateTable('edge').set({ review: verdict, updated_at: new Date() }).where('id', '=', edgeId).execute();
    await recordFeedback(
      tx,
      actor,
      'edge',
      edgeId,
      verdict === 'confirmed' ? 'correct' : 'wrong',
      { kind: edge.kind, src: edge.src, dst: edge.dst, origin: edge.origin, confidence: edge.confidence, review: edge.review },
      undefined,
      note,
    );
    return true;
  });
}

/** Review a field; `corrected` stores the user's value and keeps the wrong one in feedback. */
export async function reviewField(
  ctx: AppContext,
  actor: Actor,
  fieldId: string,
  verdict: 'confirmed' | 'rejected' | 'corrected',
  value?: { text?: string; num?: number; date?: string },
) {
  return withTenant(ctx.db, actor, async (tx) => {
    const field = await tx.selectFrom('node_field').selectAll().where('id', '=', fieldId).executeTakeFirst();
    if (!field) return false;
    const previous = { key: field.key, text: field.value_text, num: field.value_num, date: field.value_date, origin: field.origin, confidence: field.confidence };
    if (verdict === 'corrected') {
      const v = value ?? {};
      const count = Number(v.text !== undefined) + Number(v.num !== undefined) + Number(v.date !== undefined);
      if (count !== 1) throw new Error('a correction needs exactly one of text, num, date');
      // Multi-valued slots (IBANs …) accept new values beside the user's: keep the wrong machine value
      // as rejected so a re-run or an agent does not bring it back (invariant 4). Single-valued slots
      // are already closed by the user's value (planMerge).
      if (!isSingleValuedSlot(field.key) && field.origin !== 'user' && field.review !== 'corrected') {
        // Marked as superseded, so the precision curve counts this correction once (as corrected).
        const { id: _id, created_at: _c, updated_at: _u, evidence: _e, value_num, ...copy } = field;
        await tx
          .insertInto('node_field')
          .values({ ...copy, value_num: value_num === null ? null : Number(value_num), id: newId(), review: 'rejected', evidence: json([{ superseded: 'correction', by: fieldId }]) })
          .execute();
      }
      await tx
        .updateTable('node_field')
        .set({
          value_text: v.text ?? null,
          value_num: v.num ?? null,
          value_date: v.date ?? null,
          value_node: null,
          value_bool: null,
          review: 'corrected',
          origin: 'user',
          confidence: 1,
          updated_at: new Date(),
        })
        .where('id', '=', fieldId)
        .execute();
    } else {
      if (field.review === verdict) return true; // the same verdict again is not a new decision
      await tx.updateTable('node_field').set({ review: verdict, updated_at: new Date() }).where('id', '=', fieldId).execute();
    }
    await recordFeedback(tx, actor, 'node_field', fieldId, verdict === 'confirmed' ? 'correct' : 'wrong', previous, value);
    return true;
  });
}

/**
 * Manual link created by the user — confirmed by definition. `created` is false when the link
 * existed already (a suggestion it confirms, or a link drawn before): then there is nothing to undo.
 */
export async function addEdge(ctx: AppContext, actor: Actor, src: string, dst: string, kind: string): Promise<{ id: string; created: boolean }> {
  if (src === dst) throw new Error('cannot link a node to itself');
  return withTenant(ctx.db, actor, async (tx) => {
    const row = await tx
      .insertInto('edge')
      .values({ id: newId(), tenant_id: actor.tenantId, src, dst, kind, origin: 'user', confidence: 1, review: 'confirmed' })
      .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doUpdateSet({ review: 'confirmed', origin: 'user', updated_at: new Date() }))
      .returning(['id', sql<boolean>`(xmax = 0)`.as('created')])
      .executeTakeFirstOrThrow();
    return { id: row.id, created: row.created };
  });
}

/**
 * Undo of a link the user just made (a drop, "Rückgängig" in the toast): deletes the edge only
 * while it is the user's own confirmed link. Machine edges and rejections (which keep suppressing
 * a re-creation) are never deleted here. Returns the removed edge's kind and target, or null.
 */
export async function removeUserEdge(ctx: AppContext, actor: Actor, id: string): Promise<{ kind: string; dst: string } | null> {
  return withTenant(ctx.db, actor, async (tx) => {
    const row = await tx.deleteFrom('edge').where('id', '=', id).where('origin', '=', 'user').where('review', '=', 'confirmed').returning(['kind', 'dst']).executeTakeFirst();
    return row ?? null;
  });
}

/** True when every id is a live node of this tenant (RLS) — checked before a capture is written. */
export async function allExist(ctx: AppContext, actor: Actor, ids: string[]): Promise<boolean> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return true;
  const rows = await withTenant(ctx.db, actor, (tx) => tx.selectFrom('node').select('id').where('id', 'in', unique).where('deleted_at', 'is', null).execute());
  return rows.length === unique.length;
}

/**
 * Files captured together with a note hang on it as `attachment_of` (file → note), like mail
 * attachments. The user picked them, so the edges are user-made and confirmed; attaching a file
 * again after removing it is an explicit act and confirms the edge again.
 */
export async function attachToNote(ctx: AppContext, actor: Actor, noteId: string, fileIds: string[]) {
  const ids = [...new Set(fileIds)].filter((f) => f !== noteId);
  if (ids.length === 0) return;
  await withTenant(ctx.db, actor, (tx) =>
    tx
      .insertInto('edge')
      .values(ids.map((src) => ({ id: newId(), tenant_id: actor.tenantId, src, dst: noteId, kind: 'attachment_of', origin: 'user', confidence: 1, review: 'confirmed' })))
      .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doUpdateSet({ review: 'confirmed', origin: 'user', updated_at: new Date() }))
      .execute(),
  );
}

/** Tags a node by tag name (created if new) — an explicit user action, so confirmed. */
export async function tagNode(ctx: AppContext, actor: Actor, nodeId: string, name: string): Promise<{ tagId: string } | undefined> {
  const tag = name.trim().toLowerCase();
  return withTenant(ctx.db, actor, async (tx) => {
    const node = await tx.selectFrom('node').select('id').where('id', '=', nodeId).where('deleted_at', 'is', null).executeTakeFirst();
    if (!node) return undefined;
    let tagId = (
      await tx.selectFrom('node').select('id').where('type', '=', 'tag').where(sql<boolean>`lower(title) = ${tag}`).where('deleted_at', 'is', null).executeTakeFirst()
    )?.id;
    if (!tagId) {
      tagId = newId();
      await tx
        .insertInto('node')
        .values({ id: tagId, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: actor.userId || null, type: 'tag', title: tag, source: 'user', source_ref: `tag:${tag}`, status: 'ready', props: json({}) })
        .execute();
    }
    await tx
      .insertInto('edge')
      .values({ id: newId(), tenant_id: actor.tenantId, src: nodeId, dst: tagId, kind: 'tagged_with', origin: 'user', confidence: 1, review: 'confirmed' })
      .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doUpdateSet({ review: 'confirmed', origin: 'user', updated_at: new Date() }))
      .execute();
    return { tagId };
  });
}

/** Unreviewed machine output, most uncertain first (design doc §5.3). */
/**
 * What the Prüfen queue holds — one definition for its list, its counts and the sidebar badge, so
 * they always agree. Guesses about a note the user wrote (tags, topic, domain, kind) stay
 * `unreviewed` (invariant 5) but are not queued (nor for the to-dos written in a note); on notes only
 * entities and money/date facts are.
 * Expects the aliases e/s/d (edge, source, target) and f/n (field, node), all live.
 */
const NOTE_QUIET_EDGES = ['about_topic', 'tagged_with', 'in_domain', 'has_supertag'];
/**
 * A node whose parent is in the trash (a done to-do of a deleted note, an attachment or recording
 * that was kept) has nothing left to review either: its suggestions leave the queue with the parent.
 */
const ofDeleted = (alias: 's' | 'd' | 'n') =>
  sql<boolean>`exists (select 1 from edge pe join node pn on pn.id = pe.dst and pn.deleted_at is not null
    where pe.src = ${sql.ref(`${alias}.id`)} and pe.kind in ('due_for', 'attachment_of', 'transcript_of'))`;
export const reviewEdgeWhere = sql<boolean>`e.review = 'unreviewed' and e.origin in ('model', 'heuristic')
  and (not (s.type = 'note' or (s.type = 'task' and s.source = 'note')) or e.kind <> all(${NOTE_QUIET_EDGES}::text[]))
  and not ${ofDeleted('s')} and not ${ofDeleted('d')}`;
export const reviewFieldWhere = sql<boolean>`f.review = 'unreviewed' and (n.type <> 'note' or f.value_num is not null or f.value_date is not null)
  and not ${ofDeleted('n')}`;

/** Number of decisions waiting in the Prüfen queue (the badge); action items only with the `meetings` feature. */
export async function reviewCounts(tx: Tx, withActions = true): Promise<{ edges: number; fields: number; actions: number }> {
  const r = await sql<{ edges: number; fields: number; actions: number }>`
    select (select count(*)::int from edge e join node s on s.id = e.src and s.deleted_at is null join node d on d.id = e.dst and d.deleted_at is null
              where ${reviewEdgeWhere}) as edges,
           (select count(*)::int from node_field f join node n on n.id = f.node_id and n.deleted_at is null where ${reviewFieldWhere}) as fields,
           (select count(*)::int from action_item a where ${reviewActionWhere} and ${withActions}) as actions`.execute(tx);
  return r.rows[0]!;
}

export async function reviewQueue(ctx: AppContext, actor: Actor, limit = 50) {
  const withActions = await can(ctx, actor, 'meetings');
  return withTenant(ctx.db, actor, async (tx) => {
    const edges = await sql<{
      id: string; kind: string; origin: string; confidence: number; created_at: Date;
      src_id: string; src_title: string | null; src_type: string;
      dst_id: string; dst_title: string | null; dst_type: string;
    }>`
      select e.id, e.kind, e.origin, e.confidence, e.created_at,
             s.id as src_id, s.title as src_title, s.type as src_type,
             d.id as dst_id, d.title as dst_title, d.type as dst_type
      from edge e
      join node s on s.id = e.src and s.deleted_at is null
      join node d on d.id = e.dst and d.deleted_at is null
      where ${reviewEdgeWhere}
      order by e.confidence asc, e.created_at desc
      limit ${limit}`.execute(tx);
    const fields = await sql<{
      id: string; key: string; value_text: string | null; value_num: string | null; value_date: Date | null;
      origin: string; confidence: number; evidence: unknown; node_id: string; node_title: string | null; node_type: string;
    }>`
      select f.id, f.key, f.value_text, f.value_num, f.value_date, f.origin, f.confidence, f.evidence,
             n.id as node_id, n.title as node_title, n.type as node_type
      from node_field f join node n on n.id = f.node_id and n.deleted_at is null
      where ${reviewFieldWhere}
      order by f.confidence asc, f.created_at desc
      limit ${limit}`.execute(tx);
    return { edges: edges.rows, fields: fields.rows, actions: withActions ? await actionSuggestions(tx, { limit }) : [], counts: await reviewCounts(tx, withActions) };
  });
}

export async function listTopics(ctx: AppContext, actor: Actor) {
  return withTenant(ctx.db, actor, async (tx) =>
    (
      await sql<{ id: string; title: string; key: string; parent_id: string | null; count: number }>`
        select t.id, t.title, t.props->>'key' as key,
               (select p.dst from edge p where p.src = t.id and p.kind = 'child_of' limit 1) as parent_id,
               (select count(*)::int from edge e join node d on d.id = e.src and d.deleted_at is null
                 where e.dst = t.id and e.kind = 'about_topic' and e.review <> 'rejected') as count
        from node t
        where t.type = 'topic' and t.deleted_at is null
        order by t.title`.execute(tx)
    ).rows,
  );
}

/** Neighbourhood for graph explorer / mind map: recursive walk, rejected edges excluded. */
export async function neighbors(ctx: AppContext, actor: Actor, id: string, depth = 1, limit = 200) {
  const d = Math.max(1, Math.min(depth, 3));
  return withTenant(ctx.db, actor, async (tx) => {
    const walk = await sql<{ node_id: string; depth: number }>`
      with recursive walk(node_id, depth, path) as (
        select ${id}::uuid, 0, array[${id}::uuid]
        union all
        select case when e.src = w.node_id then e.dst else e.src end, w.depth + 1,
               w.path || case when e.src = w.node_id then e.dst else e.src end
        from walk w
        join edge e on (e.src = w.node_id or e.dst = w.node_id) and e.review <> 'rejected'
        where w.depth < ${d}
          and not (case when e.src = w.node_id then e.dst else e.src end) = any(w.path)
      )
      select node_id, min(depth)::int as depth from walk group by node_id order by depth limit ${limit}`.execute(tx);
    const ids = walk.rows.map((r) => r.node_id);
    if (ids.length === 0) return { nodes: [], edges: [] };
    const nodes = await tx
      .selectFrom('node')
      .select(['id', 'type', 'title', 'status'])
      .where('id', 'in', ids)
      .where('deleted_at', 'is', null)
      .execute();
    const depthOf = new Map(walk.rows.map((r) => [r.node_id, r.depth]));
    const edges = await tx
      .selectFrom('edge')
      .select(['id', 'src', 'dst', 'kind', 'review', 'confidence', 'origin'])
      .where('src', 'in', ids)
      .where('dst', 'in', ids)
      .where('review', '<>', 'rejected')
      .execute();
    return { nodes: nodes.map((n) => ({ ...n, depth: depthOf.get(n.id) ?? 0 })), edges };
  });
}
