import type { PageDoc, PageNode } from '@zettra/core';
import { loc } from './app.js';
import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Actor, AppContext } from '../context.js';
import { domainIdForKey } from '../services/domains.js';
import { allExist, attachToNote } from '../services/nodes.js';
import { withTenant } from '../db/db.js';
import { createNote, recentNodes, getPage, getPageVersion, listPageVersions, MAX_PAGE_BYTES, restorePageVersion, savePage, type SaveResult } from '../services/pages.js';

const uuid = z.string().uuid();
const attrs = z.record(z.string(), z.unknown());
const pageNode: z.ZodType<PageNode> = z.lazy(() =>
  z.object({
    type: z.string().min(1).max(60),
    attrs: attrs.optional(),
    content: z.array(pageNode).max(20_000).optional(),
    text: z.string().optional(),
    marks: z.array(z.object({ type: z.string().max(60), attrs: attrs.optional() })).max(50).optional(),
  }),
);
export const pageDoc = z.object({ type: z.literal('doc'), content: z.array(pageNode).max(20_000).optional(), attrs: attrs.optional() });

const invalid = (error: string) => new HTTPException(400, { res: Response.json({ error }, { status: 400 }) });
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw invalid(r.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

/** Reads the request JSON within the page size limit. */
async function body(c: { req: { text: () => Promise<string> } }): Promise<unknown> {
  const raw = await c.req.text();
  if (raw.length > MAX_PAGE_BYTES) throw invalid('page too large');
  try {
    return JSON.parse(raw);
  } catch {
    throw invalid('invalid JSON');
  }
}

/** `If-Match: "3"` (or `3`) → 3. */
function ifMatch(header: string | undefined): number | undefined {
  const m = header?.match(/^\s*(?:W\/)?"?(\d+)"?\s*$/);
  return m ? Number(m[1]) : undefined;
}

/** Page editing (design doc §16j): optimistic versioning, history, restore, new notes. */
// Hono<any>: the env type differs per app.
export function registerPageRoutes(app: Hono<any>, ctx: AppContext, actor: Actor): void {
  const reply = (c: { json: (v: unknown, s?: 200 | 201 | 404 | 409) => Response; header: (k: string, v: string) => void }, r: SaveResult) => {
    if (r.status === 'not_found') return c.json({ error: 'not found' }, 404);
    if (r.status === 'conflict') {
      c.header('ETag', `"${r.current.version}"`);
      return c.json({ error: 'conflict', current: r.current }, 409);
    }
    c.header('ETag', `"${r.version}"`);
    return c.json({ version: r.version });
  };

  const listQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).optional(), domain: z.string().max(60).optional() });
  const domainOf = async (key: string | undefined) => (key && key !== 'all' ? withTenant(ctx.db, actor, (tx) => domainIdForKey(tx, key)) : undefined);
  /** The notes page: notes by last edit, pinned first. */
  app.get('/api/notes', async (c) => {
    const q = parse(listQuery, c.req.query());
    return c.json(await recentNodes(ctx, actor, { types: ['note'], limit: q.limit ?? 100, domainId: await domainOf(q.domain), pinnedFirst: true }));
  });
  /** The dashboard's "Zuletzt bearbeitet": notes and documents by last edit. */
  app.get('/api/recent', async (c) => {
    const q = parse(listQuery, c.req.query());
    return c.json(await recentNodes(ctx, actor, { types: ['note', 'document', 'transcript'], limit: q.limit ?? 6, domainId: await domainOf(q.domain) }));
  });

  app.post('/api/notes', async (c) => {
    const input = parse(z.object({ title: z.string().max(300).optional(), doc: pageDoc.optional(), attachments: z.array(uuid).max(50).optional() }), await body(c));
    if (input.attachments && !(await allExist(ctx, actor, input.attachments))) return c.json({ error: 'attachment not found' }, 404);
    const nodeId = await createNote(ctx, actor, { ...(input.title ? { title: input.title } : {}), ...(input.doc ? { doc: input.doc as PageDoc } : {}) });
    if (input.attachments) await attachToNote(ctx, actor, nodeId, input.attachments);
    return c.json({ nodeId }, 201);
  });

  app.get('/api/nodes/:id/page', async (c) => {
    const page = await getPage(ctx, actor, parse(uuid, c.req.param('id')), loc(c));
    if (!page) return c.json({ error: 'not found' }, 404);
    c.header('ETag', `"${page.version}"`);
    return c.json(page);
  });

  app.put('/api/nodes/:id/page', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(
      z.object({ doc: pageDoc, baseVersion: z.number().int().min(0).optional(), origin: z.enum(['user', 'working_copy']).optional(), basedOn: uuid.optional() }),
      await body(c),
    );
    const baseVersion = ifMatch(c.req.header('if-match')) ?? input.baseVersion;
    if (baseVersion === undefined) return c.json({ error: 'If-Match or baseVersion required' }, 428);
    return reply(c, await savePage(ctx, actor, id, { doc: input.doc as PageDoc, baseVersion, locale: loc(c), ...(input.origin ? { origin: input.origin } : {}), ...(input.basedOn ? { basedOn: input.basedOn } : {}) }));
  });

  app.get('/api/nodes/:id/page/versions', async (c) => c.json(await listPageVersions(ctx, actor, parse(uuid, c.req.param('id')))));

  app.get('/api/nodes/:id/page/versions/:v', async (c) => {
    const v = await getPageVersion(ctx, actor, parse(uuid, c.req.param('id')), parse(z.coerce.number().int().min(1), c.req.param('v')));
    return v ? c.json(v) : c.json({ error: 'not found' }, 404);
  });

  app.post('/api/nodes/:id/page/restore', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(z.object({ version: z.number().int().min(1), baseVersion: z.number().int().min(0) }), await body(c));
    return reply(c, await restorePageVersion(ctx, actor, id, input.version, input.baseVersion));
  });
}
