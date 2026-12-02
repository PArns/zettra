import { accountDomains } from '../connectors/accounts.js';
import { DEFAULT_DOMAINS, decideDomain, emailDomains, evidenceVotes, hintVotes, isFreemail, isGenericSignal, planMerge, type DomainVote, type ReviewState } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant, asSystem, type Tx } from '../db/db.js';

export type DomainMode = 'always' | 'mostly' | 'sometimes' | 'none';
/** "always" outweighs every other signal; user corrections on single items still win. */
const ACCOUNT_WEIGHT: Record<DomainMode, number> = { always: 1000, mostly: 5, sometimes: 1.5, none: 0 };
const MODE_LABEL: Record<DomainMode, string> = { always: 'immer', mostly: 'meistens', sometimes: 'eher', none: 'keine Angabe' };

/** Node types that carry a domain. Entities (orgs, people, tags) span domains and stay neutral. */
export const DOMAIN_TYPES = ['document', 'email', 'note', 'task', 'event', 'transcript', 'case', 'canvas'];

/** Edge kinds through which domain evidence flows. */
const EVIDENCE_KINDS = ['sender', 'recipient', 'mentions', 'tagged_with', 'related', 'attachment_of', 'reply_to', 'due_for', 'in_case'];

export interface DomainInfo {
  id: string;
  key: string;
  title: string;
  isDefault: boolean;
  rules: { emailDomains: string[]; keywords: string[]; entities: string[] };
}

export async function seedDomains(tx: Tx, actor: Actor): Promise<void> {
  for (const d of DEFAULT_DOMAINS) {
    await tx
      .insertInto('node')
      .values({
        id: newId(),
        tenant_id: actor.tenantId,
        space_id: actor.spaceId,
        owner_id: actor.userId || null,
        type: 'domain',
        title: d.title,
        source: 'seed',
        source_ref: `domain:${d.key}`,
        status: 'ready',
        props: json({ key: d.key, hints: d.hints, topics: d.topics, isDefault: !!d.isDefault, rules: { emailDomains: [], keywords: [], entities: [] } }),
      })
      .onConflict((oc) => oc.columns(['tenant_id', 'source', 'source_ref']).where('source_ref', 'is not', null).doNothing())
      .execute();
  }
}

export async function listDomainsTx(tx: Tx): Promise<DomainInfo[]> {
  const rows = await tx.selectFrom('node').select(['id', 'title', 'props']).where('type', '=', 'domain').where('deleted_at', 'is', null).orderBy('created_at').execute();
  return rows.map((r) => {
    const p = r.props as { key?: string; isDefault?: boolean; rules?: { emailDomains?: string[]; keywords?: string[]; entities?: string[] } };
    return {
      id: r.id,
      key: p.key ?? r.id,
      title: r.title ?? '',
      isDefault: !!p.isDefault,
      rules: { emailDomains: p.rules?.emailDomains ?? [], keywords: p.rules?.keywords ?? [], entities: p.rules?.entities ?? [] },
    };
  });
}

export async function listDomains(ctx: AppContext, actor: Actor) {
  return withTenant(ctx.db, actor, async (tx) => {
    const domains = await listDomainsTx(tx);
    const counts = await sql<{ dst: string; n: number }>`
      select e.dst, count(*)::int as n from edge e join node n on n.id = e.src and n.deleted_at is null
      where e.kind = 'in_domain' and e.review <> 'rejected' and n.type in ('document','email','note') group by e.dst`.execute(tx);
    const byId = new Map(counts.rows.map((c) => [c.dst, c.n]));
    return domains.map((d) => ({ ...d, count: byId.get(d.id) ?? 0 }));
  });
}

/** Resolves a domain key from the API to its node id (undefined = no filter). */
export async function domainIdForKey(tx: Tx, key: string | undefined): Promise<string | undefined> {
  if (!key || key === 'all') return undefined;
  const row = await tx.selectFrom('node').select('id').where('type', '=', 'domain').where(sql<boolean>`props->>'key' = ${key}`).executeTakeFirst();
  return row?.id ?? '00000000-0000-0000-0000-000000000000';
}

/** SQL predicate: node `alias` belongs to domain `domainId`. */
export function inDomainSql(alias: string, domainId: string) {
  return sql<boolean>`exists (select 1 from edge de where de.src = ${sql.ref(`${alias}.id`)} and de.kind = 'in_domain' and de.dst = ${domainId} and de.review <> 'rejected')`;
}

/**
 * The user's own person nodes: recipients of most e-mails. Their address is in every mail and
 * carries no domain signal, so they are ignored when learning.
 */
export async function selfPersonIds(tx: Tx): Promise<Set<string>> {
  const rows = await sql<{ id: string }>`
    with mails as (select count(*)::float as n from node where type = 'email' and deleted_at is null)
    select e.dst as id
    from edge e join node m on m.id = e.src and m.type = 'email' and m.deleted_at is null, mails
    where e.kind = 'recipient'
    group by e.dst, mails.n
    having count(distinct e.src) >= 2 and count(distinct e.src) >= 0.6 * mails.n`.execute(tx);
  return new Set(rows.rows.map((r) => r.id));
}

/** Collects domain votes for one node from rules, its graph neighbourhood, keywords and topics. */
export async function domainVotes(tx: Tx, nodeId: string, domains: DomainInfo[], text: string): Promise<DomainVote[]> {
  const byId = new Map(domains.map((d) => [d.id, d]));
  const votes: DomainVote[] = [];

  // 1) Neighbourhood: documents connected through the same entity (org, person, tag …) or directly.
  const neighbor = await sql<{ entity_id: string; entity_title: string | null; entity_type: string; entity_personal: string | null; domain_id: string; direct: boolean; confirmed: number; unreviewed: number; decided: Date[] | null }>`
    with ent as (
      select case when e.src = ${nodeId} then e.dst else e.src end as id, e.kind
      from edge e
      where (e.src = ${nodeId} or e.dst = ${nodeId}) and e.kind in (${sql.join(EVIDENCE_KINDS)}) and e.review <> 'rejected'
    ),
    direct as (
      select ent.id as entity_id, ent.id as doc_id, true as direct from ent
      join node n on n.id = ent.id and n.type in (${sql.join(DOMAIN_TYPES)})
    ),
    via as (
      select ent.id as entity_id, case when e2.src = ent.id then e2.dst else e2.src end as doc_id, false as direct
      from ent
      join node en on en.id = ent.id and en.type in ('org', 'person', 'tag', 'topic')
      join edge e2 on (e2.src = ent.id or e2.dst = ent.id) and e2.kind in (${sql.join(EVIDENCE_KINDS)}) and e2.review <> 'rejected'
      where en.type <> 'topic' or ent.kind = 'tagged_with'
    ),
    docs as (select * from direct union all select * from via)
    select d.entity_id, x.title as entity_title, x.type as entity_type,
           case when x.visibility = 'personal' then x.owner_id::text end as entity_personal, de.dst as domain_id, bool_or(d.direct) as direct,
           count(*) filter (where de.review in ('confirmed','corrected') or de.origin = 'user')::int as confirmed,
           count(*) filter (where de.review = 'unreviewed' and de.origin <> 'user')::int as unreviewed,
           array_agg(de.updated_at) filter (where de.review in ('confirmed','corrected') or de.origin = 'user') as decided
    from docs d
    join node x on x.id = d.entity_id
    join edge de on de.src = d.doc_id and de.kind = 'in_domain' and de.review <> 'rejected'
    where d.doc_id <> ${nodeId}
    group by d.entity_id, x.title, x.type, x.visibility, x.owner_id, de.dst`.execute(tx);
  // A reason names a personal item only on that person's own personal node (reasons are shown).
  const me = await tx.selectFrom('node').select(['visibility', 'owner_id']).where('id', '=', nodeId).executeTakeFirst();
  const titleOf = (r: { entity_title: string | null; entity_personal: string | null }) =>
    r.entity_personal && !(me?.visibility === 'personal' && me.owner_id === r.entity_personal) ? '🔒' : r.entity_title;
  const self = await selfPersonIds(tx);
  const byEntity = new Map<string, typeof neighbor.rows>();
  for (const r of neighbor.rows) byEntity.set(r.entity_id, [...(byEntity.get(r.entity_id) ?? []), r]);
  for (const r of neighbor.rows) {
    const domain = byId.get(r.domain_id);
    if (!domain || self.has(r.entity_id)) continue;
    const group = byEntity.get(r.entity_id)!;
    const base = group.some((g) => g.direct) ? 1.5 : 1;
    const weight = evidenceVotes(group.map((g) => ({ domain: g.domain_id, confirmed: g.confirmed, unreviewed: g.unreviewed, decidedAt: g.decided })), base).get(r.domain_id) ?? 0;
    if (weight <= 0) continue;
    const n = r.confirmed + r.unreviewed;
    votes.push({
      domain: domain.key,
      weight,
      source: 'neighbor',
      reason: r.direct
        ? `Verknüpft mit „${titleOf(r) ?? 'Dokument'}“ (${domain.title})`
        : `${n} ${n === 1 ? 'Eintrag' : 'Einträge'} zu „${titleOf(r) ?? r.entity_type}“ ${n === 1 ? 'ist' : 'sind'} ${domain.title}`,
    });
  }

  // 2) E-mail domains of the people involved: explicit rules (strong) and learned colleagues.
  const people = await sql<{ emails: string[] | null }>`
    select array(select jsonb_array_elements_text(coalesce(p.props->'emails', '[]'::jsonb))) as emails
    from edge e join node p on p.id = e.dst and p.type = 'person'
    where e.src = ${nodeId} and e.kind in ('sender', 'recipient')
      and not (p.id = any(${[...self]}::uuid[]))`.execute(tx);
  const mailDomains = emailDomains(people.rows.flatMap((r) => r.emails ?? []));
  for (const md of mailDomains) {
    for (const d of domains) {
      if (d.rules.emailDomains.map((x) => x.toLowerCase()).includes(md)) {
        votes.push({ domain: d.key, weight: 4, source: 'rule', reason: `Regel: @${md} → ${d.title}` });
      }
    }
    const learned = await sql<{ domain_id: string; n: number; decided: Date[] }>`
      select de.dst as domain_id, count(distinct m.id)::int as n, array_agg(de.updated_at) as decided
      from node p
      join edge pe on pe.dst = p.id and pe.kind in ('sender','recipient')
      join node m on m.id = pe.src and m.id <> ${nodeId} and m.deleted_at is null
      join edge de on de.src = m.id and de.kind = 'in_domain' and (de.review in ('confirmed','corrected') or de.origin = 'user')
      where p.type = 'person' and exists (select 1 from jsonb_array_elements_text(coalesce(p.props->'emails','[]'::jsonb)) x where x like ${'%@' + md})
      group by de.dst`.execute(tx);
    const learnedWeights = evidenceVotes(learned.rows.map((l) => ({ domain: l.domain_id, confirmed: l.n, unreviewed: 0, decidedAt: l.decided })));
    for (const l of learned.rows) {
      const d = byId.get(l.domain_id);
      if (d) votes.push({ domain: d.key, weight: learnedWeights.get(l.domain_id) ?? 0, source: 'email_domain', reason: `@${md}: ${l.n} bestätigte ${d.title}-Mails` });
    }
  }

  // 2a) The connector account it came from, with the strength the user chose:
  //     always (decides alone) · mostly (strong prior) · sometimes (weak hint) · none.
  //     With several domains the strength applies to each of them: "always" then means "one of
  //     these" — the other signals decide between them, no other domain can win.
  const acc = await sql<{ name: string; config: Record<string, unknown> }>`
    select a.name, a.config
    from node n join account a on a.id::text = n.props->>'accountId'
    where n.id = ${nodeId}`.execute(tx);
  for (const a of acc.rows) {
    const mode = ((a.config.domainMode as string | undefined) ?? 'mostly') as DomainMode;
    if (mode === 'none') continue;
    const picked = accountDomains(a.config).map((k) => domains.find((x) => x.key === k)).filter((d): d is NonNullable<typeof d> => !!d);
    for (const d of picked) {
      votes.push({ domain: d.key, weight: ACCOUNT_WEIGHT[mode], source: 'account', reason: `Konto „${a.name}“ → ${picked.map((x) => x.title).join(' / ')} (${MODE_LABEL[mode]})` });
    }
  }

  // 2b) Entity rules: "Acme GmbH → Arbeit", "Turnverein → Verein".
  const ruleEntities = domains.flatMap((d) => d.rules.entities.map((id) => ({ id, d })));
  if (ruleEntities.length) {
    const linked = await sql<{ id: string; title: string | null }>`
      select x.id, x.title from edge e join node x on x.id = case when e.src = ${nodeId} then e.dst else e.src end
      where (e.src = ${nodeId} or e.dst = ${nodeId}) and e.review <> 'rejected'
        and x.id in (${sql.join(ruleEntities.map((r) => r.id))})`.execute(tx);
    for (const l of linked.rows) {
      for (const r of ruleEntities.filter((x) => x.id === l.id)) {
        votes.push({ domain: r.d.key, weight: 4, source: 'rule', reason: `Regel: ${l.title ?? 'Eintrag'} → ${r.d.title}` });
      }
    }
  }

  // 3) Rule keywords, generic hints and topic priors.
  const lower = text.toLowerCase();
  for (const d of domains) {
    const kw = d.rules.keywords.filter((k) => k && lower.includes(k.toLowerCase()));
    if (kw.length) votes.push({ domain: d.key, weight: 3, source: 'rule', reason: `Regel: „${kw[0]}“ → ${d.title}` });
  }
  const topicKeys = (
    await sql<{ key: string }>`
      select t.props->>'key' as key from edge e join node t on t.id = e.dst and t.type = 'topic'
      where e.src = ${nodeId} and e.kind = 'about_topic' and e.review <> 'rejected'`.execute(tx)
  ).rows.map((r) => r.key);
  const seeds = DEFAULT_DOMAINS.filter((s) => domains.some((d) => d.key === s.key));
  votes.push(...hintVotes(text, topicKeys, seeds));
  return votes;
}

/** Classifies one node and writes its `in_domain` edge (user decisions are never overridden). */
export async function classifyDomain(tx: Tx, actor: Actor, nodeId: string, text: string, domains?: DomainInfo[]): Promise<string | undefined> {
  const all = domains ?? (await listDomainsTx(tx));
  if (all.length === 0) return undefined;
  const fallback = all.find((d) => d.isDefault)?.key ?? all[0]!.key;
  const decision = decideDomain(await domainVotes(tx, nodeId, all, text), fallback);
  const target = all.find((d) => d.key === decision.domain)!;

  const existing = await tx.selectFrom('edge').select(['id', 'dst', 'review', 'origin']).where('src', '=', nodeId).where('kind', '=', 'in_domain').execute();
  const plan = planMerge(
    existing.map((e) => ({ id: e.id, identity: `in_domain:${e.dst}`, slot: 'in_domain', review: e.review as ReviewState, origin: e.origin })),
    [{ identity: `in_domain:${target.id}`, slot: 'in_domain' }],
    { managedSlots: ['in_domain'] },
  );
  // A confirmed/corrected or user-set domain wins over any new guess; an agent proposal waits for the user.
  if (existing.some((e) => e.origin === 'user' || e.review === 'confirmed' || e.review === 'corrected' || (e.origin === 'agent' && e.review === 'unreviewed'))) return undefined;
  if (plan.remove.length) await tx.deleteFrom('edge').where('id', 'in', plan.remove).execute();
  const evidence = json(decision.reasons.map((reason) => ({ reason })));
  for (const u of plan.update) {
    await tx.updateTable('edge').set({ confidence: decision.confidence, evidence, updated_at: new Date() }).where('id', '=', u.id).execute();
  }
  for (const _p of plan.insert) {
    await tx
      .insertInto('edge')
      .values({ id: newId(), tenant_id: actor.tenantId, src: nodeId, dst: target.id, kind: 'in_domain', origin: 'heuristic', confidence: decision.confidence, review: 'unreviewed', evidence, extraction_id: null })
      .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
      .execute();
  }
  return target.key;
}

async function nodeText(tx: Tx, nodeId: string): Promise<string> {
  const rows = await tx.selectFrom('chunk').select('text').where('node_id', '=', nodeId).orderBy('ord').limit(20).execute();
  const node = await tx.selectFrom('node').select(['title']).where('id', '=', nodeId).executeTakeFirst();
  return [node?.title ?? '', ...rows.map((r) => r.text)].join('\n');
}

/**
 * The user sets a node's domain. The decision is stored as confirmed user fact + feedback, and
 * related unreviewed nodes are re-classified right away, so one correction teaches the graph.
 * An agent (MCP) only proposes: its edge is `agent`/`unreviewed`, replaces machine guesses only,
 * never a user decision, records no feedback and teaches nothing (invariant 13).
 */
export async function setDomain(
  ctx: AppContext,
  actor: Actor,
  nodeId: string,
  domainKey: string,
  origin: 'user' | 'agent' = 'user',
): Promise<{ reclassified: number } | { refused: string } | undefined> {
  return withTenant(ctx.db, actor, async (tx) => {
    const domains = await listDomainsTx(tx);
    const target = domains.find((d) => d.key === domainKey);
    if (!target) return undefined;
    const existing = await tx.selectFrom('edge').select(['id', 'dst', 'review', 'origin']).where('src', '=', nodeId).where('kind', '=', 'in_domain').execute();
    const decided = (e: (typeof existing)[number]) => e.origin === 'user' || e.review === 'confirmed' || e.review === 'corrected';
    if (origin === 'agent') {
      if (existing.some(decided)) return { refused: 'the user decided this domain — not changed' };
      if (existing.some((e) => e.dst === target.id && e.review === 'rejected')) return { refused: 'the user rejected this domain before — not re-created' };
      const guesses = existing.filter((e) => e.review === 'unreviewed' && e.dst !== target.id).map((e) => e.id);
      if (guesses.length) await tx.deleteFrom('edge').where('id', 'in', guesses).execute();
      await tx
        .insertInto('edge')
        .values({ id: newId(), tenant_id: actor.tenantId, src: nodeId, dst: target.id, kind: 'in_domain', origin: 'agent', confidence: 0.6, review: 'unreviewed', evidence: json([{ agent: 'mcp-agent', reason: 'Vorschlag eines Agenten' }]), extraction_id: null })
        .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doUpdateSet({ origin: 'agent', updated_at: new Date() }))
        .execute();
      return { reclassified: 0 };
    }
    // Saying the same thing again is not a new decision (no second feedback row).
    if (existing.some((e) => e.dst === target.id && decided(e) && e.review !== 'rejected') && existing.every((e) => e.dst === target.id || e.review === 'rejected')) return { reclassified: 0 };
    for (const e of existing) {
      if (e.dst !== target.id && e.review !== 'rejected') await tx.updateTable('edge').set({ review: 'rejected', updated_at: new Date() }).where('id', '=', e.id).execute();
    }
    await tx
      .insertInto('edge')
      .values({ id: newId(), tenant_id: actor.tenantId, src: nodeId, dst: target.id, kind: 'in_domain', origin: 'user', confidence: 1, review: 'confirmed', evidence: json([{ reason: 'Von dir gesetzt' }]), extraction_id: null })
      .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doUpdateSet({ origin: 'user', review: 'confirmed', confidence: 1, updated_at: new Date() }))
      .execute();
    const previous = existing.find((e) => e.review !== 'rejected');
    await tx
      .insertInto('feedback')
      .values({
        id: newId(),
        tenant_id: actor.tenantId,
        user_id: actor.userId,
        target_type: 'domain',
        target_id: nodeId,
        verdict: previous?.dst === target.id ? 'correct' : 'wrong',
        previous: json({ domain: domains.find((d) => d.id === previous?.dst)?.key ?? null }),
        correction: json({ domain: domainKey }),
        note: null,
      })
      .execute();

    // Propagate: nodes within two hops that still carry a machine guess.
    const related = await sql<{ id: string }>`
      with recursive walk(id, depth) as (
        select ${nodeId}::uuid, 0
        union
        select case when e.src = w.id then e.dst else e.src end, w.depth + 1
        from walk w join edge e on (e.src = w.id or e.dst = w.id) and e.kind in (${sql.join(EVIDENCE_KINDS)}) and e.review <> 'rejected'
        where w.depth < 2
      )
      select distinct n.id from walk w join node n on n.id = w.id
      where n.id <> ${nodeId} and n.type in (${sql.join(DOMAIN_TYPES)}) and n.deleted_at is null
        and not exists (select 1 from edge x where x.src = n.id and x.kind = 'in_domain' and (x.origin = 'user' or x.review in ('confirmed','corrected')))
      limit 100`.execute(tx);
    let reclassified = 0;
    for (const r of related.rows) {
      const before = await tx.selectFrom('edge').select('dst').where('src', '=', r.id).where('kind', '=', 'in_domain').where('review', '<>', 'rejected').executeTakeFirst();
      await classifyDomain(tx, actor, r.id, await nodeText(tx, r.id), domains);
      const after = await tx.selectFrom('edge').select('dst').where('src', '=', r.id).where('kind', '=', 'in_domain').where('review', '<>', 'rejected').executeTakeFirst();
      if (before?.dst !== after?.dst) reclassified++;
    }
    return { reclassified };
  });
}

/**
 * Sets a domain's rules (explicit user action, invariant 14). Freemail domains are refused (they say
 * nothing about a life domain), and a rule moves: the same e-mail domain, keyword or entity is
 * removed from every other domain, so the latest explicit rule wins and rules never conflict.
 */
export async function updateDomainRules(ctx: AppContext, actor: Actor, key: string, rules: { emailDomains?: string[]; keywords?: string[]; entities?: string[] }) {
  return withTenant(ctx.db, actor, async (tx) => {
    const all = await listDomainsTx(tx);
    const d = all.find((x) => x.key === key);
    if (!d) return false;
    const next = {
      emailDomains: [...new Set((rules.emailDomains ?? d.rules.emailDomains).map((x) => x.trim().toLowerCase().replace(/^@/, '')).filter((x) => x && !isFreemail(x)))],
      keywords: [...new Set((rules.keywords ?? d.rules.keywords).map((x) => x.trim()).filter(Boolean))],
      entities: [...new Set(rules.entities ?? d.rules.entities)],
    };
    const writeRules = async (id: string, r: DomainInfo['rules']) => {
      const node = await tx.selectFrom('node').select('props').where('id', '=', id).executeTakeFirstOrThrow();
      await tx.updateTable('node').set({ props: json({ ...(node.props as Record<string, unknown>), rules: r }), updated_at: new Date() }).where('id', '=', id).execute();
    };
    await writeRules(d.id, next);
    const kw = new Set(next.keywords.map((k) => k.toLowerCase()));
    for (const o of all) {
      if (o.id === d.id) continue;
      const pruned = {
        emailDomains: o.rules.emailDomains.filter((x) => !next.emailDomains.includes(x)),
        keywords: o.rules.keywords.filter((x) => !kw.has(x.toLowerCase())),
        entities: o.rules.entities.filter((x) => !next.entities.includes(x)),
      };
      if (JSON.stringify(pruned) !== JSON.stringify(o.rules)) await writeRules(o.id, pruned);
    }
    return true;
  });
}

/** Creates a new domain (e.g. "Nebenjob", "Ehrenamt"). */
export async function createDomain(ctx: AppContext, actor: Actor, title: string) {
  const key = title.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40);
  return withTenant(ctx.db, actor, async (tx) => {
    await tx
      .insertInto('node')
      .values({
        id: newId(),
        tenant_id: actor.tenantId,
        space_id: actor.spaceId,
        owner_id: actor.userId || null,
        type: 'domain',
        title,
        source: 'seed',
        source_ref: `domain:${key}`,
        status: 'ready',
        props: json({ key, hints: [], topics: [], isDefault: false, rules: { emailDomains: [], keywords: [], entities: [] } }),
      })
      .onConflict((oc) => oc.columns(['tenant_id', 'source', 'source_ref']).where('source_ref', 'is not', null).doNothing())
      .execute();
    return key;
  });
}

/** Domain onboarding state lives in tenant.settings (tenant rows are not RLS-scoped). */
export async function onboardingState(ctx: AppContext, actor: Actor): Promise<{ domainsDone: boolean }> {
  const t = await ctx.db.selectFrom('tenant').select('settings').where('id', '=', actor.tenantId).executeTakeFirst();
  return { domainsDone: !!(t?.settings as { onboarding?: { domainsDone?: boolean } } | undefined)?.onboarding?.domainsDone };
}

export async function completeOnboarding(ctx: AppContext, actor: Actor): Promise<void> {
  const t = await ctx.db.selectFrom('tenant').select('settings').where('id', '=', actor.tenantId).executeTakeFirstOrThrow();
  const settings = { ...(t.settings as Record<string, unknown>) };
  settings.onboarding = { ...((settings.onboarding as Record<string, unknown>) ?? {}), domainsDone: true };
  await ctx.db.updateTable('tenant').set({ settings: json(settings) }).where('id', '=', actor.tenantId).execute();
}

/** Keeps only the chosen domains (by key); others are soft-deleted with their edges ignored. */
export async function chooseDomains(ctx: AppContext, actor: Actor, keys: string[], newTitles: string[]) {
  for (const title of newTitles) if (title.trim()) await createDomain(ctx, actor, title.trim());
  const created = newTitles.map((t) => t.trim().toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40));
  const keep = new Set([...keys, ...created]);
  await withTenant(ctx.db, actor, async (tx) => {
    for (const d of await listDomainsTx(tx)) {
      if (!keep.has(d.key)) await tx.updateTable('node').set({ deleted_at: new Date() }).where('id', '=', d.id).execute();
    }
  });
  return listDomains(ctx, actor);
}

export interface LearningSuggestion {
  kind: 'email_domain' | 'org' | 'person' | 'tag';
  /** Node id for entities, the domain name for e-mail domains. */
  ref: string;
  label: string;
  count: number;
  /** Current majority domain of the linked documents (machine guess), if any. */
  guess: string | null;
  /** Domain this signal is already a rule for. */
  ruleFor: string | null;
  /**
   * The linked entries are spread over several domains (no domain has ¾ of them): a rule from this
   * signal would overfit ("rechnung", a freemail-like hub). Shown with a warning, still the user's call.
   */
  generic: boolean;
}

/**
 * "What can Zia learn from?" — the strongest signals in the existing graph (frequent e-mail
 * domains, organisations, people, tags), each with the current guess. The user turns them into
 * rules with one click.
 */
export async function learningSuggestions(ctx: AppContext, actor: Actor): Promise<LearningSuggestion[]> {
  return withTenant(ctx.db, actor, async (tx) => {
    const domains = await listDomainsTx(tx);
    const keyOf = new Map(domains.map((d) => [d.id, d.key]));
    const self = [...(await selfPersonIds(tx))];
    // Newsletters and spam teach nothing: they are not counted as signals.
    const entities = await sql<{ id: string; type: string; title: string; count: number; guess: string | null; top: number | null; judged: number | null }>`
      select x.id, x.type, x.title, count(distinct n.id)::int as count, dist.guess, dist.top, dist.judged
      from node x
      join edge e on (e.dst = x.id or e.src = x.id) and e.kind in ('sender','recipient','mentions','tagged_with') and e.review <> 'rejected'
      join node n on n.id = case when e.src = x.id then e.dst else e.src end and n.type in ('document','email','note') and n.deleted_at is null
        and n.mail_class is distinct from 'spam' and coalesce((n.props->>'bulk')::boolean, false) = false
      left join lateral (
        select (array_agg(c.dst::text order by c.n desc))[1] as guess, max(c.n)::int as top, sum(c.n)::int as judged
        from (select de.dst, count(*) as n from edge e2
              join edge de on de.src = case when e2.src = x.id then e2.dst else e2.src end and de.kind = 'in_domain' and de.review <> 'rejected'
              where (e2.src = x.id or e2.dst = x.id) and e2.review <> 'rejected'
              group by de.dst) c
      ) dist on true
      where x.type in ('org','person','tag') and x.deleted_at is null and x.title is not null
        and not (x.id = any(${self}::uuid[]))
      group by x.id, x.type, x.title, dist.guess, dist.top, dist.judged
      order by count(distinct n.id) desc
      limit 40`.execute(tx);
    const people = await sql<{ emails: string[] | null; n: number }>`
      select array(select jsonb_array_elements_text(coalesce(p.props->'emails','[]'::jsonb))) as emails, count(e.id)::int as n
      from node p join edge e on e.dst = p.id and e.kind in ('sender','recipient')
      join node m on m.id = e.src and m.deleted_at is null and m.mail_class is distinct from 'spam' and coalesce((m.props->>'bulk')::boolean, false) = false
      where p.type = 'person' and not (p.id = any(${self}::uuid[])) group by p.id`.execute(tx);
    const domainCounts = new Map<string, number>();
    for (const p of people.rows) for (const d of emailDomains(p.emails ?? [])) domainCounts.set(d, (domainCounts.get(d) ?? 0) + p.n);
    const ruleForEmail = (md: string) => domains.find((d) => d.rules.emailDomains.includes(md))?.key ?? null;
    const ruleForEntity = (id: string) => domains.find((d) => d.rules.entities.includes(id))?.key ?? null;
    const out: LearningSuggestion[] = [...domainCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([md, count]) => ({ kind: 'email_domain' as const, ref: md, label: `@${md}`, count, guess: null, ruleFor: ruleForEmail(md), generic: false }));
    for (const e of entities.rows) {
      out.push({
        kind: e.type as 'org' | 'person' | 'tag',
        ref: e.id,
        label: e.title,
        count: e.count,
        guess: e.guess ? (keyOf.get(e.guess) ?? null) : null,
        ruleFor: ruleForEntity(e.id),
        generic: isGenericSignal(e.top ?? 0, e.judged ?? 0),
      });
    }
    return out;
  });
}

/** Applies chosen suggestions as rules and re-classifies everything not decided by the user. */
export async function applyLearning(
  ctx: AppContext,
  actor: Actor,
  assignments: Array<{ kind: LearningSuggestion['kind']; ref: string; domain: string }>,
): Promise<{ reclassified: number }> {
  const domains = await withTenant(ctx.db, actor, (tx) => listDomainsTx(tx));
  for (const d of domains) {
    const mine = assignments.filter((a) => a.domain === d.key);
    const others = new Set(assignments.filter((a) => a.domain !== d.key).map((a) => a.ref));
    await updateDomainRules(ctx, actor, d.key, {
      emailDomains: [...d.rules.emailDomains.filter((x) => !others.has(x)), ...mine.filter((a) => a.kind === 'email_domain').map((a) => a.ref)],
      entities: [...d.rules.entities.filter((x) => !others.has(x)), ...mine.filter((a) => a.kind !== 'email_domain').map((a) => a.ref)],
    });
  }
  return reclassifyAll(ctx, actor);
}

export async function reclassifyAll(ctx: AppContext, actor: Actor, limit = 5000): Promise<{ reclassified: number }> {
  // Tenant-wide maintenance (rules changed): also personal items of others; nothing is returned but a count.
  return withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => {
    const domains = await listDomainsTx(tx);
    const nodes = await sql<{ id: string; dst: string | null }>`
      select n.id, (select e.dst::text from edge e where e.src = n.id and e.kind = 'in_domain' and e.review <> 'rejected' limit 1) as dst
      from node n
      where n.type in (${sql.join(DOMAIN_TYPES)}) and n.deleted_at is null
        and not exists (select 1 from edge x where x.src = n.id and x.kind = 'in_domain' and (x.origin = 'user' or x.review in ('confirmed','corrected')))
      order by n.created_at
      limit ${limit}`.execute(tx);
    let changed = 0;
    // Two passes: the first assignments become evidence for the second (label propagation).
    for (let pass = 0; pass < 2; pass++) {
      for (const n of nodes.rows) {
        await classifyDomain(tx, actor, n.id, await nodeText(tx, n.id), domains);
      }
    }
    for (const n of nodes.rows) {
      const after = await tx.selectFrom('edge').select('dst').where('src', '=', n.id).where('kind', '=', 'in_domain').where('review', '<>', 'rejected').executeTakeFirst();
      if ((after?.dst ?? null) !== n.dst) changed++;
    }
    return { reclassified: changed };
  });
}
