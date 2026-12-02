import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { dashboard } from '../src/services/dashboard.js';
import { ingest } from '../src/services/ingest.js';
import { getNode, neighbors, reviewEdge, reviewField, reviewQueue, updateNode } from '../src/services/nodes.js';
import { search } from '../src/services/search.js';
import { makeEml, makePdf, setupTestApp } from './helpers.js';

const INVOICE = [
  'Telekom Deutschland GmbH',
  'Rechnung für Ihren Mobilfunk Vertrag',
  'Rechnungsdatum: 03.11.2026',
  'Rechnungsnummer: RE-2026-0042',
  'Gesamtbetrag 39,95 €',
  'Zahlbar bis 17.12.2030',
  'IBAN DE89 3704 0044 0532 0130 00',
  'Mit freundlichen Grüßen',
].join('\n');

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('integration'));
});
afterAll(async () => {
  await close?.();
});

async function ingestAndRun(bytes: Uint8Array, filename: string, a: Actor = actor) {
  const r = await ingest(ctx, a, { bytes, filename, source: 'upload' });
  await runPipeline(ctx, a.tenantId, r.nodeId);
  return r.nodeId;
}

describe('Briefkasten → pipeline', () => {
  let invoiceId: string;

  it('processes a text invoice heuristically into fields, topics and chunks', async () => {
    invoiceId = await ingestAndRun(new TextEncoder().encode(INVOICE), 'scan_0001.txt');
    const d = (await getNode(ctx, actor, invoiceId))!;
    expect(d.node.status).toBe('ready');
    expect(d.node.title).toBe('Telekom Deutschland GmbH');
    expect(d.node.occurred_at?.toISOString().slice(0, 10)).toBe('2026-11-03');
    const fields = Object.fromEntries(d.fields.map((f) => [f.key, f]));
    expect(fields.doc_type!.value_text).toBe('invoice');
    expect(Number(fields.amount_gross!.value_num)).toBe(39.95);
    expect(fields.invoice_no!.value_text).toBe('RE-2026-0042');
    expect(fields.due_date!.value_date!.toISOString().slice(0, 10)).toBe('2030-12-17');
    expect(fields.doc_type!.review).toBe('unreviewed');
    expect(d.edges.some((e) => e.kind === 'about_topic' && e.other_title === 'Telekommunikation')).toBe(true);
    expect(d.chunks.count).toBeGreaterThan(0);
    expect(d.extractions.map((x) => x.step).sort()).toEqual(['enrich', 'security', 'text']);
  });

  it('deduplicates identical bytes', async () => {
    const r = await ingest(ctx, actor, { bytes: new TextEncoder().encode(INVOICE), filename: 'again.txt', source: 'upload' });
    expect(r).toEqual({ nodeId: invoiceId, duplicate: true });
  });

  it('finds the document with stemming, by title and by number', async () => {
    for (const q of ['Rechnungen Telekom', 'mobilfunk', 'RE-2026-0042']) {
      const r = await search(ctx, actor, { q });
      expect(r.hits[0]?.node.id, q).toBe(invoiceId);
    }
    // A name query finds the organisation hub first, then everything linked to it.
    const byName = await search(ctx, actor, { q: 'Telekom Deutsch' });
    expect(byName.hits[0]!.node.type).toBe('org');
    expect(byName.hits.slice(0, 3).map((h) => h.node.id)).toContain(invoiceId);
    const r = await search(ctx, actor, { q: 'Gesamtbetrag' });
    expect(r.hits[0]!.snippet).toContain('««Gesamtbetrag»»');
  });

  it('never overwrites user decisions on re-run (invariants 4 + 5)', async () => {
    const d = (await getNode(ctx, actor, invoiceId))!;
    const topicEdge = d.edges.find((e) => e.kind === 'about_topic' && e.other_title === 'Telekommunikation')!;
    const docType = d.fields.find((f) => f.key === 'doc_type')!;
    await reviewEdge(ctx, actor, topicEdge.id, 'rejected');
    await reviewField(ctx, actor, docType.id, 'corrected', { text: 'letter' });
    await updateNode(ctx, actor, invoiceId, { title: 'Handyrechnung November' });

    await runPipeline(ctx, actor.tenantId, invoiceId, true);

    const after = (await getNode(ctx, actor, invoiceId))!;
    expect(after.node.title).toBe('Handyrechnung November');
    const rejected = after.edges.filter((e) => e.kind === 'about_topic' && e.other_title === 'Telekommunikation');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.review).toBe('rejected');
    const docTypes = after.fields.filter((f) => f.key === 'doc_type');
    expect(docTypes.map((f) => [f.value_text, f.review])).toEqual([['letter', 'corrected']]);

    const graph = await neighbors(ctx, actor, invoiceId, 1);
    expect(graph.nodes.some((n) => n.title === 'Telekommunikation')).toBe(false);
  });

  it('lists unreviewed output most-uncertain first', async () => {
    const q = await reviewQueue(ctx, actor);
    expect(q.counts.fields).toBeGreaterThan(0);
    const conf = q.fields.map((f) => f.confidence);
    expect([...conf].sort((a, b) => a - b)).toEqual(conf);
  });
});

describe('formats', () => {
  it('extracts the PDF text layer', async () => {
    const id = await ingestAndRun(makePdf(['Mietvertrag fuer die Wohnung', 'Vermieter: Hausverwaltung Schmidt', 'Nebenkosten monatlich']), 'Mietvertrag.pdf');
    const d = (await getNode(ctx, actor, id))!;
    expect(d.node.content_kind).toBe('pdf');
    expect(d.pages[0]!.text).toContain('Hausverwaltung Schmidt');
    expect(d.node.title).toBe('Mietvertrag');
    expect(d.edges.some((e) => e.kind === 'about_topic' && e.other_title === 'Wohnen')).toBe(true);
  });

  it('turns an email into a node with people, thread facts and an attachment document', async () => {
    const eml = makeEml({
      subject: 'Ihre Versicherungspolice',
      body: 'Anbei Ihr Versicherungsschein zur Kfz-Versicherung.',
      attachment: { name: 'police.txt', content: 'Versicherungsschein Nr. 4711 Teilkasko' },
    });
    const id = await ingestAndRun(eml, 'mail.eml');
    const d = (await getNode(ctx, actor, id))!;
    expect(d.node.type).toBe('email');
    expect(d.node.title).toBe('Ihre Versicherungspolice');
    expect(d.node.source_ref).toBe('<msg-1@example.com>');
    const sender = d.edges.find((e) => e.kind === 'sender')!;
    expect(sender.other_title).toBe('Max Muster');
    expect(sender.review).toBe('confirmed');
    expect(d.edges.some((e) => e.kind === 'recipient')).toBe(true);
    const attachment = d.edges.find((e) => e.kind === 'attachment_of' && e.direction === 'in')!;
    expect(attachment.other_title).toBe('police.txt');
    await runPipeline(ctx, actor.tenantId, attachment.other_id);
    const att = (await getNode(ctx, actor, attachment.other_id))!;
    expect(att.node.status).toBe('ready');
  });

  it('marks images as skipped when no OCR model is configured', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const id = await ingestAndRun(new Uint8Array(png), 'IMG_0001.png');
    const d = (await getNode(ctx, actor, id))!;
    expect(d.node.status).toBe('ready');
    expect(d.extractions.find((x) => x.step === 'ocr')!.status).toBe('skipped');
  });
});

describe('tenancy (invariant 9)', () => {
  it('isolates tenants through row-level security', async () => {
    const other = await createTenant(ctx.db, 'Other');
    const secret = await ingestAndRun(new TextEncoder().encode('Geheimes Dokument Projekt Zebra'), 'zebra.txt', other);

    expect(await getNode(ctx, actor, secret)).toBeUndefined();
    expect((await search(ctx, actor, { q: 'Zebra' })).hits).toHaveLength(0);
    expect((await search(ctx, other, { q: 'Zebra' })).hits[0]!.node.id).toBe(secret);

    // Even a raw query without a tenant filter only sees the current tenant's rows.
    const visible = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('id').where('id', '=', secret).execute());
    expect(visible).toHaveLength(0);
    // Writing into another tenant is refused by the policy.
    await expect(
      withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.updateTable('node').set({ title: 'x' }).where('tenant_id', '=', other.tenantId).execute()),
    ).resolves.toEqual([expect.objectContaining({ numUpdatedRows: 0n })]);
  });
});

describe('API', () => {
  it('serves dashboard, upload, search and node detail', async () => {
    const app = createApi(ctx, actor);
    const form = new FormData();
    form.append('file', new File(['Steuerbescheid vom Finanzamt Berlin für 2025'], 'steuer.txt', { type: 'text/plain' }));
    const up = await app.request('/api/inbox', { method: 'POST', body: form });
    expect(up.status).toBe(201);
    const { results } = (await up.json()) as { results: Array<{ nodeId: string }> };
    await runPipeline(ctx, actor.tenantId, results[0]!.nodeId);

    const s = (await (await app.request('/api/search?q=Finanzamt')).json()) as { hits: Array<{ node: { id: string } }> };
    expect(s.hits[0]!.node.id).toBe(results[0]!.nodeId);

    const detail = await app.request(`/api/nodes/${results[0]!.nodeId}`);
    expect(detail.status).toBe(200);
    expect((await app.request('/api/nodes/not-a-uuid')).status).toBe(400);

    const dash = await dashboard(ctx, actor);
    expect(dash.counts.document).toBeGreaterThan(0);
    expect(dash.deadlines.some((x) => x.key === 'due_date')).toBe(true);

    const file = await app.request(`/api/nodes/${results[0]!.nodeId}/file`);
    expect(file.headers.get('content-security-policy')).toBe('sandbox'); // text/plain stays sandboxed
    expect(await file.text()).toContain('Finanzamt');
  });
});
