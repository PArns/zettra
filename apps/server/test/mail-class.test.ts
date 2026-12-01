import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ingest } from '../src/services/ingest.js';
import { openTasks } from '../src/services/assistant.js';
import { getNode } from '../src/services/nodes.js';
import { search } from '../src/services/search.js';
import { makeEml, setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('mailclass'));
});
afterAll(async () => {
  await close?.();
});

/** Runs the pipeline for a node and everything it enqueued (attachments, re-runs). */
async function settle() {
  for (let round = 0; round < 5; round++) {
    const pending = await ctx.db.selectFrom('node').select('id').where('status', 'in', ['ingesting']).execute();
    if (!pending.length) return;
    for (const p of pending) await runPipeline(ctx, actor.tenantId, p.id, true);
  }
}

async function mail(opts: Parameters<typeof makeEml>[0], props: Record<string, unknown> = {}) {
  const r = await ingest(ctx, actor, { bytes: makeEml(opts), filename: 'mail.eml', source: 'imap', props });
  await runPipeline(ctx, actor.tenantId, r.nodeId);
  await settle();
  return r.nodeId;
}

const invoiceBody = ['Rechnung Nr. 2026-118', 'Gesamtbetrag 49,90 €', 'Bitte zu zahlen bis 15.12.2026', 'IBAN DE02120300000000202051'].join('\n');
const api = () => createApi(ctx, actor);

describe('mail classification', () => {
  let spamId: string;

  it('spam: nothing derived — no fields, tasks or attachments — and hidden from search', async () => {
    spamId = await mail({
      subject: 'Rechnung Shop Express',
      body: invoiceBody,
      from: 'Shop Express <billing@shop-express.example>',
      messageId: '<spam-1@shop-express.example>',
      headers: { 'X-Spam-Flag': 'YES', 'X-Spam-Status': 'Yes, score=8.2' },
      attachment: { name: 'rechnung.txt', content: 'Rechnung 49,90 EUR' },
    });
    const d = (await getNode(ctx, actor, spamId))!;
    expect(d.node.mail_class).toBe('spam');
    expect(d.fields.map((f) => f.key)).toEqual(['mail_class']);
    expect(d.edges.filter((e) => e.kind === 'attachment_of')).toHaveLength(0);
    expect((await openTasks(ctx, actor)).filter((t) => t.docId === spamId)).toHaveLength(0);
    expect((await search(ctx, actor, { q: 'Shop Express' })).hits.some((h) => h.node.id === spamId)).toBe(false);
    expect((await search(ctx, actor, { q: 'Shop Express', includeSpam: true })).hits.some((h) => h.node.id === spamId)).toBe(true);
  });

  it('a mail from the same sender in the junk folder is spam too; a newsletter is bulk', async () => {
    const junk = await mail({ subject: 'Mahnung', body: invoiceBody, from: 'Shop Express <billing@shop-express.example>', messageId: '<spam-2@shop-express.example>' }, { folder: 'INBOX.Junk' });
    expect((await getNode(ctx, actor, junk))!.node.mail_class).toBe('spam');
    const news = await mail({ subject: 'Unser Newsletter', body: 'Angebote der Woche', from: 'news@laden.example', messageId: '<n-1@laden.example>', headers: { 'List-Unsubscribe': '<mailto:u@laden.example>' } });
    expect((await getNode(ctx, actor, news))!.node.mail_class).toBe('bulk');
  });

  it('"not spam" + remember sender: full re-run with tasks and attachments; the rule wins over headers', async () => {
    const res = await api().request(`/api/nodes/${spamId}/mail-class`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mailClass: 'normal', rememberSender: true }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { reclassified: number }).reclassified).toBe(1);
    await settle();

    const d = (await getNode(ctx, actor, spamId))!;
    expect(d.node.mail_class).toBe('normal');
    expect(d.fields.find((f) => f.key === 'mail_class')).toMatchObject({ origin: 'user', review: 'corrected' });
    expect(d.edges.filter((e) => e.kind === 'attachment_of')).toHaveLength(1);
    expect((await openTasks(ctx, actor)).some((t) => t.docId === spamId)).toBe(true);

    // The other mail from that sender followed the rule, despite the junk folder.
    const other = await ctx.db.selectFrom('node').select(['mail_class']).where('source_ref', '=', '<spam-2@shop-express.example>').executeTakeFirstOrThrow();
    expect(other.mail_class).toBe('normal');

    // A new mail with spam headers from that sender: the rule still wins.
    const next = await mail({ subject: 'Neue Rechnung', body: invoiceBody, from: 'billing@shop-express.example', messageId: '<spam-3@shop-express.example>', headers: { 'X-Spam-Flag': 'YES' } });
    expect((await getNode(ctx, actor, next))!.node.mail_class).toBe('normal');
  });

  it('a re-run (reused extraction) keeps the subject as title and the mail date', async () => {
    const id = await mail({ subject: 'Protokoll Vorstandssitzung', body: 'Anbei das Protokoll.', from: 'vorstand@verein.example', messageId: '<p-1@verein.example>', date: 'Mon, 23 Nov 2026 09:00:00 +0100' });
    await runPipeline(ctx, actor.tenantId, id);
    const n = (await getNode(ctx, actor, id))!.node;
    expect(n.title).toBe('Protokoll Vorstandssitzung');
    expect(new Date(n.occurred_at!).toISOString()).toBe('2026-11-23T08:00:00.000Z');
  });

  it('a manual "spam" verdict removes what was derived', async () => {
    const id = await mail({ subject: 'Zahlungsaufforderung', body: invoiceBody, from: 'kasse@verein.example', messageId: '<v-1@verein.example>' });
    expect((await openTasks(ctx, actor)).some((t) => t.docId === id)).toBe(true);
    await api().request(`/api/nodes/${id}/mail-class`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mailClass: 'spam' }) });
    await runPipeline(ctx, actor.tenantId, id);
    expect((await openTasks(ctx, actor)).some((t) => t.docId === id)).toBe(false);
    expect((await getNode(ctx, actor, id))!.node.mail_class).toBe('spam');
  });
});
