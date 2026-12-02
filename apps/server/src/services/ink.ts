import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant } from '../db/db.js';

export interface InkPayload {
  points: Array<[number, number, number, number]>;
  color: string;
  width: number;
}

/** The strokes of one handwriting block, oldest first; undefined when the node does not exist. */
export async function listInk(ctx: AppContext, actor: Actor, nodeId: string, blockId: string) {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const node = await tx.selectFrom('node').select('id').where('id', '=', nodeId).where('deleted_at', 'is', null).executeTakeFirst();
    if (!node) return undefined;
    const rows = await tx.selectFrom('ink_stroke').select(['id', 'payload']).where('node_id', '=', nodeId).where('block_id', '=', blockId).orderBy('created_at').orderBy('id').execute();
    return rows.map((r) => ({ id: r.id, payload: r.payload as unknown as InkPayload }));
  });
}

/** Adds strokes to a block (the user's own ink: no review state, it is an original). */
export async function addInk(ctx: AppContext, actor: Actor, nodeId: string, blockId: string, strokes: Array<{ id?: string; payload: InkPayload }>) {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const node = await tx.selectFrom('node').select('id').where('id', '=', nodeId).where('deleted_at', 'is', null).executeTakeFirst();
    if (!node) return undefined;
    const rows = strokes.map((s) => ({ id: s.id ?? newId(), tenant_id: actor.tenantId, node_id: nodeId, block_id: blockId, payload: json(s.payload) }));
    if (rows.length) await tx.insertInto('ink_stroke').values(rows).onConflict((oc) => oc.column('id').doNothing()).execute();
    return rows.map((r) => r.id);
  });
}

export async function deleteInk(ctx: AppContext, actor: Actor, nodeId: string, ids: string[]) {
  return withTenant(ctx.db, actor.tenantId, async (tx) => (await tx.deleteFrom('ink_stroke').where('node_id', '=', nodeId).where('id', 'in', ids).execute()).reduce((n, r) => n + Number(r.numDeletedRows), 0));
}
