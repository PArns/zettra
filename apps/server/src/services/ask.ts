import {
  ASK_PROMPT_VERSION,
  buildAskPrompt,
  extractiveAnswer,
  parseQuestion,
  questionTerms,
  validateCitations,
  type AskSource,
  type QuestionIntent,
} from '@zettra/core';
import { sql } from 'kysely';
import type { ModelCallReport, PrivacyPolicy } from '../ai/model-router.js';
import type { Actor, AppContext } from '../context.js';
import { newId, withTenant } from '../db/db.js';
import { inDomainSql } from './domains.js';
import { contracts, ledger, openTasks } from './jarvis.js';
import { search } from './search.js';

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
  /** facts = answered from typed fields (SQL); llm / extractive = from document passages. */
  mode: 'facts' | 'llm' | 'extractive' | 'none';
  model?: string;
  privacy?: string;
}

const eur = (n: number) => `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const dmy = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('de-DE', { timeZone: 'UTC' });

/**
 * "Answers with proof" (design doc §18 #4). Questions about deadlines, tasks, costs and
 * contracts are answered from typed fields with SQL — never LLM arithmetic. Everything else
 * is retrieval-augmented with validated citations; without a model the answer is extractive.
 */
export async function ask(ctx: AppContext, actor: Actor, question: string, domainId?: string): Promise<AskResult> {
  const intent = parseQuestion(question);
  const base = { question, intent: intent.kind };

  if (intent.kind === 'tasks' || intent.kind === 'deadlines') {
    const tasks = await openTasks(ctx, actor, undefined, domainId);
    // "Was muss ich tun" = everything open (most urgent first); "Fristen" = within the horizon.
    const limitDate = intent.kind === 'deadlines' ? new Date(Date.now() + intent.horizonDays * 86400000).toISOString().slice(0, 10) : '9999-12-31';
    const relevant = tasks.filter((t) => (intent.kind === 'tasks' ? true : !!t.due && t.due <= limitDate)).slice(0, 8);
    if (relevant.length === 0) return { ...base, answer: 'Aktuell steht nichts an. 🎉', citations: [], mode: 'facts' };
    const citations: Citation[] = [];
    const lines = relevant.map((t) => {
      let ref = '';
      if (t.docId) {
        citations.push({ n: citations.length + 1, nodeId: t.docId, title: t.docTitle ?? t.title });
        ref = ` [${citations.length}]`;
      }
      const when = t.bucket === 'overdue' ? `überfällig seit ${dmy(t.due!)}` : t.due ? `bis ${dmy(t.due)}` : 'ohne Datum';
      return `• ${t.title} – ${when}${ref}`;
    });
    return { ...base, answer: lines.join('\n'), citations, mode: 'facts' };
  }

  if (intent.kind === 'fixed_costs') {
    const l = await ledger(ctx, actor, domainId);
    if (l.items.length === 0) return { ...base, answer: 'Ich habe noch keine wiederkehrenden Kosten erkannt.', citations: [], mode: 'facts' };
    const citations = l.items.slice(0, 10).map((i, idx) => ({ n: idx + 1, nodeId: i.nodeId, title: i.title ?? i.issuer ?? 'Dokument' }));
    const lines = l.items.slice(0, 10).map((i, idx) => `• ${i.issuer ?? i.title}: ${eur(i.monthly)}/Monat [${idx + 1}]`);
    return {
      ...base,
      answer: `Deine erkannten Fixkosten: ${eur(l.monthlyTotal)} im Monat (${eur(l.yearlyTotal)} im Jahr).\n${lines.join('\n')}`,
      citations,
      mode: 'facts',
    };
  }

  if (intent.kind === 'contracts') {
    const list = (await contracts(ctx, actor, domainId)).slice(0, 10);
    if (list.length === 0) return { ...base, answer: 'Ich habe noch keine Verträge mit Laufzeit oder Kündigungsfrist erkannt.', citations: [], mode: 'facts' };
    const citations = list.map((c, idx) => ({ n: idx + 1, nodeId: c.nodeId, title: c.title ?? c.issuer ?? 'Vertrag' }));
    const lines = list.map(
      (c, idx) =>
        `• ${c.issuer ?? c.title}: ${c.cancelBy ? `kündbar bis ${dmy(c.cancelBy)}${c.daysLeft !== null && c.daysLeft >= 0 ? ` (noch ${c.daysLeft} Tage)` : ''}` : c.notice ? `Kündigungsfrist ${c.notice}` : 'Laufzeit erkannt'}${c.monthly ? `, ${eur(c.monthly)}/Monat` : ''} [${idx + 1}]`,
    );
    return { ...base, answer: lines.join('\n'), citations, mode: 'facts' };
  }

  if (intent.kind === 'spending') {
    const rows = await withTenant(ctx.db, actor.tenantId, async (tx) =>
      (
        await sql<{ id: string; title: string | null; amount: string; date: Date | null }>`
          select n.id, n.title, a.value_num as amount, coalesce(dd.value_date, n.occurred_at) as date
          from node n
          join node_field a on a.node_id = n.id and a.key = 'amount_gross' and a.review <> 'rejected'
          left join node_field dd on dd.node_id = n.id and dd.key = 'document_date' and dd.review <> 'rejected'
          left join node_field iss on iss.node_id = n.id and iss.key = 'issuer' and iss.review <> 'rejected'
          where n.deleted_at is null
            and ${intent.year ? sql<boolean>`extract(year from coalesce(dd.value_date, n.occurred_at)) = ${intent.year}` : sql<boolean>`true`}
            and ${
              intent.topicKeys.length
                ? sql<boolean>`exists (select 1 from edge e join node t on t.id = e.dst where e.src = n.id and e.kind = 'about_topic' and e.review <> 'rejected' and t.props->>'key' in (${sql.join(intent.topicKeys)}))`
                : sql<boolean>`true`
            }
            and ${
              intent.terms.length
                ? sql<boolean>`(${sql.join(
                    intent.terms.map((t) => sql`(n.title ilike ${'%' + t + '%'} or iss.value_text ilike ${'%' + t + '%'})`),
                    sql` or `,
                  )})`
                : sql<boolean>`true`
            }
            and ${domainId ? inDomainSql('n', domainId) : sql<boolean>`true`}
          order by date desc nulls last
          limit 500`.execute(tx)
      ).rows,
    );
    if (rows.length === 0) return { ...base, answer: 'Dazu habe ich keine Beträge in deinen Dokumenten gefunden.', citations: [], mode: 'facts' };
    const total = rows.reduce((s, r) => s + Number(r.amount), 0);
    const citations = rows.slice(0, 8).map((r, i) => ({ n: i + 1, nodeId: r.id, title: r.title ?? 'Dokument' }));
    const lines = rows.slice(0, 8).map((r, i) => `• ${r.title ?? 'Dokument'}${r.date ? ` (${dmy(r.date.toISOString().slice(0, 10))})` : ''}: ${eur(Number(r.amount))} [${i + 1}]`);
    return {
      ...base,
      answer: `Summe: ${eur(total)} aus ${rows.length} ${rows.length === 1 ? 'Dokument' : 'Dokumenten'}${intent.year ? ` in ${intent.year}` : ''}.\n${lines.join('\n')}${rows.length > 8 ? `\n… und ${rows.length - 8} weitere` : ''}`,
      citations,
      mode: 'facts',
    };
  }

  // ---- retrieval-augmented answer ------------------------------------------------------------
  // Questions are matched on their key terms with OR (a question rarely repeats the document's words).
  const terms = questionTerms(question);
  const query = terms.length ? terms.join(' or ') : question;
  const hits = await search(ctx, actor, { q: query, limit: 6, types: ['document', 'email', 'note', 'transcript'], ...(domainId ? { domainId } : {}) });
  if (hits.hits.length === 0) return { ...base, answer: 'Dazu habe ich in deinen Unterlagen nichts gefunden.', citations: [], mode: 'none' };

  const ids = hits.hits.map((h) => h.node.id);
  const passages = await withTenant(ctx.db, actor.tenantId, async (tx) =>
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
      title: h.node.title ?? 'Dokument',
      date: h.node.occurredAt ? new Date(h.node.occurredAt).toISOString().slice(0, 10) : null,
      text: p.text,
      nodeId: h.node.id,
      chunkId: p.chunk_id,
      anchor: p.anchor,
      restricted: p.restricted,
    });
  }

  // Privacy per fact (§18 #12): sources about local-only topics never go to a cloud model.
  const policy: PrivacyPolicy = sources.some((s) => s.restricted) ? 'local_only' : ctx.platform.policyFor(actor.tenantId);
  const toCitations = (used: number[], quoteFor?: (n: number) => string | undefined) =>
    used.map((n) => {
      const s = sources.find((x) => x.n === n)!;
      const quote = quoteFor?.(n);
      return { n, nodeId: s.nodeId, title: s.title, chunkId: s.chunkId, anchor: s.anchor, ...(quote ? { quote } : {}) };
    });

  if (ctx.router.llmAvailable(policy)) {
    try {
      const raw = await ctx.router.chatText(buildAskPrompt(question, sources), {
        purpose: 'ask',
        policy,
        tenantId: actor.tenantId,
        promptVersion: ASK_PROMPT_VERSION,
        report: (r: ModelCallReport) => logRun(ctx, actor, r),
      });
      const { answer, used } = validateCitations(raw, sources.map((s) => s.n));
      if (answer) {
        const llm = ctx.router.describeLlm();
        return {
          ...base,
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
  const ex = extractiveAnswer(question, sources);
  if (!ex.answer) {
    return { ...base, answer: 'Ich habe passende Dokumente gefunden, aber keine eindeutige Stelle. Schau in die Quellen:', citations: toCitations(sources.slice(0, 3).map((s) => s.n)), mode: 'extractive' };
  }
  return { ...base, answer: ex.answer, citations: toCitations(ex.used, (n) => ex.quotes[n]), mode: 'extractive' };
}

async function logRun(ctx: AppContext, actor: Actor, r: ModelCallReport) {
  await withTenant(ctx.db, actor.tenantId, (tx) =>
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
