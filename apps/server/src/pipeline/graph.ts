import { detectActions, planMerge, type ReviewState } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor } from '../context.js';
import { json, newId, type Tx } from '../db/db.js';
import { classifyDomain, DOMAIN_TYPES, listDomainsTx } from '../services/domains.js';
import { linkMeetingForNode, NOTE_TYPES } from './meetings.js';
import { linkVersions } from './versions.js';
import { titleChangedInTx } from '../services/pages.js';

/** Field keys whose equal values connect documents ("same contract", "same file reference"). */
const REFERENCE_KEYS: Record<string, string> = {
  contract_no: 'Gleiche Vertragsnummer',
  customer_no: 'Gleiche Kundennummer',
  policy_no: 'Gleiche Policennummer',
  file_ref: 'Gleiches Aktenzeichen',
  invoice_no: 'Gleiche Rechnungsnummer',
};

const LEGAL_SUFFIX = /\b(gmbh(?:\s*&\s*co\.?\s*kg)?|mbh|ag|se|kgaa|kg|ohg|gbr|e\.\s?v\.|eg|ltd\.?|inc\.?|versicherungs-ag|vvag)\b/gi;

/** Normalised identity of an organisation: "Telekom Deutschland GmbH" → "telekom deutschland". */
export function orgKey(name: string): string {
  return name.toLowerCase().replace(LEGAL_SUFFIX, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

interface FieldRow {
  key: string;
  value_text: string | null;
  value_num: string | null;
  value_date: Date | null;
  review: string;
}

const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : undefined);

/**
 * Turns a processed node into graph structure (design doc §5.5/§8): organisation, reference
 * links, mentions and required actions. Everything machine-made is `unreviewed` with evidence and
 * goes through planMerge, so user decisions survive re-runs.
 */
export async function applyGraph(tx: Tx, actor: Actor, nodeId: string, origin: 'model' | 'heuristic', fullText: string): Promise<void> {
  const node = await tx.selectFrom('node').select(['id', 'type', 'title', 'props']).where('id', '=', nodeId).executeTakeFirstOrThrow();
  const bulk = !!(node.props as { bulk?: boolean }).bulk;
  const fields = (await tx
    .selectFrom('node_field')
    .select(['key', 'value_text', 'value_num', 'value_date', 'review'])
    .where('node_id', '=', nodeId)
    .where('review', '<>', 'rejected')
    .execute()) as FieldRow[];
  const first = (key: string) => fields.find((f) => f.key === key);

  const proposals: Array<{ identity: string; slot: string; dst: string; confidence: number; evidence: unknown[] }> = [];

  // ---- organisation ---------------------------------------------------------------------
  // A note is written by the user: a name in it is a mention, never its sender (no org from it).
  const issuer = first('issuer')?.value_text;
  if (issuer && node.type !== 'email' && node.type !== 'note') {
    const orgId = await upsertOrg(tx, actor, issuer);
    proposals.push({ identity: `sender:${orgId}`, slot: 'sender', dst: orgId, confidence: 0.75, evidence: [{ reason: 'Briefkopf', quote: issuer }] });
  }

  // ---- shared reference numbers -----------------------------------------------------------
  for (const [key, reason] of Object.entries(REFERENCE_KEYS)) {
    const value = first(key)?.value_text;
    if (!value || value.length < 4) continue;
    const others = await tx
      .selectFrom('node_field as f')
      .innerJoin('node as n', 'n.id', 'f.node_id')
      .select(['f.node_id'])
      .where('f.key', 'in', Object.keys(REFERENCE_KEYS))
      .where('f.value_text', '=', value)
      .where('f.review', '<>', 'rejected')
      .where('f.node_id', '<>', nodeId)
      .where('n.deleted_at', 'is', null)
      .limit(50)
      .execute();
    for (const o of others) {
      if (proposals.some((p) => p.identity === `related:${o.node_id}`)) continue;
      proposals.push({ identity: `related:${o.node_id}`, slot: 'related', dst: o.node_id, confidence: 0.85, evidence: [{ reason, quote: value }] });
    }
  }

  // ---- mentions of known organisations and people -----------------------------------------
  if (fullText.length > 0 && !bulk) {
    const mentioned = await sql<{ id: string; title: string }>`
      select id, title from node
      where type in ('org', 'person') and deleted_at is null and title is not null and length(title) >= 5
        and strpos(lower(${fullText.slice(0, 50_000)}), lower(title)) > 0
      limit 25`.execute(tx);
    // Entities already connected (sender, recipient, attachment …) are not "mentioned" on top.
    const connected = new Set(
      (
        await tx
          .selectFrom('edge')
          .select(['src', 'dst'])
          .where((eb) => eb.or([eb('src', '=', nodeId), eb('dst', '=', nodeId)]))
          .where('kind', '<>', 'mentions')
          .execute()
      ).map((e) => (e.src === nodeId ? e.dst : e.src)),
    );
    for (const m of mentioned.rows) {
      if (connected.has(m.id) || proposals.some((p) => p.dst === m.id)) continue;
      proposals.push({ identity: `mentions:${m.id}`, slot: 'mentions', dst: m.id, confidence: 0.6, evidence: [{ reason: 'Im Text erwähnt', quote: m.title }] });
    }
  }

  const existing = await tx
    .selectFrom('edge')
    .select(['id', 'kind', 'dst', 'review', 'origin'])
    .where('src', '=', nodeId)
    .where('kind', 'in', ['sender', 'related', 'mentions'])
    .execute();
  // A related edge in the opposite direction counts as existing (no duplicates A→B and B→A).
  const reverse = await tx
    .selectFrom('edge')
    .select(['src', 'review'])
    .where('dst', '=', nodeId)
    .where('kind', '=', 'related')
    .execute();
  const reverseIds = new Map(reverse.map((r) => [r.src, r.review]));
  const filtered = proposals.filter((p) => !(p.slot === 'related' && reverseIds.has(p.dst)));

  const plan = planMerge(
    existing.map((e) => ({ id: e.id, identity: `${e.kind}:${e.dst}`, slot: e.kind, review: e.review as ReviewState, origin: e.origin })),
    filtered,
    { managedSlots: ['sender', 'related', 'mentions'] },
  );
  if (plan.remove.length) await tx.deleteFrom('edge').where('id', 'in', plan.remove).execute();
  for (const u of plan.update) {
    await tx.updateTable('edge').set({ confidence: u.proposal.confidence, evidence: json(u.proposal.evidence), updated_at: new Date() }).where('id', '=', u.id).execute();
  }
  for (const p of plan.insert) {
    await tx
      .insertInto('edge')
      .values({
        id: newId(),
        tenant_id: actor.tenantId,
        src: nodeId,
        dst: p.dst,
        kind: p.slot,
        origin: 'heuristic',
        confidence: p.confidence,
        review: 'unreviewed',
        evidence: json(p.evidence),
        extraction_id: null,
      })
      .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
      .execute();
  }

  // A newer version of a contract/policy/terms: what changed against the previous one.
  await linkVersions(tx, actor, nodeId);

  // Newsletters and notifications never create tasks.
  await applyTasks(tx, actor, nodeId, node.title, fields, fullText, origin, bulk);
  if (NOTE_TYPES.includes(node.type)) await linkMeetingForNode(tx, actor, nodeId);

  // Domain (Privat / Arbeit / Verein …) — for the node and the tasks derived from it.
  if (DOMAIN_TYPES.includes(node.type)) {
    const domains = await listDomainsTx(tx);
    await classifyDomain(tx, actor, nodeId, `${node.title ?? ''}\n${fullText}`, domains);
    const tasks = await tx
      .selectFrom('edge')
      .innerJoin('node as t', 't.id', 'edge.src')
      .select(['t.id', 't.title'])
      .where('edge.dst', '=', nodeId)
      .where('edge.kind', '=', 'due_for')
      .execute();
    for (const t of tasks) await classifyDomain(tx, actor, t.id, t.title ?? '', domains);
  }
}

async function upsertOrg(tx: Tx, actor: Actor, name: string): Promise<string> {
  const key = orgKey(name);
  const inserted = await tx
    .insertInto('node')
    .values({
      id: newId(),
      tenant_id: actor.tenantId,
      space_id: actor.spaceId,
      owner_id: actor.userId || null,
      type: 'org',
      title: name,
      source: 'org',
      source_ref: key,
      status: 'ready',
      props: json({ aliases: [name] }),
    })
    .onConflict((oc) => oc.columns(['tenant_id', 'source', 'source_ref']).where('source_ref', 'is not', null).doNothing())
    .returning('id')
    .executeTakeFirst();
  if (inserted) return inserted.id;
  return (await tx.selectFrom('node').select('id').where('source', '=', 'org').where('source_ref', '=', key).executeTakeFirstOrThrow()).id;
}

/**
 * Paper-to-action: the required actions become task nodes linked to the document (`due_for`).
 * Done or dismissed tasks are never recreated or changed by the pipeline.
 */
async function applyTasks(
  tx: Tx,
  actor: Actor,
  nodeId: string,
  title: string | null,
  fields: FieldRow[],
  text: string,
  origin: 'model' | 'heuristic',
  bulk = false,
): Promise<void> {
  const f = (key: string) => fields.find((x) => x.key === key);
  const actions = bulk ? [] : detectActions({
    text,
    docType: f('doc_type')?.value_text ?? null,
    title,
    ...(f('issuer')?.value_text ? { issuer: f('issuer')!.value_text! } : {}),
    ...(f('amount_gross')?.value_num ? { amount: Number(f('amount_gross')!.value_num) } : {}),
    ...(f('iban')?.value_text ? { iban: f('iban')!.value_text! } : {}),
    ...(iso(f('due_date')?.value_date ?? null) ? { dueDate: iso(f('due_date')!.value_date)! } : {}),
    ...(iso(f('response_deadline')?.value_date ?? null) ? { responseDeadline: iso(f('response_deadline')!.value_date)! } : {}),
    ...(iso(f('cancel_by')?.value_date ?? null) ? { cancelBy: iso(f('cancel_by')!.value_date)! } : {}),
    ...(iso(f('appointment')?.value_date ?? null) ? { appointment: iso(f('appointment')!.value_date)! } : {}),
    ...(f('price_old')?.value_num && f('price_new')?.value_num
      ? {
          priceChange: {
            from: Number(f('price_old')!.value_num),
            to: Number(f('price_new')!.value_num),
            ...(iso(f('price_effective')?.value_date ?? null) ? { effective: iso(f('price_effective')!.value_date)! } : {}),
          },
        }
      : {}),
  });

  const existing = await tx
    .selectFrom('node')
    .select(['id', 'source_ref', 'props', 'title'])
    // A task the person placed on the board is theirs now (invariant 5).
    .select((eb) => eb.exists(eb.selectFrom('task_board').select('task_board.node_id').whereRef('task_board.node_id', '=', 'node.id').where('task_board.origin', '=', 'user')).as('on_board'))
    .where('type', '=', 'task')
    .where('source', '=', 'action')
    .where('source_ref', 'like', `${nodeId}:%`)
    .execute();
  const byRef = new Map(existing.map((t) => [t.source_ref, t]));
  const wanted = new Set(actions.map((a) => `${nodeId}:${a.kind}`));

  for (const a of actions) {
    const ref = `${nodeId}:${a.kind}`;
    const current = byRef.get(ref);
    const props = (current?.props ?? {}) as Record<string, unknown>;
    if (current && (props.done || props.dismissed || props.userEdited)) continue;
    if (current) {
      await tx
        .updateTable('node')
        .set({ title: a.title, occurred_at: a.due ?? null, props: json({ ...props, kind: a.kind, confidence: a.confidence, quote: a.quote ?? null, titleParams: a.titleParams }), updated_at: new Date() })
        .where('id', '=', current.id)
        .execute();
      if (current.title !== a.title) await titleChangedInTx(tx, actor.tenantId, current.id);
      continue;
    }
    const taskId = newId();
    await tx
      .insertInto('node')
      .values({
        id: taskId,
        tenant_id: actor.tenantId,
        space_id: actor.spaceId,
        owner_id: actor.userId || null,
        type: 'task',
        title: a.title,
        occurred_at: a.due ?? null,
        source: 'action',
        source_ref: ref,
        status: 'ready',
        props: json({ kind: a.kind, done: false, confidence: a.confidence, quote: a.quote ?? null, origin, titleParams: a.titleParams }),
      })
      .execute();
    await tx
      .insertInto('edge')
      .values({ id: newId(), tenant_id: actor.tenantId, src: taskId, dst: nodeId, kind: 'due_for', origin: 'heuristic', confidence: a.confidence, review: 'unreviewed', evidence: json(a.quote ? [{ quote: a.quote }] : []), extraction_id: null })
      .execute();
  }
  // Actions that are no longer detected disappear — unless the user touched them.
  for (const t of existing) {
    const props = (t.props ?? {}) as Record<string, unknown>;
    if (!wanted.has(t.source_ref ?? '') && !props.done && !props.dismissed && !props.userEdited && !t.on_board) {
      await tx.deleteFrom('node').where('id', '=', t.id).execute();
    }
  }
}
