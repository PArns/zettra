import { EDGE_KINDS } from '@zettra/core';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Actor, AppContext } from '../context.js';
import { withTenant } from '../db/db.js';
import { dashboard, recentJobs } from '../services/dashboard.js';
import { ingest, reprocess } from '../services/ingest.js';
import {
  addEdge,
  deleteNode,
  getNode,
  listNodes,
  listTopics,
  neighbors,
  reviewEdge,
  reviewField,
  reviewQueue,
  updateNode,
} from '../services/nodes.js';
import { search, suggest } from '../services/search.js';

const uuid = z.string().uuid();

class HttpError extends Error {
  constructor(
    readonly status: 400 | 404 | 413,
    message: string,
  ) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

/** Content types a browser could execute; served as downloads in a sandbox only. */
const ACTIVE_CONTENT = /^(text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml|application\/javascript|text\/javascript)/i;

/**
 * REST API for the debug UI and the product UI. SPEC-GAP: authentication — v1 binds to
 * localhost and acts as the default tenant's owner (`actor`).
 */
export function createApi(ctx: AppContext, actor: Actor): Hono {
  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    console.error('[api]', err);
    return c.json({ error: 'internal error' }, 500);
  });

  app.get('/api/health', async (c) => {
    await withTenant(ctx.db, actor.tenantId, (tx) => tx.selectFrom('node').select('id').limit(1).execute());
    return c.json({ ok: true, role: ctx.config.ROLE });
  });

  app.get('/api/dashboard', async (c) => c.json(await dashboard(ctx, actor)));

  // ---- Briefkasten ------------------------------------------------------------------------
  app.post('/api/inbox', async (c) => {
    const body = await c.req.parseBody({ all: true });
    const raw = body.file ?? body.files;
    const files = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((f): f is File => typeof f !== 'string');
    if (files.length === 0) throw new HttpError(400, 'no files in field "file"');
    const max = ctx.config.MAX_UPLOAD_MB * 1024 * 1024;
    const results = [];
    for (const f of files) {
      if (f.size > max) throw new HttpError(413, `${f.name} exceeds ${ctx.config.MAX_UPLOAD_MB} MB`);
      const bytes = new Uint8Array(await f.arrayBuffer());
      results.push({
        filename: f.name,
        ...(await ingest(ctx, actor, { bytes, filename: f.name, mime: f.type || undefined, source: 'upload' })),
      });
    }
    return c.json({ results }, 201);
  });

  app.post('/api/inbox/note', async (c) => {
    const input = parse(z.object({ text: z.string().min(1).max(1_000_000), title: z.string().max(300).optional() }), await c.req.json());
    const bytes = new TextEncoder().encode(input.text);
    const r = await ingest(ctx, actor, {
      bytes,
      filename: 'note.md',
      mime: 'text/markdown',
      source: 'note',
      type: 'note',
      ...(input.title ? { title: input.title } : {}),
    });
    return c.json(r, 201);
  });

  // ---- Nodes -----------------------------------------------------------------------------
  app.get('/api/nodes', async (c) => {
    const q = parse(
      z.object({
        type: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        before: z.string().datetime().optional(),
        status: z.string().optional(),
      }),
      c.req.query(),
    );
    return c.json(
      await listNodes(ctx, actor, {
        ...(q.type ? { types: q.type.split(',') } : {}),
        ...(q.limit ? { limit: q.limit } : {}),
        ...(q.before ? { before: q.before } : {}),
        ...(q.status ? { status: q.status } : {}),
      }),
    );
  });

  app.get('/api/nodes/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const node = await getNode(ctx, actor, id);
    if (!node) throw new HttpError(404, 'node not found');
    return c.json(node);
  });

  app.patch('/api/nodes/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const patch = parse(
      z.object({
        title: z.string().max(300).optional(),
        summary: z.string().max(5000).optional(),
        occurredAt: z.string().datetime({ offset: true }).nullable().optional(),
      }),
      await c.req.json(),
    );
    const clean = {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.occurredAt !== undefined ? { occurredAt: patch.occurredAt } : {}),
    };
    if (!(await updateNode(ctx, actor, id, clean))) throw new HttpError(404, 'node not found');
    return c.json({ ok: true });
  });

  app.delete('/api/nodes/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    if (!(await deleteNode(ctx, actor, id))) throw new HttpError(404, 'node not found');
    return c.json({ ok: true });
  });

  app.post('/api/nodes/:id/reprocess', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    await reprocess(ctx, actor, id);
    return c.json({ ok: true }, 202);
  });

  app.get('/api/nodes/:id/file', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const node = await withTenant(ctx.db, actor.tenantId, (tx) =>
      tx.selectFrom('node').select(['blob_sha256', 'mime', 'original_name']).where('id', '=', id).executeTakeFirst(),
    );
    if (!node?.blob_sha256) throw new HttpError(404, 'no file');
    const bytes = await ctx.blobs.get(node.blob_sha256);
    const mime = node.mime ?? 'application/octet-stream';
    const active = ACTIVE_CONTENT.test(mime);
    const name = encodeURIComponent(node.original_name ?? 'file');
    return c.body(new Uint8Array(bytes), 200, {
      'content-type': active ? 'text/plain; charset=utf-8' : mime,
      'content-disposition': `${active ? 'attachment' : 'inline'}; filename*=UTF-8''${name}`,
      'x-content-type-options': 'nosniff',
      // Sandbox everything except formats the browser renders natively (its PDF viewer needs plugins).
      ...(/^(application\/pdf|image\/(png|jpe?g|gif|webp|avif)|audio\/|video\/)/i.test(mime) ? {} : { 'content-security-policy': 'sandbox' }),
      'cache-control': 'private, max-age=31536000, immutable',
    });
  });

  app.get('/api/nodes/:id/neighbors', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const depth = parse(z.coerce.number().int().min(1).max(3).default(1), c.req.query('depth'));
    return c.json(await neighbors(ctx, actor, id, depth));
  });

  app.post('/api/edges', async (c) => {
    const input = parse(z.object({ src: uuid, dst: uuid, kind: z.enum(EDGE_KINDS) }), await c.req.json());
    return c.json({ id: await addEdge(ctx, actor, input.src, input.dst, input.kind) }, 201);
  });

  // ---- Review (automatic first, correct later) -------------------------------------------
  app.get('/api/review', async (c) => {
    const limit = parse(z.coerce.number().int().min(1).max(200).default(50), c.req.query('limit'));
    return c.json(await reviewQueue(ctx, actor, limit));
  });

  app.post('/api/review/edges/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(z.object({ verdict: z.enum(['confirmed', 'rejected']), note: z.string().max(1000).optional() }), await c.req.json());
    if (!(await reviewEdge(ctx, actor, id, input.verdict, input.note))) throw new HttpError(404, 'edge not found');
    return c.json({ ok: true });
  });

  app.post('/api/review/fields/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(
      z.object({
        verdict: z.enum(['confirmed', 'rejected', 'corrected']),
        value: z.object({ text: z.string().optional(), num: z.number().optional(), date: z.string().optional() }).optional(),
      }),
      await c.req.json(),
    );
    try {
      if (!(await reviewField(ctx, actor, id, input.verdict, input.value))) throw new HttpError(404, 'field not found');
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, (err as Error).message);
    }
    return c.json({ ok: true });
  });

  // ---- Search ----------------------------------------------------------------------------
  app.get('/api/search', async (c) => {
    const q = parse(
      z.object({ q: z.string().max(500).default(''), type: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).optional() }),
      c.req.query(),
    );
    return c.json(
      await search(ctx, actor, {
        q: q.q,
        ...(q.type ? { types: q.type.split(',') } : {}),
        ...(q.limit ? { limit: q.limit } : {}),
      }),
    );
  });

  app.get('/api/suggest', async (c) => c.json(await suggest(ctx, actor, c.req.query('q') ?? '')));

  app.get('/api/topics', async (c) => c.json(await listTopics(ctx, actor)));

  // ---- Debug -----------------------------------------------------------------------------
  app.get('/api/debug/jobs', async (c) => c.json(await recentJobs(ctx, actor)));

  app.get('/api/debug/model-runs', async (c) =>
    c.json(
      await withTenant(ctx.db, actor.tenantId, (tx) =>
        tx.selectFrom('model_run').selectAll().orderBy('created_at', 'desc').limit(100).execute(),
      ),
    ),
  );

  return app;
}
