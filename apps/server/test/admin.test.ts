import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ask } from '../src/services/ask.js';
import { ingest } from '../src/services/ingest.js';
import { getNode } from '../src/services/nodes.js';
import { setupTestApp } from './helpers.js';

const ADMIN = 'admin-token-0123456789abcdef';
const KEY = 'sk-ant-test-key-1234567890-wxyz';
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let fake: Server;
const calls: Array<{ path: string; model: string; fallbacks: unknown; auth: string | undefined }> = [];

/** Minimal stand-in for the Anthropic Messages API. */
function startFake(): Promise<string> {
  fake = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const body = JSON.parse(raw) as { model: string; fallbacks?: unknown; messages: Array<{ content: string }> };
      calls.push({ path: req.url ?? '', model: body.model, fallbacks: body.fallbacks, auth: String(req.headers['x-api-key'] ?? req.headers.authorization ?? '').replace(/^Bearer\s+/i, '') || undefined });
      const prompt = body.messages[0]!.content;
      const text = prompt.includes('You classify a personal document')
        ? JSON.stringify({
            docType: 'contract',
            docTypeConfidence: 0.92,
            title: 'Mobilfunkvertrag Telekom',
            summary: 'Mobilfunkvertrag mit einem Monat Kündigungsfrist.',
            documentDate: '2026-11-03',
            language: 'de',
            topics: [{ key: 'telekommunikation', confidence: 0.9 }],
            tags: [{ name: 'mobilfunk', confidence: 0.8 }],
            fields: [{ key: 'notice_period', valueText: '1 Monat', confidence: 0.9 }],
          })
        : prompt.includes('You are Zia')
          ? 'Die Kündigungsfrist beträgt einen Monat [1].'
          : 'OK';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: body.model,
          content: [{ type: 'text', text }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1000, output_tokens: 200 },
        }),
      );
    });
  });
  return new Promise((r) => fake.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(fake.address() as AddressInfo).port}`)));
}

const admin = (path: string, init: RequestInit = {}, token: string | null = ADMIN) =>
  createApi(ctx, actor).request(`/api/admin${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) },
  });

async function addDoc(text: string) {
  const r = await ingest(ctx, actor, { bytes: new TextEncoder().encode(text), filename: `doc-${Math.random()}.txt`, source: 'upload' });
  await runPipeline(ctx, actor.tenantId, r.nodeId);
  return r.nodeId;
}

beforeAll(async () => {
  process.env.ANTHROPIC_BASE_URL = await startFake();
  ({ ctx, actor, close } = await setupTestApp('admin', { ZETTRA_ADMIN_TOKEN: ADMIN, ZETTRA_SECRET_KEY: 'b'.repeat(64) }));
});
afterAll(async () => {
  delete process.env.ANTHROPIC_BASE_URL;
  await new Promise<void>((r) => fake?.close(() => r()));
  await close?.();
});

describe('super admin', () => {
  it('requires the admin token', async () => {
    expect((await admin('/overview', {}, null)).status).toBe(401);
    expect((await admin('/overview', {}, 'wrong-token-0123456789abcdef')).status).toBe(401);
  });

  it('stores the Anthropic key encrypted and only shows a hint', async () => {
    const res = await admin('/ai', { method: 'PUT', body: JSON.stringify({ anthropicKey: KEY }) });
    const view = (await res.json()) as { hasKey: boolean; keyHint: string; models: { enrich: string; ask: string } };
    expect(view).toMatchObject({ hasKey: true, keyHint: '…wxyz', models: { enrich: 'claude-haiku-5-5', ask: 'claude-haiku-5-5' } });
    const stored = JSON.stringify(await ctx.db.selectFrom('platform_setting').selectAll().execute());
    expect(stored).not.toContain(KEY);
    expect(JSON.stringify(await (await admin('/overview')).json())).not.toContain(KEY);
  });

  it('keeps local_only tenants away from the cloud', async () => {
    const id = await addDoc('Telekom Deutschland GmbH\nVertrag Mobilfunk\nKündigungsfrist 1 Monat');
    expect(calls).toHaveLength(0);
    expect((await getNode(ctx, actor, id))!.extractions.find((x) => x.step === 'enrich')!.model).toBe('heuristic');
  });

  it('uses Claude Haiku for a cloud-allowed tenant and books the cost', async () => {
    expect((await admin(`/tenants/${actor.tenantId}`, { method: 'PATCH', body: JSON.stringify({ policy: 'cloud_allowed', budgetUsd: 5 }) })).status).toBe(200);
    const id = await addDoc('Telekom Deutschland GmbH\nVertrag MagentaMobil\nKündigungsfrist 1 Monat\nVertragsbeginn 01.01.2026');
    const d = (await getNode(ctx, actor, id))!;
    expect(d.node.title).toBe('Mobilfunkvertrag Telekom');
    expect(d.extractions.find((x) => x.step === 'enrich')!.model).toBe('claude-haiku-5-5');
    // Haiku has no server-side fallback → plain Messages endpoint, no fallbacks param; key sent.
    expect(calls.at(-1)).toMatchObject({ model: 'claude-haiku-5-5', fallbacks: undefined, auth: KEY });
    expect(calls.at(-1)!.path).not.toContain('beta');
    const runs = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('model_run').select(['model', 'cost_usd']).where('provider', '=', 'anthropic').execute());
    // 1000 in × $0.10/M + 200 out × $0.50/M
    expect(Number(runs[0]!.cost_usd)).toBeCloseTo(0.0002, 6);
  });

  it('uses server-side fallbacks for Opus and answers with citations', async () => {
    await admin('/ai', { method: 'PUT', body: JSON.stringify({ models: { ask: 'claude-opus-5-5' } }) });
    const r = await ask(ctx, actor, 'Welche Kündigungsfrist hat der Mobilfunkvertrag?');
    expect(r.mode).toBe('llm');
    expect(r.answer).toBe('Die Kündigungsfrist beträgt einen Monat [1].');
    expect(r.citations).toHaveLength(1);
    expect(calls.at(-1)).toMatchObject({ model: 'claude-opus-5-5', fallbacks: 'default' });
  });

  it('stops cloud calls at the budget and falls back', async () => {
    await admin(`/tenants/${actor.tenantId}`, { method: 'PATCH', body: JSON.stringify({ budgetUsd: 0.0001 }) });
    const before = calls.length;
    const id = await addDoc('Vodafone GmbH\nRechnung Mobilfunk\nGesamtbetrag 20,00 €');
    expect(calls.length).toBe(before);
    const enrich = (await getNode(ctx, actor, id))!.extractions.find((x) => x.step === 'enrich')!;
    expect(enrich.model).toBe('heuristic');
    expect(enrich.error).toMatch(/budget/);
    const r = await ask(ctx, actor, 'Welche Kündigungsfrist hat der Mobilfunkvertrag?');
    expect(r.mode).toBe('extractive');
  });

  it('shows all tenants with usage, cost and settings; creates tenants', async () => {
    expect((await admin('/tenants', { method: 'POST', body: JSON.stringify({ name: 'Familie Muster' }) })).status).toBe(201);
    const o = (await (await admin('/overview')).json()) as {
      tenants: Array<{ id: string; name: string; usage: { calls: number; costUsd: number }; budgetUsd: number | null; effectivePolicy: string; counts: Record<string, number> }>;
      totals: { tenants: number; costUsd: number };
      ai: { models: { ask: string } };
    };
    expect(o.totals.tenants).toBe(2);
    const me = o.tenants.find((t) => t.id === actor.tenantId)!;
    expect(me).toMatchObject({ budgetUsd: 0.0001, effectivePolicy: 'cloud_allowed' });
    expect(me.usage.calls).toBeGreaterThanOrEqual(2);
    expect(me.usage.costUsd).toBeGreaterThan(0);
    expect(me.counts.document).toBe(3);
    expect(o.tenants.find((t) => t.name === 'Familie Muster')!.effectivePolicy).toBe('local_only');
    expect(o.ai.models.ask).toBe('claude-opus-5-5');
  });

  it("sets the tenant's default time zone; unknown zones are refused", async () => {
    expect((await admin(`/tenants/${actor.tenantId}`, { method: 'PATCH', body: JSON.stringify({ timezone: 'America/New_York' }) })).status).toBe(200);
    const o = (await (await admin('/overview')).json()) as { tenants: Array<{ id: string; timezone: string }> };
    expect(o.tenants.find((t) => t.id === actor.tenantId)!.timezone).toBe('America/New_York');
    expect((await admin(`/tenants/${actor.tenantId}`, { method: 'PATCH', body: JSON.stringify({ timezone: 'Mars/Olympus' }) })).status).toBe(400);
    await admin(`/tenants/${actor.tenantId}`, { method: 'PATCH', body: JSON.stringify({ timezone: 'Europe/Berlin' }) });
  });

  it('tests the key', async () => {
    const r = (await (await admin('/ai/test', { method: 'POST' })).json()) as { ok: boolean; reply: string };
    expect(r).toMatchObject({ ok: true, reply: 'OK' });
  });

  it('creates a reset link for a locked-out owner', async () => {
    expect((await admin(`/tenants/${actor.tenantId}/owner-reset`, { method: 'POST' })).status).toBe(404); // no login yet
    const { completeSetup } = await import('../src/services/auth.js');
    await completeSetup(ctx, actor, { email: 'owner@example.org', password: 'owners long password' });
    const r = await admin(`/tenants/${actor.tenantId}/owner-reset`, { method: 'POST' });
    expect(r.status).toBe(201);
    expect(((await r.json()) as { link: string }).link).toMatch(/\/accept#token=[\w-]{40,}$/);
    expect((await admin(`/tenants/${actor.tenantId}/owner-reset`, { method: 'POST' }, null)).status).toBe(401);
  });
});
