import { classifyMail, MAIL_CLASSES, type MailClass, type MailClassResult } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant } from '../db/db.js';

export interface MailSignals {
  mailHeaders?: Record<string, string>;
  from?: string | null;
  fromName?: string | null;
}

/** The user's explicit rule for a sender address (stored on the person node, set via the UI/API). */
async function senderRule(ctx: AppContext, actor: Actor, address: string | null | undefined): Promise<MailClass | undefined> {
  if (!address) return undefined;
  const row = await withTenant(ctx.db, actor.tenantId, (tx) =>
    tx
      .selectFrom('node')
      .select(sql<string | null>`props->>'mailClass'`.as('rule'))
      .where('type', '=', 'person')
      .where('source', '=', 'email-address')
      .where('source_ref', '=', `mailto:${address.toLowerCase()}`)
      .where('deleted_at', 'is', null)
      .executeTakeFirst(),
  );
  return MAIL_CLASSES.find((c) => c === row?.rule);
}

/**
 * Classifies an e-mail node (spam / bulk / normal) and stores the result as a `mail_class` field
 * with provenance plus the typed mirror `node.mail_class`. A user correction of the field is never
 * overwritten (invariant 5); a sender rule beats every signal.
 */
export async function applyMailClass(ctx: AppContext, actor: Actor, nodeId: string, signals: MailSignals): Promise<MailClass> {
  const node = await withTenant(ctx.db, actor.tenantId, (tx) =>
    tx.selectFrom('node').select(['props', 'security']).where('id', '=', nodeId).executeTakeFirstOrThrow(),
  );
  const props = node.props as { folder?: string; labels?: string[]; bulk?: boolean };
  const rule = await senderRule(ctx, actor, signals.from);
  const result: MailClassResult = signals.mailHeaders
    ? classifyMail({
        headers: signals.mailHeaders,
        ...(signals.from ? { from: signals.from } : {}),
        ...(signals.fromName ? { fromName: signals.fromName } : {}),
        ...(props.folder ? { folder: props.folder } : {}),
        ...(props.labels ? { labels: props.labels } : {}),
        scannerHit: node.security === 'quarantined',
        ...(rule ? { senderRule: rule } : {}),
      })
    : // Extracted before headers were kept: fall back to the old bulk flag.
      { mailClass: rule ?? (props.bulk ? 'bulk' : 'normal'), confidence: 0.6, reasons: [] };

  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const existing = await tx.selectFrom('node_field').select(['id', 'value_text', 'review']).where('node_id', '=', nodeId).where('key', '=', 'mail_class').execute();
    const decided = existing.find((f) => f.review === 'confirmed' || f.review === 'corrected');
    // The user's own verdict on this mail stands — unless they have since set a rule for the sender.
    const finalClass = (rule ? result.mailClass : (decided?.value_text as MailClass | undefined)) ?? result.mailClass;
    if (!decided || rule) {
      await tx.deleteFrom('node_field').where('node_id', '=', nodeId).where('key', '=', 'mail_class').where('review', 'not in', ['confirmed', 'corrected']).execute();
      if (!decided) {
        await tx
          .insertInto('node_field')
          .values({
            id: newId(),
            tenant_id: actor.tenantId,
            node_id: nodeId,
            key: 'mail_class',
            value_text: result.mailClass,
            value_num: null,
            value_date: null,
            value_node: null,
            value_bool: null,
            origin: rule ? 'user' : 'heuristic',
            confidence: result.confidence,
            review: rule ? 'confirmed' : 'unreviewed',
            extraction_id: null,
            evidence: json(result.reasons.map((reason) => ({ reason }))),
          })
          .execute();
      }
    }
    await tx
      .updateTable('node')
      .set({
        mail_class: finalClass,
        // `bulk` drives "no tasks, no mentions" in the graph step — spam gets the same treatment.
        props: sql`props || jsonb_build_object('bulk', ${finalClass !== 'normal'}::boolean)`,
      })
      .where('id', '=', nodeId)
      .execute();
    return finalClass;
  });
}
