import type { MailClass } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant } from '../db/db.js';

/**
 * The user's verdict on an e-mail. Stored as a user-origin `mail_class` field (confirmed when it
 * matches the machine's guess, corrected otherwise), mirrored into `node.mail_class`, logged as
 * feedback. With `rememberSender` it becomes an explicit rule on the sender's person node and every
 * mail from that sender is reclassified. Mails leaving "spam" get a full (forced) re-run so their
 * tasks, links and attachments appear.
 */
export async function setMailClass(
  ctx: AppContext,
  actor: Actor,
  nodeId: string,
  mailClass: MailClass,
  rememberSender: boolean,
): Promise<{ mailClass: MailClass; senderId: string | null; reclassified: number } | undefined> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const node = await tx.selectFrom('node').select(['mail_class']).where('id', '=', nodeId).where('type', '=', 'email').where('deleted_at', 'is', null).executeTakeFirst();
    if (!node) return undefined;
    const machine = await tx
      .selectFrom('node_field')
      .select('value_text')
      .where('node_id', '=', nodeId)
      .where('key', '=', 'mail_class')
      .where('origin', 'in', ['heuristic', 'model'])
      .executeTakeFirst();
    await tx.deleteFrom('node_field').where('node_id', '=', nodeId).where('key', '=', 'mail_class').execute();
    await tx
      .insertInto('node_field')
      .values({
        id: newId(),
        tenant_id: actor.tenantId,
        node_id: nodeId,
        key: 'mail_class',
        value_text: mailClass,
        value_num: null,
        value_date: null,
        value_node: null,
        value_bool: null,
        origin: 'user',
        confidence: 1,
        review: machine?.value_text === mailClass ? 'confirmed' : 'corrected',
        extraction_id: null,
        evidence: json([{ reason: 'your decision' }]),
      })
      .execute();
    await tx
      .insertInto('feedback')
      .values({
        id: newId(),
        tenant_id: actor.tenantId,
        user_id: actor.userId || null,
        target_type: 'node',
        target_id: nodeId,
        verdict: `mail_class:${mailClass}`,
        previous: json({ mailClass: node.mail_class, machine: machine?.value_text ?? null }),
        note: rememberSender ? 'rule for sender' : null,
      })
      .execute();

    const affected: Array<{ id: string; was: string | null }> = [{ id: nodeId, was: node.mail_class }];
    let senderId: string | null = null;
    if (rememberSender) {
      senderId =
        (await tx.selectFrom('edge').select('dst').where('src', '=', nodeId).where('kind', '=', 'sender').executeTakeFirst())?.dst ?? null;
      if (senderId) {
        await tx
          .updateTable('node')
          .set({ props: sql`props || jsonb_build_object('mailClass', ${mailClass}::text)` })
          .where('id', '=', senderId)
          .execute();
        const others = await sql<{ id: string; mail_class: string | null }>`
          select n.id, n.mail_class from edge e join node n on n.id = e.src
          where e.dst = ${senderId} and e.kind = 'sender' and n.type = 'email' and n.deleted_at is null and n.id <> ${nodeId}
          limit 1000`.execute(tx);
        affected.push(...others.rows.map((r) => ({ id: r.id, was: r.mail_class })));
      }
    }

    await tx
      .updateTable('node')
      .set({ mail_class: mailClass, props: sql`props || jsonb_build_object('bulk', ${mailClass !== 'normal'}::boolean)`, updated_at: new Date() })
      .where('id', '=', nodeId)
      .execute();
    for (const a of affected) {
      const force = a.was === 'spam' && mailClass !== 'spam';
      if (force) await tx.updateTable('node').set({ status: 'ingesting' }).where('id', '=', a.id).execute();
      await ctx.queue.enqueuePipeline(tx, { tenantId: actor.tenantId, nodeId: a.id, ...(force ? { force: true } : {}) });
    }
    return { mailClass, senderId, reclassified: affected.length - 1 };
  });
}
