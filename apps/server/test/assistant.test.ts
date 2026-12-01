import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ask } from '../src/services/ask.js';
import { applyLearning, chooseDomains, learningSuggestions, listDomains, setDomain } from '../src/services/domains.js';
import { ingest } from '../src/services/ingest.js';
import { attention, brief, contracts, giroCodeSvg, ledger, openTasks, quality, updateTask } from '../src/services/assistant.js';
import { getNode } from '../src/services/nodes.js';
import { makeEml, setupTestApp } from './helpers.js';

const MCP_TOKEN = 'test-token-0123456789abcdef';
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

const isoIn = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d;
};
const dmy = (d: Date) => `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('assistant', { MCP_TOKEN }));
});
afterAll(async () => {
  await close?.();
});

async function add(text: string, filename: string) {
  const r = await ingest(ctx, actor, { bytes: new TextEncoder().encode(text), filename, source: 'upload' });
  await runPipeline(ctx, actor.tenantId, r.nodeId);
  return r.nodeId;
}

async function addEml(eml: Uint8Array, filename: string) {
  const r = await ingest(ctx, actor, { bytes: eml, filename, source: 'upload' });
  await runPipeline(ctx, actor.tenantId, r.nodeId);
  return r.nodeId;
}

const edgesOf = async (id: string) => (await getNode(ctx, actor, id))!.edges;

let invoiceId: string;
let contractId: string;

describe('paper-to-action, links and ledger', () => {
  it('turns an invoice into a pay task with GiroCode', async () => {
    const due = isoIn(5);
    invoiceId = await add(
      [
        'Stadtwerke Musterstadt GmbH',
        'Rechnung',
        `Rechnungsdatum: ${dmy(isoIn(-3))}`,
        'Kundennummer: KD-55512345',
        'Vertragsnummer: SW-2026-77',
        'Ihr Stromtarif: monatlich 84,00 €',
        'Gesamtbetrag 84,00 €',
        `Bitte zu zahlen bis ${dmy(due)}`,
        'IBAN DE89 3704 0044 0532 0130 00',
      ].join('\n'),
      'strom.txt',
    );
    const tasks = await openTasks(ctx, actor);
    const pay = tasks.find((t) => t.docId === invoiceId)!;
    expect(pay.kind).toBe('pay');
    expect(pay.title).toBe('Stadtwerke Musterstadt GmbH bezahlen: 84,00 €');
    expect(pay.bucket).toBe('week');
    expect(pay.canPay).toBe(true);
    const svg = await giroCodeSvg(ctx, actor, invoiceId);
    expect(svg).toContain('<svg');

    const edges = await edgesOf(invoiceId);
    expect(edges.find((e) => e.kind === 'sender')?.other_type).toBe('org');
  });

  it('links documents that share a contract number and computes the cancellation window', async () => {
    contractId = await add(
      [
        'Stadtwerke Musterstadt GmbH',
        'Vertragsbestätigung Strom',
        'Vertragsnummer: SW-2026-77',
        `Vertragsende: ${dmy(isoIn(120))}`,
        'Kündigungsfrist 1 Monat',
        'Grundgebühr monatlich 84,00 €',
      ].join('\n'),
      'vertrag.txt',
    );
    const edges = await edgesOf(contractId);
    const related = edges.find((e) => e.kind === 'related')!;
    expect(related.other_id).toBe(invoiceId);
    expect(related.review).toBe('unreviewed');
    // Same organisation node for both documents.
    const orgA = (await edgesOf(invoiceId)).find((e) => e.kind === 'sender')!.other_id;
    expect(edges.find((e) => e.kind === 'sender')!.other_id).toBe(orgA);

    const radar = await contracts(ctx, actor);
    const c = radar.find((x) => x.nodeId === contractId)!;
    expect(c.notice).toBe('1 Monat');
    expect(c.daysLeft).toBeGreaterThan(80);
    const tasks = await openTasks(ctx, actor);
    expect(tasks.some((t) => t.docId === contractId && t.kind === 'cancel_review')).toBe(true);
  });

  it('builds the ledger per provider (latest document wins)', async () => {
    const l = await ledger(ctx, actor);
    const sw = l.items.filter((i) => i.issuer === 'Stadtwerke Musterstadt GmbH');
    expect(sw).toHaveLength(1);
    expect(sw[0]!.monthly).toBe(84);
    expect(l.monthlyTotal).toBeGreaterThanOrEqual(84);
  });

  it('keeps done and dismissed tasks across re-runs', async () => {
    const pay = (await openTasks(ctx, actor)).find((t) => t.docId === invoiceId)!;
    await updateTask(ctx, actor, pay.id, { done: true });
    await runPipeline(ctx, actor.tenantId, invoiceId, true);
    expect((await openTasks(ctx, actor)).some((t) => t.docId === invoiceId)).toBe(false);
  });

  it('answers fact questions from typed fields and others with citations', async () => {
    const costs = await ask(ctx, actor, 'Was sind meine Fixkosten?');
    expect(costs.mode).toBe('facts');
    expect(costs.answer).toContain('84,00 €');
    expect(costs.citations[0]!.nodeId).toBeDefined();

    const todo = await ask(ctx, actor, 'Was muss ich erledigen?');
    expect(todo.answer).toContain('kündigen oder behalten');

    const rag = await ask(ctx, actor, 'Welche Kündigungsfrist hat der Stromvertrag?');
    expect(rag.mode).toBe('extractive');
    expect(rag.answer).toMatch(/Kündigungsfrist 1 Monat \[\d\]/);
    expect(rag.citations[0]!.nodeId).toBe(contractId);
  });

  it('writes a spoken-style brief', async () => {
    const b = await brief(ctx, actor);
    expect(b.text).toMatch(/Heute ist/);
    expect(b.text).toMatch(/Fixkosten/);
  });
});

describe('domains learn from the graph', () => {
  it('onboards domains and suggests learning signals', async () => {
    const chosen = await chooseDomains(ctx, actor, ['privat', 'arbeit', 'verein'], ['Nebenjob']);
    expect(chosen.map((d) => d.key).sort()).toEqual(['arbeit', 'nebenjob', 'privat', 'verein']);

    await addEml(makeEml({ subject: 'Sprint Planning Q1', body: 'Hi, anbei die Agenda für das Projekt.', from: 'Anna Kollegin <anna@acme.de>', messageId: '<a1@acme.de>' }), 'a1.eml');
    await addEml(makeEml({ subject: 'Re: Angebot Kunde Müller', body: 'Kannst du das Angebot prüfen?', from: 'Ben <ben@acme.de>', messageId: '<a2@acme.de>' }), 'a2.eml');
    const suggestions = await learningSuggestions(ctx, actor);
    expect(suggestions.find((s) => s.kind === 'email_domain' && s.ref === 'acme.de')?.count).toBeGreaterThanOrEqual(2);
  });

  it('turns a suggestion into a rule and re-classifies, then applies it to new mail', async () => {
    await applyLearning(ctx, actor, [{ kind: 'email_domain', ref: 'acme.de', domain: 'arbeit' }]);
    const fresh = await addEml(makeEml({ subject: 'Kurze Frage', body: 'Hast du Zeit morgen?', from: 'Carla <carla@acme.de>', messageId: '<a3@acme.de>' }), 'a3.eml');
    const domainEdge = (await edgesOf(fresh)).find((e) => e.kind === 'in_domain')!;
    expect(domainEdge.other_title).toBe('Arbeit');
    const domains = await listDomains(ctx, actor);
    expect(domains.find((d) => d.key === 'arbeit')!.count).toBeGreaterThanOrEqual(3);
  });

  it('propagates a user correction to related unreviewed nodes', async () => {
    const club1 = await add('TSV Musterstadt e.V.\nEinladung zum Training am Dienstag.', 'tsv1.txt');
    const club2 = await add('TSV Musterstadt e.V.\nNeue Trikots sind da.', 'tsv2.txt');
    const r = await setDomain(ctx, actor, club1, 'verein');
    expect(r).toBeDefined();
    const club2Domain = (await edgesOf(club2)).find((e) => e.kind === 'in_domain' && e.review !== 'rejected')!;
    expect(club2Domain.other_title).toBe('Verein');
    expect(club2Domain.review).toBe('unreviewed');
  });

  it('filters the attention feed by domain', async () => {
    const all = await attention(ctx, actor);
    const work = await attention(ctx, actor, (await listDomains(ctx, actor)).find((d) => d.key === 'arbeit')!.id);
    expect(all.tasks.length).toBeGreaterThan(work.tasks.length);
  });

  it('reports the learning curve', async () => {
    const q = await quality(ctx, actor);
    expect(q.weekly.length).toBeGreaterThan(0);
  });
});

describe('generated text follows the chosen language', () => {
  const get = (path: string, locale: string) => createApi(ctx, actor).request(path, { headers: { 'x-zettra-locale': locale } });

  it('briefing, task titles, domains and Ask answers in English', async () => {
    const b = (await (await get('/api/brief', 'en')).json()) as { text: string };
    expect(b.text).toMatch(/Today is/);
    expect(b.text).not.toMatch(/Heute ist/);
    const en = (await (await get('/api/tasks', 'en')).json()) as Array<{ id: string; title: string }>;
    const de = (await (await get('/api/tasks', 'de')).json()) as Array<{ id: string; title: string }>;
    const pairs = de.map((d) => [d.title, en.find((e) => e.id === d.id)!.title] as const).filter(([g, e]) => g !== e);
    expect(pairs.length).toBeGreaterThan(0);
    for (const [g, e] of pairs) {
      expect(e).toMatch(/^(Pay .+: €[\d,.]+|Respond to “.+”|.+: cancel or keep\?|Sign “.+”|Appointment: .+)$/);
      expect(g).toMatch(/(bezahlen: [\d.,]+ €|reagieren|kündigen oder behalten\?|unterschreiben|^Termin: )/);
    }
    const domains = (await (await get('/api/domains', 'en')).json()) as Array<{ key: string; title: string }>;
    expect(domains.find((d) => d.key === 'arbeit')!.title).toBe('Work');
    const res = await createApi(ctx, actor).request('/api/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-zettra-locale': 'en' },
      body: JSON.stringify({ question: 'What are my fixed costs?' }),
    });
    expect(((await res.json()) as { answer: string }).answer).toMatch(/^Your detected fixed costs: €\d/);
  });
});

describe('calendar view', () => {
  it('returns tasks, deadlines and documents in a range without duplicating task deadlines', async () => {
    const from = isoIn(-200).toISOString().slice(0, 10);
    const to = isoIn(195).toISOString().slice(0, 10);
    const res = await createApi(ctx, actor).request(`/api/calendar?from=${from}&to=${to}`);
    expect(res.status).toBe(200);
    const v = (await res.json()) as {
      tasks: Array<{ id: string; date: string; nodeId: string | null }>;
      deadlines: Array<{ date: string; nodeId: string }>;
      documents: Array<{ id: string }>;
      events: unknown[];
    };
    expect(v.tasks.length).toBeGreaterThan(0);
    expect(v.documents.some((d) => d.id === invoiceId)).toBe(true);
    const taskKeys = new Set(v.tasks.map((t) => `${t.nodeId}|${t.date}`));
    expect(v.deadlines.every((d) => !taskKeys.has(`${d.nodeId}|${d.date}`))).toBe(true);
    expect((await createApi(ctx, actor).request(`/api/calendar?from=${to}&to=${from}`)).status).toBe(400);
  });
});

describe('drag & drop actions', () => {
  it('drops a file onto a node, a domain and a tag in one upload', async () => {
    const fd = new FormData();
    fd.append('file', new File([new TextEncoder().encode('Protokoll zur Rechnung, bitte ablegen.')], 'protokoll.txt', { type: 'text/plain' }));
    fd.append('linkTo', invoiceId);
    fd.append('linkKind', 'related');
    fd.append('domain', 'arbeit');
    fd.append('tag', 'Ablage');
    const res = await createApi(ctx, actor).request('/api/inbox', { method: 'POST', body: fd });
    expect(res.status).toBe(201);
    const id = ((await res.json()) as { results: Array<{ nodeId: string }> }).results[0]!.nodeId;
    await runPipeline(ctx, actor.tenantId, id);
    const edges = await edgesOf(id);
    const pick = (kind: string) => edges.find((e) => e.kind === kind);
    expect([pick('related')?.other_id, pick('related')?.review]).toEqual([invoiceId, 'confirmed']);
    expect([pick('in_domain')?.other_title, pick('in_domain')?.review]).toEqual(['Arbeit', 'confirmed']);
    expect([pick('tagged_with')?.other_title, pick('tagged_with')?.review]).toEqual(['ablage', 'confirmed']);
  });

  it('reschedules a task dragged onto another day', async () => {
    const task = (await openTasks(ctx, actor))[0]!;
    const day = isoIn(20).toISOString().slice(0, 10);
    const res = await createApi(ctx, actor).request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ due: day }),
    });
    expect(res.status).toBe(200);
    const moved = (await openTasks(ctx, actor)).find((t) => t.id === task.id)!;
    expect([moved.due, moved.bucket]).toEqual([day, 'later']);
  });
});

describe('MCP endpoint', () => {
  const call = (body: unknown, token: string | null = MCP_TOKEN) =>
    createApi(ctx, actor).request('/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });

  it('rejects requests without the token', async () => {
    expect((await call({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, null)).status).toBe(401);
  });

  it('initializes, lists tools and answers via ask', async () => {
    const init = await call({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    expect(init.status).toBe(200);
    expect(((await init.json()) as { result: { serverInfo: { name: string } } }).result.serverInfo.name).toBe('zettra');

    const list = (await (await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()) as { result: { tools: Array<{ name: string }> } };
    expect(list.result.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['ask', 'search', 'get_node', 'attention', 'propose_link', 'set_domain']));

    const res = (await (
      await call({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ask', arguments: { question: 'Was sind meine Fixkosten?' } } })
    ).json()) as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(res.result.content[0]!.text).answer).toContain('84,00 €');
  });

  it('queues agent proposals for review and respects earlier rejections', async () => {
    const r = (await (
      await call({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'propose_link', arguments: { src: invoiceId, dst: contractId, kind: 'invoice_for', reason: 'Rechnung zum Stromvertrag', agent: 'claude' } },
      })
    ).json()) as { result: { content: Array<{ text: string }> } };
    expect(r.result.content[0]!.text).toContain('proposed');
    const edge = (await edgesOf(invoiceId)).find((e) => e.kind === 'invoice_for')!;
    expect([edge.origin, edge.review]).toEqual(['agent', 'unreviewed']);
  });

  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = (await (await call({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } })).json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    const raw = r.result.content[0]!.text;
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      /* plain text */
    }
    return { value, isError: r.result.isError === true };
  };

  it('writes: creates tasks, uploads documents and proposes typed facts (agent-origin, unreviewed)', async () => {
    const due = isoIn(3).toISOString().slice(0, 10);
    const created = await tool('create_task', { title: 'Steuerberater anrufen', due, forNode: invoiceId, agent: 'claude' });
    const taskId = (created.value as { taskId: string }).taskId;
    const task = (await openTasks(ctx, actor)).find((t) => t.id === taskId)!;
    expect([task.title, task.due, task.bucket, task.docId]).toEqual(['Steuerberater anrufen', due, 'week', invoiceId]);
    const dueEdge = (await edgesOf(taskId)).find((e) => e.kind === 'due_for')!;
    expect([dueEdge.origin, dueEdge.review]).toEqual(['agent', 'unreviewed']);

    expect((await tool('update_task', { id: taskId, snoozeDays: 10 })).value).toBe('ok');
    expect((await openTasks(ctx, actor)).some((t) => t.id === taskId)).toBe(false);
    expect((await tool('update_task', { id: taskId })).isError).toBe(true);

    const up = await tool('upload_document', { filename: 'agent.txt', contentBase64: Buffer.from('Notiz vom Agenten: Reifenwechsel im Oktober.').toString('base64') });
    const upId = (up.value as { nodeId: string }).nodeId;
    await runPipeline(ctx, actor.tenantId, upId);
    expect((await getNode(ctx, actor, upId))!.node.source).toBe('mcp');

    const proposed = await tool('propose_field', { id: invoiceId, key: 'customer_number', text: 'K-4711', reason: 'from the letterhead' });
    expect(proposed.value).toBe('proposed');
    const field = (await getNode(ctx, actor, invoiceId))!.fields.find((f) => f.key === 'customer_number' && f.value_text === 'K-4711')!;
    expect([field.origin, field.review]).toEqual(['agent', 'unreviewed']);
    expect((await tool('propose_field', { id: invoiceId, key: 'customer_number', text: 'K-4711' })).value).toBe('value already present');
    expect((await tool('propose_field', { id: invoiceId, key: 'amount', text: 'x', number: 3 })).isError).toBe(true);

    // A value the user rejected is not re-created by an agent (invariant 4).
    await ctx.db.transaction().execute(async (tx) => {
      await tx.updateTable('node_field').set({ review: 'rejected' }).where('id', '=', field.id).execute();
    });
    expect(String((await tool('propose_field', { id: invoiceId, key: 'customer_number', text: 'K-4711' })).value)).toContain('rejected');
  });

  it('reads: ledger, contracts and timeline', async () => {
    const l = (await tool('ledger', {})).value as { monthlyTotal: number };
    expect(l.monthlyTotal).toBeGreaterThan(0);
    expect(Array.isArray((await tool('contracts', {})).value)).toBe(true);
    const t = (await tool('timeline', { from: '2000-01-01', to: '2100-01-01' })).value as Array<{ id: string }>;
    expect(t.some((n) => n.id === invoiceId)).toBe(true);
    expect(Array.isArray((await tool('upcoming_events', { days: 14 })).value)).toBe(true);
  });
});
