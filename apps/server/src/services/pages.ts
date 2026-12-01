import { pageMentions, pageText, type PageDoc } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant, type Tx } from '../db/db.js';

/** Largest page document accepted (serialised JSON). */
export const MAX_PAGE_BYTES = 2_000_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Evidence marker of the `mentions` edges a page owns (only these are removed with the mention). */
const PAGE_EVIDENCE = { source: 'page', reason: 'Auf der Seite erwähnt' };

export interface PageState {
  nodeId: string;
  /** 0 = no page yet. */
  version: number;
  doc: PageDoc | null;
  authorId: string | null;
  origin: string | null;
  updatedAt: Date | null;
  /** Without a page: the extracted text, so the editor can start from it (note body / working copy). */
  seed?: { text: string; extractionId: string } | undefined;
}

export type SaveResult = { status: 'saved'; version: number } | { status: 'conflict'; current: PageState } | { status: 'not_found' };

export interface SaveInput {
  doc: PageDoc;
  /** The version the client edited; the save only succeeds if it is still the newest. */
  baseVersion: number;
  origin?: 'user' | 'restore' | 'working_copy';
  restoredFrom?: number;
  basedOn?: string;
}

async function liveNode(tx: Tx, id: string) {
  return tx.selectFrom('node').select(['id', 'type']).where('id', '=', id).where('deleted_at', 'is', null).executeTakeFirst();
}

async function stateInTx(tx: Tx, nodeId: string): Promise<PageState> {
  const row = await tx
    .selectFrom('page_version')
    .select(['version', 'doc', 'author_id', 'origin', 'created_at'])
    .where('node_id', '=', nodeId)
    .orderBy('version', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (row) return { nodeId, version: row.version, doc: row.doc as PageDoc, authorId: row.author_id, origin: row.origin, updatedAt: row.created_at };
  // The readable text = newest successful text extraction (same rule as getNode).
  const ext = await tx
    .selectFrom('extraction')
    .select(['id', 'output'])
    .where('node_id', '=', nodeId)
    .where('status', '=', 'succeeded')
    .where(sql<boolean>`jsonb_typeof(output->'pages') = 'array'`)
    .orderBy('started_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  const text = ((ext?.output?.pages ?? []) as Array<{ text: string }>).map((p) => p.text).join('\n\n').trim();
  return { nodeId, version: 0, doc: null, authorId: null, origin: null, updatedAt: null, ...(ext && text ? { seed: { text, extractionId: ext.id } } : {}) };
}

/** The current page of a node (version 0 and an optional seed when nothing was written yet). */
export async function getPage(ctx: AppContext, actor: Actor, nodeId: string): Promise<PageState | undefined> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => ((await liveNode(tx, nodeId)) ? stateInTx(tx, nodeId) : undefined));
}

/**
 * Appends a new page version (optimistic concurrency on `baseVersion`), syncs the page's user
 * `mentions` edges and schedules re-indexing. Originals and extractions are never touched.
 */
export async function savePage(ctx: AppContext, actor: Actor, nodeId: string, input: SaveInput): Promise<SaveResult> {
  return withTenant(ctx.db, actor.tenantId, (tx) => savePageInTx(ctx, tx, actor, nodeId, input));
}

async function savePageInTx(ctx: AppContext, tx: Tx, actor: Actor, nodeId: string, input: SaveInput): Promise<SaveResult> {
  if (!(await liveNode(tx, nodeId))) return { status: 'not_found' };
  // Serialise saves of one page; the unique (node_id, version) is the final guard.
  await sql`select pg_advisory_xact_lock(hashtext(${nodeId}::text))`.execute(tx);
  const current = await stateInTx(tx, nodeId);
  if (current.version !== input.baseVersion) return { status: 'conflict', current };
  const version = input.baseVersion + 1;
  await tx
    .insertInto('page_version')
    .values({
      id: newId(),
      tenant_id: actor.tenantId,
      node_id: nodeId,
      version,
      doc: json(input.doc),
      author_id: actor.userId || null,
      origin: input.origin ?? 'user',
      restored_from: input.restoredFrom ?? null,
      based_on: input.basedOn ?? null,
      chars: pageText(input.doc).length,
    })
    .execute();
  await syncMentions(tx, actor, nodeId, pageMentions(input.doc));
  await tx.updateTable('node').set({ updated_at: new Date() }).where('id', '=', nodeId).execute();
  await ctx.queue.enqueuePageIndex(tx, { tenantId: actor.tenantId, nodeId });
  return { status: 'saved', version };
}

/** `@`/`[[` mentions → confirmed user `mentions` edges; a removed mention removes its edge. */
async function syncMentions(tx: Tx, actor: Actor, nodeId: string, ids: string[]): Promise<void> {
  const wanted = ids.filter((id) => UUID.test(id) && id !== nodeId);
  const live = wanted.length
    ? (await tx.selectFrom('node').select('id').where('id', 'in', wanted).where('deleted_at', 'is', null).execute()).map((r) => r.id)
    : [];
  for (const dst of live) {
    // An explicit mention is the user's statement — it also confirms a machine guess for the same pair.
    const values = { origin: 'user', review: 'confirmed', confidence: 1, evidence: json([PAGE_EVIDENCE]) };
    await tx
      .insertInto('edge')
      .values({ id: newId(), tenant_id: actor.tenantId, src: nodeId, dst, kind: 'mentions', ...values })
      .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doUpdateSet({ ...values, updated_at: new Date() }))
      .execute();
  }
  let gone = tx
    .deleteFrom('edge')
    .where('src', '=', nodeId)
    .where('kind', '=', 'mentions')
    .where('origin', '=', 'user')
    .where(sql<boolean>`evidence @> ${json([{ source: 'page' }])}::jsonb`);
  if (live.length) gone = gone.where('dst', 'not in', live);
  await gone.execute();
}

export async function listPageVersions(ctx: AppContext, actor: Actor, nodeId: string) {
  return withTenant(ctx.db, actor.tenantId, (tx) =>
    tx
      .selectFrom('page_version as v')
      .leftJoin('app_user as u', 'u.id', 'v.author_id')
      .select(['v.version', 'v.origin', 'v.restored_from', 'v.chars', 'v.created_at', 'v.author_id', 'u.display_name as author'])
      .where('v.node_id', '=', nodeId)
      .orderBy('v.version', 'desc')
      .limit(500)
      .execute(),
  );
}

export async function getPageVersion(ctx: AppContext, actor: Actor, nodeId: string, version: number) {
  return withTenant(ctx.db, actor.tenantId, (tx) =>
    tx.selectFrom('page_version').select(['version', 'doc', 'origin', 'author_id', 'created_at']).where('node_id', '=', nodeId).where('version', '=', version).executeTakeFirst(),
  );
}

/** Restoring never rewrites history: the old content becomes a new version. */
export async function restorePageVersion(ctx: AppContext, actor: Actor, nodeId: string, version: number, baseVersion: number): Promise<SaveResult> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const old = await tx.selectFrom('page_version').select('doc').where('node_id', '=', nodeId).where('version', '=', version).executeTakeFirst();
    if (!old) return { status: 'not_found' };
    return savePageInTx(ctx, tx, actor, nodeId, { doc: old.doc as PageDoc, baseVersion, origin: 'restore', restoredFrom: version });
  });
}

/** A new, empty (or pre-filled) note — no blob: its page is the content from the first keystroke. */
export async function createNote(ctx: AppContext, actor: Actor, input: { title?: string; doc?: PageDoc }): Promise<string> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const id = newId();
    await tx
      .insertInto('node')
      .values({
        id,
        tenant_id: actor.tenantId,
        space_id: actor.spaceId,
        owner_id: actor.userId || null,
        type: 'note',
        title: input.title ?? null,
        source: 'note',
        status: 'ready',
        occurred_at: new Date(),
        props: json(input.title ? { titleSource: 'user' } : {}),
      })
      .execute();
    if (input.doc) await savePageInTx(ctx, tx, actor, id, { doc: input.doc, baseVersion: 0 });
    return id;
  });
}

/** Plain text of the current page, for the pipeline (chunks, full text, embeddings). */
export async function currentPageText(tx: Tx, nodeId: string): Promise<{ version: number; text: string } | undefined> {
  const row = await tx.selectFrom('page_version').select(['version', 'doc']).where('node_id', '=', nodeId).orderBy('version', 'desc').limit(1).executeTakeFirst();
  return row ? { version: row.version, text: pageText(row.doc as PageDoc) } : undefined;
}
