import { foldWord, planMerge, type Enrichment, type ReviewState } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor } from '../context.js';
import { json, newId, type Tx } from '../db/db.js';
import { suggestSupertags } from '../services/supertags.js';
import { describedTags, matchDescribed, memberKind, SCAN_STEP } from '../services/tags.js';

type Origin = 'model' | 'heuristic';

/** Letter-head facts that make no sense on a note the user wrote. */
const NOT_FOR_NOTES = new Set(['issuer', 'sender', 'recipient']);

interface FieldProposal {
  identity: string;
  slot: string;
  key: string;
  valueText?: string;
  valueNum?: number;
  valueDate?: string;
  confidence: number;
  quote?: string;
}

interface EdgeProposal {
  identity: string;
  slot: string;
  dst: string;
  confidence: number;
  evidence: unknown[];
}

function isIsoDate(v: string | undefined): v is string {
  return !!v && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v));
}

function fieldIdentity(key: string, v: { text?: string | null; num?: number | string | null; date?: string | Date | null }): string {
  const value =
    v.text ?? (v.num !== null && v.num !== undefined ? String(Number(v.num)) : null) ??
    (v.date ? new Date(v.date).toISOString().slice(0, 10) : '');
  return `${key}=${value}`;
}

/**
 * Writes an enrichment result into the graph ("automatic first, correct later", §5.3):
 * new facts are active immediately as `unreviewed`, user decisions are never overwritten,
 * rejected facts are not re-created (planMerge in @zettra/core).
 */
export async function applyEnrichment(
  tx: Tx,
  actor: Actor,
  nodeId: string,
  e: Enrichment,
  origin: Origin,
  extractionId: string,
  hints: { fallbackTitle?: string; occurredAt?: string; text?: string },
): Promise<void> {
  const node = await tx.selectFrom('node').select(['title', 'summary', 'occurred_at', 'props', 'type']).where('id', '=', nodeId).executeTakeFirstOrThrow();
  const props = (node.props ?? {}) as Record<string, unknown>;

  // ---- node attributes ------------------------------------------------------------------
  const title =
    props.titleSource === 'user'
      ? node.title
      : (node.type === 'email' ? hints.fallbackTitle : undefined) ??
        (origin === 'model' ? e.title : undefined) ??
        hints.fallbackTitle ??
        e.title ??
        node.title;
  // A note's first sentence is its title, without the full stop.
  const cleanTitle = node.type === 'note' && props.titleSource !== 'user' ? title?.replace(/(?<!\.)\.$/, '') ?? null : title;
  const summary = props.summarySource === 'user' ? node.summary : (e.summary ?? node.summary);
  const date = hints.occurredAt ?? (isIsoDate(e.documentDate ?? undefined) ? e.documentDate! : undefined);
  await tx
    .updateTable('node')
    .set({
      title: cleanTitle,
      summary,
      lang: e.language,
      ...(props.dateSource !== 'user' && date ? { occurred_at: date } : {}),
      updated_at: new Date(),
    })
    .where('id', '=', nodeId)
    .execute();

  // ---- typed fields ---------------------------------------------------------------------
  const proposals: FieldProposal[] = [];
  if (e.docType) {
    proposals.push({ identity: fieldIdentity('doc_type', { text: e.docType }), slot: 'doc_type', key: 'doc_type', valueText: e.docType, confidence: e.docTypeConfidence });
  }
  if (isIsoDate(e.documentDate ?? undefined)) {
    proposals.push({ identity: fieldIdentity('document_date', { date: e.documentDate! }), slot: 'document_date', key: 'document_date', valueDate: e.documentDate!, confidence: 0.7 });
  }
  for (const f of e.fields) {
    // The user wrote a note themselves: there is no issuer or sender to extract from it.
    if (node.type === 'note' && NOT_FOR_NOTES.has(f.key)) continue;
    const hasText = f.valueText !== undefined && f.valueText !== '';
    const hasNum = f.valueNum !== undefined && Number.isFinite(f.valueNum);
    const hasDate = isIsoDate(f.valueDate);
    if (Number(hasText) + Number(hasNum) + Number(hasDate) !== 1) continue;
    const identity = fieldIdentity(f.key, {
      ...(hasText ? { text: f.valueText! } : {}),
      ...(hasNum ? { num: f.valueNum! } : {}),
      ...(hasDate ? { date: f.valueDate! } : {}),
    });
    if (proposals.some((p) => p.identity === identity)) continue;
    proposals.push({
      identity,
      slot: f.key,
      key: f.key,
      ...(hasText ? { valueText: f.valueText! } : {}),
      ...(hasNum ? { valueNum: f.valueNum! } : {}),
      ...(hasDate ? { valueDate: f.valueDate! } : {}),
      confidence: f.confidence,
      ...(f.quote ? { quote: f.quote } : {}),
    });
  }

  const existingFields = await tx
    .selectFrom('node_field')
    .select(['id', 'key', 'value_text', 'value_num', 'value_date', 'review', 'origin'])
    .where('node_id', '=', nodeId)
    .execute();
  const fieldPlan = planMerge(
    existingFields.map((f) => ({
      id: f.id,
      identity: fieldIdentity(f.key, { text: f.value_text, num: f.value_num, date: f.value_date }),
      slot: f.key,
      review: f.review as ReviewState,
      origin: f.origin,
    })),
    proposals,
    {
      managedSlots: [
        ...new Set([...proposals.map((p) => p.slot), ...existingFields.filter((f) => f.origin === 'model' || f.origin === 'heuristic').map((f) => f.key)]),
      ],
    },
  );
  if (fieldPlan.remove.length) await tx.deleteFrom('node_field').where('id', 'in', fieldPlan.remove).execute();
  for (const u of fieldPlan.update) {
    await tx
      .updateTable('node_field')
      .set({
        confidence: u.proposal.confidence,
        origin,
        extraction_id: extractionId,
        evidence: json(u.proposal.quote ? [{ quote: u.proposal.quote }] : []),
        updated_at: new Date(),
      })
      .where('id', '=', u.id)
      .execute();
  }
  for (const p of fieldPlan.insert) {
    await tx
      .insertInto('node_field')
      .values({
        id: newId(),
        tenant_id: actor.tenantId,
        node_id: nodeId,
        key: p.key,
        value_text: p.valueText ?? null,
        value_num: p.valueNum ?? null,
        value_date: p.valueDate ?? null,
        value_node: null,
        value_bool: null,
        origin,
        confidence: p.confidence,
        review: 'unreviewed',
        extraction_id: extractionId,
        evidence: json(p.quote ? [{ quote: p.quote }] : []),
      })
      .execute();
  }

  // ---- topics + tags as edges ---------------------------------------------------------
  const topicRows = await tx
    .selectFrom('node')
    .select(['id', sql<string>`props->>'key'`.as('key')])
    .where('type', '=', 'topic')
    .where('deleted_at', 'is', null)
    .execute();
  const topicByKey = new Map(topicRows.map((t) => [t.key, t.id]));

  const edgeProposals: EdgeProposal[] = [];
  for (const t of e.topics) {
    const dst = topicByKey.get(t.key);
    if (!dst) continue;
    edgeProposals.push({ identity: `about_topic:${dst}`, slot: 'about_topic', dst, confidence: t.confidence, evidence: [] });
  }
  // A tag the model coins for a personal item is itself personal (its name tells what the item is
  // about); it becomes shared once a shared item, or a second person, has it too.
  const src = await tx.selectFrom('node').select(['visibility', 'owner_id']).where('id', '=', nodeId).executeTakeFirst();
  const personalOwner = src?.visibility === 'personal' ? src.owner_id : null;
  // The user's described tags (shared, or this owner's own): the model was offered them by name, and
  // without a model their description's keywords suggest them (invariant 14: never a rule, only unreviewed).
  const described = await describedTags(tx, src?.visibility === 'personal' ? (src.owner_id ?? null) : null);
  const describedByName = new Map(described.map((t) => [foldWord(t.title), t]));
  const propose = (kind: string, dst: string, confidence: number, evidence: unknown[]) => {
    if (!edgeProposals.some((p) => p.identity === `${kind}:${dst}`)) edgeProposals.push({ identity: `${kind}:${dst}`, slot: kind, dst, confidence, evidence });
  };
  for (const tag of e.tags) {
    const name = tag.name.trim().toLowerCase();
    if (!name) continue;
    const own = describedByName.get(foldWord(name));
    if (own) {
      propose(memberKind(own.type), own.id, tag.confidence, [{ reason: 'tag description', via: origin }]);
      continue;
    }
    const dst = await tagNode(tx, actor, name, personalOwner);
    if (edgeProposals.some((p) => p.identity === `tagged_with:${dst}`)) continue;
    edgeProposals.push({ identity: `tagged_with:${dst}`, slot: 'tagged_with', dst, confidence: tag.confidence, evidence: [] });
  }
  // Keywords only stand in for a model: with one, the model weighed the descriptions already.
  if (hints.text && origin === 'heuristic') for (const m of matchDescribed(hints.text, described)) propose(memberKind(m.tag.type), m.tag.id, m.confidence, [{ reason: 'description keywords', hits: m.hits }]);

  const existingEdges = await tx
    .selectFrom('edge')
    .select(['id', 'kind', 'dst', 'review', 'origin', 'evidence'])
    .where('src', '=', nodeId)
    .where('kind', 'in', ['about_topic', 'tagged_with'])
    .execute();
  // Suggestions of a tag's own scan wait for the user; a re-run of this node does not withdraw them.
  const fromScan = (x: { evidence: unknown }) => Array.isArray(x.evidence) && x.evidence.some((v) => (v as { source?: string } | null)?.source === SCAN_STEP);
  const edgePlan = planMerge(
    existingEdges.map((x) => ({ id: x.id, identity: `${x.kind}:${x.dst}`, slot: x.kind, review: x.review as ReviewState, origin: fromScan(x) ? 'agent' : x.origin })),
    edgeProposals,
    { managedSlots: ['about_topic', 'tagged_with'] },
  );
  if (edgePlan.remove.length) await tx.deleteFrom('edge').where('id', 'in', edgePlan.remove).execute();
  for (const u of edgePlan.update) {
    await tx
      .updateTable('edge')
      .set({ confidence: u.proposal.confidence, origin, extraction_id: extractionId, updated_at: new Date() })
      .where('id', '=', u.id)
      .execute();
  }
  for (const p of edgePlan.insert) {
    await tx
      .insertInto('edge')
      .values({
        id: newId(),
        tenant_id: actor.tenantId,
        src: nodeId,
        dst: p.dst,
        kind: p.slot,
        origin,
        confidence: p.confidence,
        review: 'unreviewed',
        evidence: json(p.evidence),
        extraction_id: extractionId,
      })
      .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
      .execute();
  }

  // ---- supertag from the effective doc_type (user corrections included) -------------------
  await suggestSupertags(tx, actor, nodeId, origin, extractionId);
}

export async function tagNode(tx: Tx, actor: Actor, name: string, personalOwner: string | null): Promise<string> {
  const rows = await tx
    .selectFrom('node')
    .select(['id', 'visibility', 'owner_id', 'summary', 'source'])
    .where('type', '=', 'tag')
    .where('deleted_at', 'is', null)
    .where(sql<boolean>`lower(title) = ${name} or props->'aliases' ? ${name}`)
    .orderBy('created_at')
    .execute();
  // A tag the item's audience already sees: a shared one, or the owner's own personal one.
  const fits = rows.find((r) => r.visibility === 'shared') ?? (personalOwner ? rows.find((r) => r.visibility === 'personal' && r.owner_id === personalOwner) : undefined);
  if (fits) return fits.id;
  // A bare keyword the model coined for someone's personal item becomes shared once a shared item or
  // a second person has it too. A tag a person made or described never does — its name and
  // description are theirs; the item gets a separate tag of the same name instead.
  const coined = rows.find((r) => r.visibility === 'personal' && r.source === 'model' && !r.summary?.trim());
  if (coined) {
    await tx.updateTable('node').set({ visibility: 'shared' }).where('id', '=', coined.id).execute();
    return coined.id;
  }
  const id = newId();
  const sourceRef = rows.length ? `tag:${name}:${personalOwner ?? 'shared'}` : `tag:${name}`;
  const inserted = await tx
    .insertInto('node')
    .values({
      id,
      tenant_id: actor.tenantId,
      space_id: actor.spaceId,
      owner_id: personalOwner ?? (actor.userId || null),
      ...(personalOwner ? { visibility: 'personal' as const } : {}),
      type: 'tag',
      title: name,
      source: 'model',
      source_ref: sourceRef,
      status: 'ready',
      props: json({ createdBy: 'model', review: 'unreviewed' }),
    })
    .onConflict((oc) => oc.columns(['tenant_id', 'source', 'source_ref']).where('source_ref', 'is not', null).doNothing())
    .returning('id')
    .executeTakeFirst();
  if (inserted) return inserted.id;
  const row = await tx.selectFrom('node').select('id').where('source', '=', 'model').where('source_ref', '=', sourceRef).executeTakeFirstOrThrow();
  return row.id;
}
