import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { sql } from 'kysely';
import { z } from 'zod';
import { ClaudeClient } from '../ai/claude.js';
import { createTenant } from '../bootstrap.js';
import type { AppContext } from '../context.js';
import { withTenant } from '../db/db.js';
import { CLOUD_MODELS, costUsd } from '../services/platform.js';
import { createInvite, createReset, type SessionUser } from '../services/auth.js';
import { seedDemo } from '../services/demo.js';

const baseUrlOf = (ctx: AppContext, url: string) => (ctx.config.PUBLIC_URL ?? new URL(url).origin).replace(/\/$/, '');

function tokenOk(header: string | undefined, expected: string): boolean {
  const given = Buffer.from(header?.match(/^Bearer\s+(.+)$/i)?.[1] ?? '');
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

/**
 * Super-admin API (platform operator, not a tenant user): all tenants with usage and cost,
 * the Anthropic key and models, budgets and AI policies. Guarded by ZETTRA_ADMIN_TOKEN.
 * Tenant data is still read through RLS-scoped transactions, one tenant at a time.
 */
export function createAdminApi(ctx: AppContext): Hono<{ Variables: { user?: SessionUser } }> {
  const app = new Hono<{ Variables: { user?: SessionUser } }>();
  const baseUrl = (c: { req: { url: string } }) => baseUrlOf(ctx, c.req.url);

  // Either a super-admin session (signed in through the UI) or the ZETTRA_ADMIN_TOKEN bearer token.
  app.use('*', async (c, next) => {
    if (c.get('user')?.superadmin) return next();
    const token = ctx.config.ZETTRA_ADMIN_TOKEN;
    const bearer = c.req.header('authorization');
    if (token && tokenOk(bearer, token)) return next();
    if (!token && !c.get('user')) return c.json({ error: 'super admin: sign in as a super admin or set ZETTRA_ADMIN_TOKEN (≥16 chars)' }, 401);
    return c.json({ error: 'unauthorized' }, 401);
  });

  app.get('/overview', async (c) => {
    const tenants = await ctx.db.selectFrom('tenant').select(['id', 'name', 'plan', 'created_at']).orderBy('created_at').execute();
    const rows = [];
    for (const t of tenants) {
      const stats = await withTenant(ctx.db, t.id, async (tx) => {
        const counts = await sql<{ type: string; n: number }>`select type, count(*)::int as n from node where deleted_at is null group by type`.execute(tx);
        const misc = await sql<{ users: number; accounts: number; storage: string | null; failed: number; quarantined: number }>`
          select (select count(*)::int from app_user) as users,
                 (select count(*)::int from account) as accounts,
                 (select sum(size_bytes) from blob) as storage,
                 (select count(*)::int from node where status = 'failed' and deleted_at is null) as failed,
                 (select count(*)::int from node where security = 'quarantined' and deleted_at is null) as quarantined`.execute(tx);
        const usage = await sql<{ calls: number; input: string | null; output: string | null; cost: string | null; errors: number }>`
          select count(*)::int as calls, sum(input_tokens) as input, sum(output_tokens) as output, sum(cost_usd) as cost,
                 count(*) filter (where not ok)::int as errors
          from model_run where created_at >= date_trunc('month', now())`.execute(tx);
        return { counts: Object.fromEntries(counts.rows.map((r) => [r.type, r.n])), misc: misc.rows[0]!, usage: usage.rows[0]! };
      });
      const ai = ctx.platform.tenantAi(t.id);
      rows.push({
        id: t.id,
        name: t.name,
        plan: t.plan,
        createdAt: t.created_at,
        users: stats.misc.users,
        accounts: stats.misc.accounts,
        storageBytes: Number(stats.misc.storage ?? 0),
        failed: stats.misc.failed,
        quarantined: stats.misc.quarantined,
        counts: stats.counts,
        usage: {
          calls: stats.usage.calls,
          inputTokens: Number(stats.usage.input ?? 0),
          outputTokens: Number(stats.usage.output ?? 0),
          costUsd: Number(stats.usage.cost ?? 0),
          errors: stats.usage.errors,
        },
        budgetUsd: ai.budgetUsd,
        policy: ai.policy,
        effectivePolicy: ctx.platform.policyFor(t.id),
      });
    }
    const jobs = await sql<{ name: string; state: string; n: number }>`
      select name, state::text, count(*)::int as n from pgboss.job group by name, state`.execute(ctx.db).catch(() => ({ rows: [] as Array<{ name: string; state: string; n: number }> }));
    const av = ctx.av
      ? await ctx.av.version().then((version) => ({ configured: true, ok: true, version }), (err: Error) => ({ configured: true, ok: false, error: err.message }))
      : { configured: false, ok: false };
    const dbSize = await sql<{ size: string }>`select pg_database_size(current_database())::text as size`.execute(ctx.db);
    return c.json({
      tenants: rows,
      totals: {
        tenants: rows.length,
        costUsd: Math.round(rows.reduce((s, r) => s + r.usage.costUsd, 0) * 1e6) / 1e6,
        calls: rows.reduce((s, r) => s + r.usage.calls, 0),
        storageBytes: rows.reduce((s, r) => s + r.storageBytes, 0),
      },
      ai: { ...ctx.platform.view(), defaultPolicy: ctx.config.ZETTRA_AI_POLICY },
      google: ctx.platform.googleView(),
      system: {
        dbSizeBytes: Number(dbSize.rows[0]?.size ?? 0),
        jobs: jobs.rows,
        av: { ...av, required: ctx.config.AV_REQUIRED },
        models: { llm: ctx.router.describe('llm'), embed: ctx.router.describe('embed'), ocr: ctx.router.describe('ocr'), asr: ctx.router.describe('asr') },
      },
    });
  });

  app.put('/ai', async (c) => {
    const body = z
      .object({
        anthropicKey: z.string().min(10).max(300).nullable().optional(),
        models: z.object({ enrich: z.enum(CLOUD_MODELS).optional(), ask: z.enum(CLOUD_MODELS).optional() }).optional(),
        globalBudgetUsd: z.number().min(0).max(1_000_000).nullable().optional(),
        cloudEnabled: z.boolean().optional(),
      })
      .safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.issues.map((i) => i.message).join('; ') }, 400);
    const p = body.data;
    await ctx.platform.updateAi({
      ...(p.anthropicKey !== undefined ? { anthropicKey: p.anthropicKey } : {}),
      ...(p.models ? { models: Object.fromEntries(Object.entries(p.models).filter(([, v]) => v)) } : {}),
      ...(p.globalBudgetUsd !== undefined ? { globalBudgetUsd: p.globalBudgetUsd } : {}),
      ...(p.cloudEnabled !== undefined ? { cloudEnabled: p.cloudEnabled } : {}),
    });
    return c.json(ctx.platform.view());
  });

  app.put('/google', async (c) => {
    const body = z
      .object({ clientId: z.string().min(10).max(300).optional(), clientSecret: z.string().min(5).max(300).nullable().optional() })
      .safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.issues.map((i) => i.message).join('; ') }, 400);
    await ctx.platform.updateGoogle({
      ...(body.data.clientId ? { clientId: body.data.clientId.trim() } : {}),
      ...(body.data.clientSecret !== undefined ? { clientSecret: body.data.clientSecret } : {}),
    });
    return c.json(ctx.platform.googleView());
  });

  /** Verifies the key with a tiny request (a few tokens) and reports latency and cost. */
  app.post('/ai/test', async (c) => {
    const key = ctx.platform.anthropicKey();
    if (!key) return c.json({ ok: false, message: 'Kein Anthropic-Key hinterlegt' }, 400);
    const model = ctx.platform.modelFor('ask');
    const started = Date.now();
    try {
      const r = await new ClaudeClient(key, model).complete('Antworte nur mit dem Wort OK.', { maxTokens: 512 });
      return c.json({ ok: true, model: r.model, reply: r.text.trim().slice(0, 40), latencyMs: Date.now() - started, costUsd: costUsd(model, r.inputTokens, r.outputTokens) });
    } catch (err) {
      return c.json({ ok: false, model, message: (err as Error).message.slice(0, 300) }, 400);
    }
  });

  app.patch('/tenants/:id', async (c) => {
    const body = z
      .object({
        name: z.string().min(1).max(120).optional(),
        policy: z.enum(['local_only', 'cloud_allowed']).nullable().optional(),
        budgetUsd: z.number().min(0).max(1_000_000).nullable().optional(),
      })
      .safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.issues.map((i) => i.message).join('; ') }, 400);
    const ok = await ctx.platform.updateTenant(c.req.param('id'), {
      ...(body.data.name ? { name: body.data.name } : {}),
      ...(body.data.policy !== undefined ? { policy: body.data.policy } : {}),
      ...(body.data.budgetUsd !== undefined ? { budgetUsd: body.data.budgetUsd } : {}),
    });
    return ok ? c.json({ ok: true }) : c.json({ error: 'tenant not found' }, 404);
  });

  /** Locked-out owner: a one-time reset link for the tenant's first owner (operator action). */
  app.post('/tenants/:id/owner-reset', async (c) => {
    const tenantId = c.req.param('id');
    const ownerRow = await withTenant(ctx.db, tenantId, (tx) =>
      tx.selectFrom('app_user').select('id').where('role', '=', 'owner').orderBy('created_at').limit(1).executeTakeFirst(),
    ).catch(() => undefined);
    const r = ownerRow ? await createReset(ctx, tenantId, ownerRow.id) : undefined;
    if (!r) return c.json({ error: 'no owner with a login in this tenant' }, 404);
    return c.json({ link: `${baseUrl(c)}/accept#token=${r.token}`, expiresAt: r.expiresAt }, 201);
  });

  /** A new tenant; optionally with an owner invitation and demo data. */
  app.post('/tenants', async (c) => {
    const body = z
      .object({ name: z.string().min(1).max(120), ownerEmail: z.email().max(200).optional(), demo: z.boolean().optional() })
      .safeParse(await c.req.json());
    if (!body.success) return c.json({ error: 'name required' }, 400);
    const actor = await createTenant(ctx.db, body.data.name);
    await ctx.platform.refresh();
    const invite = body.data.ownerEmail ? await createInvite(ctx, actor, { email: body.data.ownerEmail, role: 'owner' }) : undefined;
    const seeded = body.data.demo ? await seedDemo(ctx, actor) : undefined;
    return c.json(
      {
        id: actor.tenantId,
        ...(invite ? { inviteLink: `${baseUrl(c)}/accept#token=${invite.token}` } : body.data.ownerEmail ? { inviteError: 'e-mail is already in use' } : {}),
        ...(seeded ? { seeded: seeded.items } : {}),
      },
      201,
    );
  });

  /** Demo data for a tenant (once; `force` adds it again). */
  app.post('/tenants/:id/seed', async (c) => {
    const tenantId = c.req.param('id');
    const force = (await c.req.json().catch(() => ({}))) as { force?: boolean };
    const actor = await withTenant(ctx.db, tenantId, async (tx) => {
      const user = await tx.selectFrom('app_user').select('id').orderBy('created_at').limit(1).executeTakeFirst();
      const space = await tx.selectFrom('space').select('id').orderBy('created_at').limit(1).executeTakeFirst();
      return user && space ? { tenantId, userId: user.id, spaceId: space.id } : undefined;
    }).catch(() => undefined);
    if (!actor) return c.json({ error: 'tenant not found' }, 404);
    const r = await seedDemo(ctx, actor, { force: force.force === true });
    return c.json(r, r.skipped ? 200 : 201);
  });

  return app;
}
