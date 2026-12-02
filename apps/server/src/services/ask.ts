import { can } from './groups.js';
import {
  buildZiaPrompt,
  extractRememberTags,
  guessMemoryKind,
  parseMemoryCommand,
  toMemoryText,
  ZIA_PROMPT_VERSION,
  extractiveAnswer,
  parseQuestion,
  DOC_TYPE_WORDS,
  fmtMoney,
  foldWord,
  parseSearchQuery,
  validateCitations,
  type AskSource,
  type Locale,
  type QuestionIntent,
} from '@zettra/core';
import { sql } from 'kysely';
import type { ModelCallReport, PrivacyPolicy } from '../ai/model-router.js';
import type { Actor, AppContext } from '../context.js';
import { newId, withTenant } from '../db/db.js';
import { inDomainSql } from './domains.js';
import { contracts, ledger, openTasks } from './assistant.js';
import { search } from './search.js';
import { amountRowsSql, filterSql, resolveTagNames, sumByCurrency, visibleTags, withDescendants, type NodeFilter } from './tags.js';
import { timezoneOf } from '../pipeline/meeting-actions.js';
import { forgetByText, listMemories, recall, remember } from './memory.js';
import { formats, messages } from '../i18n.js';

export interface Citation {
  n: number;
  nodeId: string;
  title: string;
  chunkId?: string;
  quote?: string;
  anchor?: unknown;
}

export interface AskResult {
  question: string;
  intent: QuestionIntent['kind'];
  answer: string;
  citations: Citation[];
  /** facts = answered from typed fields (SQL); llm / extractive = from document passages; memory = Zia's memory. */
  mode: 'facts' | 'llm' | 'extractive' | 'none' | 'memory';
  /** Memories Zia used for the answer, and the ones she noted from it (unreviewed). */
  memories?: Array<{ id: string; text: string; review: string }>;
  noted?: Array<{ id: string; text: string }>;
  model?: string;
  privacy?: string;
  /** Without a model: the best matches as cards, their amounts and dates from typed fields (invariant 12). */
  results?: AskCard[];
}

export interface AskCard {
  nodeId: string;
  type: string;
  title: string;
  date: string | null;
  amount: number | null;
  due: string | null;
}


/**
 * "Answers with proof" (design doc §18 #4). Questions about deadlines, tasks, costs and
 * contracts are answered from typed fields with SQL — never LLM arithmetic. Everything else
 * is retrieval-augmented with validated citations; without a model the answer is extractive.
 */
export async function ask(ctx: AppContext, actor: Actor, question: string, domainId?: string, locale: Locale = 'de'): Promise<AskResult> {
  const m = messages(locale);
  const { money: eur, day: dmy } = formats(locale);
  // ---- Zia's memory: "merk dir …", "vergiss …", "was weißt du über …" ----------------------------
  const command = parseMemoryCommand(question);
  if (command) {
    const baseM = { question, intent: 'retrieval' as const, citations: [], mode: 'memory' as const };
    if (command.kind === 'remember') {
      const text = toMemoryText(command.text);
      const r = await remember(ctx, actor, { text, kind: guessMemoryKind(command.text), origin: 'user', evidence: { question } });
      return { ...baseM, answer: r.status === 'strengthened' ? m.alreadyKnew(r.memory!.text) : m.remembered(r.memory?.text ?? text), memories: r.memory ? [{ id: r.memory.id, text: r.memory.text, review: r.memory.review }] : [] };
    }
    if (command.kind === 'forget') {
      const f = await forgetByText(ctx, actor, command.text);
      if (f && 'ambiguous' in f) {
        return { ...baseM, answer: `${m.forgetWhich()}\n${f.ambiguous.map((x) => `• ${x.text}`).join('\n')}`, memories: f.ambiguous.map((x) => ({ id: x.id, text: x.text, review: x.review })) };
      }
      return { ...baseM, answer: f ? m.forgot(f.text) : m.nothingToForget(), memories: f ? [{ id: f.id, text: f.text, review: 'rejected' }] : [] };
    }
    const found = command.about ? await recall(ctx, actor, command.about, { limit: 10, budget: 3000 }) : (await listMemories(ctx, actor)).slice(0, 15);
    if (!found.length) return { ...baseM, answer: m.recallNone(), memories: [] };
    const lines = found.map((x) => `• ${x.text}${x.review === 'confirmed' ? '' : ` ${m.unconfirmed()}`}`);
    return { ...baseM, answer: `${m.recallIntro(command.about)}\n${lines.join('\n')}`, memories: found.map((x) => ({ id: x.id, text: x.text, review: x.review })) };
  }

  const intent = parseQuestion(question);
  const base = { question, intent: intent.kind };

  if (intent.kind === 'tasks' || intent.kind === 'deadlines') {
    const tasks = await openTasks(ctx, actor, undefined, domainId, locale);
    // "Was muss ich tun" = everything open (most urgent first); "Fristen" = within the horizon.
    const limitDate = intent.kind === 'deadlines' ? new Date(Date.now() + intent.horizonDays * 86400000).toISOString().slice(0, 10) : '9999-12-31';
    const relevant = tasks.filter((t) => (intent.kind === 'tasks' ? true : !!t.due && t.due <= limitDate)).slice(0, 8);
    if (relevant.length === 0) return { ...base, answer: m.nothingOpen(), citations: [], mode: 'facts' };
    const citations: Citation[] = [];
    const lines = relevant.map((t) => {
      let ref = '';
      if (t.docId) {
        citations.push({ n: citations.length + 1, nodeId: t.docId, title: t.docTitle ?? t.title });
        ref = ` [${citations.length}]`;
      }
      const when = t.bucket === 'overdue' ? m.overdueSince(dmy(t.due!)) : t.due ? m.until(dmy(t.due)) : m.noDate();
      return `• ${t.title} – ${when}${ref}`;
    });
    return { ...base, answer: lines.join('\n'), citations, mode: 'facts' };
  }

  if (intent.kind === 'fixed_costs') {
    const l = await ledger(ctx, actor, domainId);
    if (l.items.length === 0) return { ...base, answer: m.noFixedCosts(), citations: [], mode: 'facts' };
    const citations = l.items.slice(0, 10).map((i, idx) => ({ n: idx + 1, nodeId: i.nodeId, title: i.title ?? i.issuer ?? m.document() }));
    const lines = l.items.slice(0, 10).map((i, idx) => `• ${i.issuer ?? i.title}: ${eur(i.monthly)}${m.perMonth()} [${idx + 1}]`);
    return {
      ...base,
      answer: `${m.fixedCostsAnswer(eur(l.monthlyTotal), eur(l.yearlyTotal))}\n${lines.join('\n')}`,
      citations,
      mode: 'facts',
    };
  }

  if (intent.kind === 'contracts') {
    const list = (await contracts(ctx, actor, domainId)).slice(0, 10);
    if (list.length === 0) return { ...base, answer: m.noContracts(), citations: [], mode: 'facts' };
    const citations = list.map((c, idx) => ({ n: idx + 1, nodeId: c.nodeId, title: c.title ?? c.issuer ?? m.contract() }));
    const lines = list.map(
      (c, idx) =>
        `• ${c.issuer ?? c.title}: ${c.cancelBy ? m.cancellableUntil(dmy(c.cancelBy), c.daysLeft) : c.notice ? m.noticePeriod(c.notice) : m.termFound()}${c.monthly ? `, ${eur(c.monthly)}${m.perMonth()}` : ''} [${idx + 1}]`,
    );
    return { ...base, answer: lines.join('\n'), citations, mode: 'facts' };
  }

  if (intent.kind === 'spending') {
    // "Was habe ich 2025 für Arztrechnungen ausgegeben?" is the search "Arztrechnungen 2025": the same
    // tag/type/period filter (descendants included) and the same counted amounts (invariant 12).
    const rows = await withTenant(ctx.db, actor, async (tx) => {
      const tagRows = await visibleTags(tx, 'de');
      const p = parseSearchQuery(question, new Date(), { tagNames: tagRows.filter((t) => t.type === 'topic' || t.described || t.byUser).map((t) => t.title), typeWords: DOC_TYPE_WORDS });
      const tags = resolveTagNames(tagRows, p.tags ?? []).filter((r) => r.ids.length);
      // Topics named by their keywords ("Arzt" → Gesundheit) when no tag is named outright.
      if (!tags.length && intent.topicKeys.length) {
        const ids = tagRows.filter((t) => t.type === 'topic' && intent.topicKeys.includes(t.key ?? '')).map((t) => t.id);
        if (ids.length) tags.push({ name: intent.topicKeys.join(','), ids, members: withDescendants(tagRows, ids), title: null });
      }
      const used = new Set([...tags.map((r) => foldWord(r.name)), ...Object.values(DOC_TYPE_WORDS).flat().map(foldWord)]);
      const terms = intent.terms.filter((t) => !used.has(foldWord(t)));
      const year = intent.year;
      const filter: NodeFilter = {
        tags,
        types: p.types ?? [],
        ...(year ? { range: { from: `${year}-01-01`, to: `${year + 1}-01-01` } } : {}),
        tz: await timezoneOf(tx, actor),
      };
      const set = sql`select n.id from node n
        left join node_field iss on iss.node_id = n.id and iss.key = 'issuer' and iss.review <> 'rejected'
        where ${filterSql('n', filter)}
          and ${terms.length ? sql<boolean>`(${sql.join(terms.map((t) => sql`(n.title ilike ${'%' + t + '%'} or iss.value_text ilike ${'%' + t + '%'})`), sql` or `)})` : sql<boolean>`true`}
          and ${domainId ? inDomainSql('n', domainId) : sql<boolean>`true`}`;
      return (await amountRowsSql(set).execute(tx)).rows.sort((x, y) => (y.occurred_at?.getTime() ?? 0) - (x.occurred_at?.getTime() ?? 0));
    });
    if (rows.length === 0) return { ...base, answer: m.noAmounts(), citations: [], mode: 'facts' };
    const money = (n: number, cur: string) => (cur === 'EUR' ? eur(n) : fmtMoney(n, locale, cur));
    const total = sumByCurrency(rows).map((x) => money(x.amount, x.currency)).join(' · ');
    const citations = rows.slice(0, 8).map((r, i) => ({ n: i + 1, nodeId: r.id, title: r.title ?? m.document() }));
    const lines = rows.slice(0, 8).map((r, i) => `• ${r.title ?? m.document()}${r.occurred_at ? ` (${dmy(r.occurred_at.toISOString().slice(0, 10))})` : ''}: ${money(Number(r.amount), r.currency)} [${i + 1}]`);
    return {
      ...base,
      answer: `${m.sum(total, rows.length, intent.year)}\n${lines.join('\n')}${rows.length > 8 ? `\n${m.andMore(rows.length - 8)}` : ''}`,
      citations,
      mode: 'facts',
    };
  }

  // ---- retrieval-augmented answer ------------------------------------------------------------
  // Questions are matched on their key terms with OR (a question rarely repeats the document's words);
  // "letzten Monat" or "November" in the question filters by date.
  const terms = parseSearchQuery(question).terms;
  const query = terms.length ? terms.join(' or ') : question;
  const hits = await search(ctx, actor, { q: question, match: 'any', limit: 6, types: ['document', 'email', 'note', 'transcript'], ...(domainId ? { domainId } : {}) });
  if (hits.hits.length === 0) return { ...base, answer: m.nothingFound(), citations: [], mode: 'none' };

  const ids = hits.hits.map((h) => h.node.id);
  const passages = await withTenant(ctx.db, actor, async (tx) =>
    (
      await sql<{ node_id: string; chunk_id: string; text: string; anchor: unknown; restricted: boolean }>`
        select distinct on (c.node_id) c.node_id, c.id as chunk_id, c.text, c.anchor,
          exists (select 1 from edge e join node t on t.id = e.dst
                  where e.src = c.node_id and e.kind = 'about_topic' and e.review <> 'rejected'
                    and t.props->>'key' in (${sql.join(ctx.config.LOCAL_ONLY_TOPICS.length ? ctx.config.LOCAL_ONLY_TOPICS : ['-'])})) as restricted
        from chunk c
        where c.node_id in (${sql.join(ids)})
        order by c.node_id,
          ts_rank_cd(c.tsv, websearch_to_tsquery('german', ${query}) || websearch_to_tsquery('simple', ${query})) desc, c.ord`.execute(tx)
    ).rows,
  );
  const byNode = new Map(passages.map((p) => [p.node_id, p]));
  const sources: Array<AskSource & { nodeId: string; chunkId: string; anchor: unknown; restricted: boolean }> = [];
  for (const h of hits.hits) {
    const p = byNode.get(h.node.id);
    if (!p) continue;
    sources.push({
      n: sources.length + 1,
      title: h.node.title ?? m.document(),
      date: h.node.occurredAt ? new Date(h.node.occurredAt).toISOString().slice(0, 10) : null,
      text: p.text,
      nodeId: h.node.id,
      chunkId: p.chunk_id,
      anchor: p.anchor,
      restricted: p.restricted,
    });
  }

  // What Zia remembers about the user, relevant to this question. Only confirmed memories: what
  // Zia (or an agent) proposed is not used until the person confirmed it.
  const memories = await recall(ctx, actor, question, { limit: 8, budget: 1500, confirmedOnly: true });
  // Privacy per fact (§18 #12): sources — and memories about documents — on local-only topics never go to a cloud model.
  const memoryRestricted = await restrictedSubjects(ctx, actor, memories.map((x) => x.subjectId).filter((x): x is string => !!x));
  const policy: PrivacyPolicy = sources.some((s) => s.restricted) || memoryRestricted || !(await can(ctx, actor, 'cloud_ai')) ? 'local_only' : ctx.platform.policyFor(actor.tenantId);
  const toCitations = (used: number[], quoteFor?: (n: number) => string | undefined) =>
    used.map((n) => {
      const s = sources.find((x) => x.n === n)!;
      const quote = quoteFor?.(n);
      return { n, nodeId: s.nodeId, title: s.title, chunkId: s.chunkId, anchor: s.anchor, ...(quote ? { quote } : {}) };
    });

  if (ctx.router.llmAvailable(policy)) {
    try {
      const raw = await ctx.router.chatText(
        buildZiaPrompt(question, sources, memories.map((x, i) => ({ n: i + 1, text: x.text, kind: x.kind, review: x.review })), new Date().toISOString().slice(0, 10)),
        {
          purpose: 'ask',
          policy,
          tenantId: actor.tenantId,
          promptVersion: ZIA_PROMPT_VERSION,
          report: (r: ModelCallReport) => logRun(ctx, actor, r),
        },
      );
      // Zia may note something worth remembering; it lands unreviewed (never a rule on its own).
      const { answer: withoutTags, memories: proposed } = extractRememberTags(raw);
      const usedMemories = memories.filter((_x, i) => withoutTags.includes(`[M${i + 1}]`));
      const { answer, used } = validateCitations(withoutTags.replace(/\s*\[M\d+(?:\s*,\s*M\d+)*\]/g, ''), sources.map((s) => s.n));
      const noted: Array<{ id: string; text: string }> = [];
      for (const p of proposed) {
        // Into the asker's own scope (not tenant-shared) and unreviewed until they confirm it.
        const r = await remember(ctx, actor, { text: p.text, kind: p.kind, origin: 'zia', personal: true, evidence: { question } });
        if (r.status === 'created' && r.memory) noted.push({ id: r.memory.id, text: r.memory.text });
      }
      if (answer) {
        const llm = ctx.router.describeLlm();
        return {
          ...base,
          ...(usedMemories.length ? { memories: usedMemories.map((x) => ({ id: x.id, text: x.text, review: x.review })) } : {}),
          ...(noted.length ? { noted } : {}),
          answer,
          citations: toCitations(used, (n) => sources.find((s) => s.n === n)!.text.slice(0, 240)),
          mode: 'llm',
          ...(llm.model ? { model: llm.model } : {}),
          privacy: policy,
        };
      }
    } catch (err) {
      console.warn('[ask] model failed, answering extractively:', (err as Error).message);
    }
  }
  // Without a model the answer is what was found: cards with typed facts, not stitched quotes.
  const results: AskCard[] = hits.hits.slice(0, 5).map((h) => ({
    nodeId: h.node.id,
    type: h.node.type,
    title: h.node.title ?? m.document(),
    date: h.node.occurredAt ? new Date(h.node.occurredAt).toISOString().slice(0, 10) : null,
    amount: h.meta?.amount ?? null,
    due: h.meta?.due ?? null,
  }));
  const ex = extractiveAnswer(question, sources);
  if (!ex.answer) {
    return { ...base, answer: m.noClearPassage(), citations: toCitations(sources.slice(0, 3).map((s) => s.n)), mode: 'extractive', results };
  }
  return { ...base, answer: ex.answer, citations: toCitations(ex.used, (n) => ex.quotes[n]), mode: 'extractive', results };
}

/** True when one of these nodes is about a local-only topic (LOCAL_ONLY_TOPICS). */
async function restrictedSubjects(ctx: AppContext, actor: Actor, ids: string[]): Promise<boolean> {
  if (!ids.length) return false;
  const row = await withTenant(ctx.db, actor, async (tx) =>
    (
      await sql<{ restricted: boolean }>`
        select exists (select 1 from edge e join node t on t.id = e.dst
                       where e.src in (${sql.join(ids)}) and e.kind = 'about_topic' and e.review <> 'rejected'
                         and t.props->>'key' in (${sql.join(ctx.config.LOCAL_ONLY_TOPICS.length ? ctx.config.LOCAL_ONLY_TOPICS : ['-'])})) as restricted`.execute(tx)
    ).rows[0],
  );
  return row?.restricted === true;
}

async function logRun(ctx: AppContext, actor: Actor, r: ModelCallReport) {
  await withTenant(ctx.db, actor, (tx) =>
    tx
      .insertInto('model_run')
      .values({
        id: newId(),
        tenant_id: actor.tenantId,
        purpose: r.purpose,
        provider: r.provider,
        model: r.model,
        prompt_version: r.promptVersion ?? null,
        input_tokens: r.inputTokens ?? null,
        output_tokens: r.outputTokens ?? null,
        latency_ms: r.latencyMs,
        ok: r.ok,
        error: r.error ?? null,
        cost_usd: r.costUsd ?? 0,
      })
      .execute(),
  ).catch(() => {});
}
