import { sha256Hex } from '../blob/blob-store.js';
import { newId, withTenant, type Tx } from '../db/db.js';
import type { Actor, AppContext } from '../context.js';

export interface IngestInput {
  bytes: Uint8Array;
  filename?: string;
  mime?: string;
  /** upload | folder | mail-forward | mcp | api | email-attachment … */
  source: string;
  sourceRef?: string;
  /** For attachments: the parent node and the edge kind child → parent. */
  parent?: { nodeId: string; kind: 'attachment_of' | 'derived_from' };
  type?: 'document' | 'note' | 'email';
  title?: string;
  /** Shown until the pipeline names the node (not a user title, so the pipeline may replace it). */
  provisionalTitle?: string;
  /** Extra props (e.g. the connector account and folder the item came from). */
  props?: Record<string, unknown>;
  /** Edge from the new node to an existing node, created by the user (e.g. "note for this event"). */
  link?: { nodeId: string; kind: 'notes_of' | 'transcript_of'; origin?: 'user' | 'agent'; agent?: string };
}

export interface IngestResult {
  nodeId: string;
  duplicate: boolean;
}

/**
 * The Briefkasten entry point (design doc §6.1): stores the original immutably, creates the node
 * immediately (status `ingesting`) and enqueues the pipeline in the same transaction.
 * Throws a `ZQ001`/`ZQ002` database error (see `quotaError`) when the owner's limit is reached;
 * the bytes are written only after the node passed that check.
 */
export async function ingest(ctx: AppContext, actor: Actor, input: IngestInput): Promise<IngestResult> {
  return withTenant(ctx.db, actor.tenantId, (tx) => ingestInTx(ctx, tx, actor, input));
}

export async function ingestInTx(ctx: AppContext, tx: Tx, actor: Actor, input: IngestInput): Promise<IngestResult> {
  const stored = { sha256: sha256Hex(input.bytes), size: input.bytes.byteLength };
  await tx
    .insertInto('blob')
    .values({ tenant_id: actor.tenantId, sha256: stored.sha256, size_bytes: stored.size, mime: input.mime ?? null })
    .onConflict((oc) => oc.columns(['tenant_id', 'sha256']).doNothing())
    .execute();

  // Same bytes already in the drop box → link instead of duplicating.
  const dup = await tx
    .selectFrom('node')
    .select('id')
    .where('blob_sha256', '=', stored.sha256)
    .where('deleted_at', 'is', null)
    .orderBy('created_at')
    .limit(1)
    .executeTakeFirst();
  if (dup) {
    if (input.parent) await linkParent(tx, actor, dup.id, input.parent);
    return { nodeId: dup.id, duplicate: true };
  }

  const nodeId = newId();
  await tx
    .insertInto('node')
    .values({
      id: nodeId,
      tenant_id: actor.tenantId,
      space_id: actor.spaceId,
      owner_id: actor.userId,
      type: input.type ?? 'document',
      title: input.title ?? input.provisionalTitle ?? input.filename ?? null,
      source: input.source,
      source_ref: input.sourceRef ?? null,
      blob_sha256: stored.sha256,
      mime: input.mime ?? null,
      original_name: input.filename ?? null,
      status: 'ingesting',
      props: JSON.stringify({ ...(input.props ?? {}), ...(input.title ? { titleSource: 'user' } : {}) }),
    })
    .execute();
  // The quota trigger has accepted the node; now the original is written (a no-op if it exists).
  // A failed commit after this leaves an unreferenced, content-addressed file, never a dangling node.
  await ctx.blobs.put(input.bytes);
  if (input.link) {
    await tx
      .insertInto('edge')
      .values(
        input.link.origin === 'agent'
          ? // Agent writes stay unreviewed (invariant 13).
            { id: newId(), tenant_id: actor.tenantId, src: nodeId, dst: input.link.nodeId, kind: input.link.kind, origin: 'agent', confidence: 0.9, review: 'unreviewed', evidence: JSON.stringify([{ agent: input.link.agent ?? 'mcp-agent', reason: 'linked by agent' }]) }
          : { id: newId(), tenant_id: actor.tenantId, src: nodeId, dst: input.link.nodeId, kind: input.link.kind, origin: 'user', confidence: 1, review: 'confirmed', evidence: JSON.stringify([{ reason: 'Von dir verknüpft' }]) },
      )
      .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
      .execute();
  }
  if (input.parent) await linkParent(tx, actor, nodeId, input.parent);
  await ctx.queue.enqueuePipeline(tx, { tenantId: actor.tenantId, nodeId });
  return { nodeId, duplicate: false };
}

async function linkParent(tx: Tx, actor: Actor, childId: string, parent: NonNullable<IngestInput['parent']>): Promise<void> {
  if (childId === parent.nodeId) return;
  await tx
    .insertInto('edge')
    .values({
      id: newId(),
      tenant_id: actor.tenantId,
      src: childId,
      dst: parent.nodeId,
      kind: parent.kind,
      origin: 'connector',
      confidence: 1,
      review: 'confirmed',
    })
    .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
    .execute();
}

/** Re-runs the pipeline for a node (e.g. after a model upgrade). */
export async function reprocess(ctx: AppContext, actor: Actor, nodeId: string): Promise<void> {
  await withTenant(ctx.db, actor.tenantId, async (tx) => {
    await tx.updateTable('node').set({ status: 'ingesting', error: null }).where('id', '=', nodeId).execute();
    await ctx.queue.enqueuePipeline(tx, { tenantId: actor.tenantId, nodeId, force: true });
  });
}
