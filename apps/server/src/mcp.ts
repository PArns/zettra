import { timingSafeEqual } from 'node:crypto';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { EDGE_KINDS } from '@zettra/core';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Actor, AppContext } from './context.js';
import { json, newId, withTenant } from './db/db.js';
import { ask } from './services/ask.js';
import { domainIdForKey, listDomains, setDomain } from './services/domains.js';
import { ingest } from './services/ingest.js';
import { attention, openTasks, updateTask } from './services/jarvis.js';
import { getNode, neighbors, reviewEdge, reviewQueue } from './services/nodes.js';
import { search } from './services/search.js';

/**
 * MCP server (design doc §10): agents use Zettra as memory. Reads are direct; writes made by
 * agents land as `origin = 'agent'`, `unreviewed` — in the same review queue as Jarvis's own
 * suggestions, so their trust is earned via the acceptance rate (design doc §18 #9).
 */
function buildServer(ctx: AppContext, actor: Actor): McpServer {
  const server = new McpServer(
    { name: 'zettra', version: '0.2.0' },
    {
      instructions:
        "Zettra is the user's personal document graph (letters, invoices, contracts, e-mails, notes) with tasks, deadlines, " +
        'fixed costs and life domains (privat/arbeit/verein). Prefer `ask` for questions — it answers with citations. ' +
        'Use `search` + `get_node` to read sources. Suggestions you write (links, tags) are queued for the user to review.',
    },
  );
  const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
  const domainId = (key?: string) => (key ? withTenant(ctx.db, actor.tenantId, (tx) => domainIdForKey(tx, key)) : Promise.resolve(undefined));
  const domainArg = z.string().optional().describe('Optional life domain key, e.g. "privat", "arbeit", "verein"');

  server.registerTool(
    'ask',
    {
      title: 'Ask Zettra',
      description: 'Answer a question from the user\'s documents. Deadlines, tasks, costs and contracts are computed from extracted facts; other questions cite document passages.',
      inputSchema: { question: z.string().min(2), domain: domainArg },
      annotations: { readOnlyHint: true },
    },
    async ({ question, domain }) => text(await ask(ctx, actor, question, await domainId(domain))),
  );

  server.registerTool(
    'search',
    {
      title: 'Search',
      description: 'Hybrid full-text + semantic search over all documents, e-mails, notes, people, organisations and topics.',
      inputSchema: { query: z.string().min(1), limit: z.number().int().min(1).max(50).optional(), types: z.array(z.string()).optional(), domain: domainArg },
      annotations: { readOnlyHint: true },
    },
    async ({ query, limit, types, domain }) => {
      const r = await search(ctx, actor, { q: query, ...(limit ? { limit } : {}), ...(types?.length ? { types } : {}), ...(domain ? { domainId: await domainId(domain) } : {}) });
      return text(r.hits.map((h) => ({ id: h.node.id, type: h.node.type, title: h.node.title, date: h.node.occurredAt, snippet: h.snippet?.replace(/««|»»/g, '') })));
    },
  );

  server.registerTool(
    'get_node',
    {
      title: 'Read a node',
      description: 'Full node: fields (amounts, dates, numbers), connections with evidence, and its text.',
      inputSchema: { id: z.string().uuid(), maxChars: z.number().int().min(500).max(100_000).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ id, maxChars }) => {
      const d = await getNode(ctx, actor, id);
      if (!d) return { ...text('not found'), isError: true };
      const body = d.pages.map((p) => (p.page !== undefined ? `--- page ${p.page} ---\n${p.text}` : p.text)).join('\n');
      return text({
        id: d.node.id,
        type: d.node.type,
        title: d.node.title,
        date: d.node.occurred_at,
        summary: d.node.summary,
        fields: d.fields.map((f) => ({ key: f.key, value: f.value_text ?? f.value_num ?? f.value_date, review: f.review, confidence: f.confidence })),
        connections: d.edges.map((e) => ({ kind: e.kind, direction: e.direction, to: { id: e.other_id, type: e.other_type, title: e.other_title }, review: e.review })),
        text: body.slice(0, maxChars ?? 20_000),
      });
    },
  );

  server.registerTool(
    'neighbors',
    {
      title: 'Graph neighbourhood',
      description: 'Nodes connected to a node, up to 3 hops (rejected connections excluded).',
      inputSchema: { id: z.string().uuid(), depth: z.number().int().min(1).max(3).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ id, depth }) => text(await neighbors(ctx, actor, id, depth ?? 1)),
  );

  server.registerTool(
    'attention',
    {
      title: 'What needs attention',
      description: 'Open tasks by urgency (overdue/today/week/later), cancellation windows, fixed costs and new links to review.',
      inputSchema: { domain: domainArg },
      annotations: { readOnlyHint: true },
    },
    async ({ domain }) => {
      const a = await attention(ctx, actor, await domainId(domain));
      return text({ today: a.today, counts: a.counts, tasks: a.tasks, contracts: a.contracts, fixedCostsPerMonth: a.ledger.monthlyTotal, newLinks: a.links.length });
    },
  );

  server.registerTool(
    'complete_task',
    {
      title: 'Complete a task',
      description: 'Mark a task as done (or not needed).',
      inputSchema: { id: z.string().uuid(), notNeeded: z.boolean().optional() },
    },
    async ({ id, notNeeded }) => {
      const ok = await updateTask(ctx, actor, id, notNeeded ? { dismissed: true } : { done: true });
      return ok ? text('ok') : { ...text('task not found'), isError: true };
    },
  );

  server.registerTool(
    'list_tasks',
    { title: 'Open tasks', description: 'All open tasks with due dates and source documents.', inputSchema: { domain: domainArg }, annotations: { readOnlyHint: true } },
    async ({ domain }) => text(await openTasks(ctx, actor, undefined, await domainId(domain))),
  );

  server.registerTool(
    'add_note',
    {
      title: 'Add a note',
      description: 'Store a note in the drop box; Zettra classifies, links and tags it like any other document.',
      inputSchema: { text: z.string().min(1).max(200_000), title: z.string().max(300).optional() },
    },
    async ({ text: body, title }) => {
      const r = await ingest(ctx, actor, {
        bytes: new TextEncoder().encode(body),
        filename: 'note.md',
        mime: 'text/markdown',
        source: 'mcp',
        type: 'note',
        ...(title ? { title } : {}),
      });
      return text(r);
    },
  );

  server.registerTool(
    'propose_link',
    {
      title: 'Propose a connection',
      description: 'Suggest a typed connection between two nodes with a reason. It is active immediately but marked for the user to confirm.',
      inputSchema: {
        src: z.string().uuid(),
        dst: z.string().uuid(),
        kind: z.enum(EDGE_KINDS),
        reason: z.string().min(3).max(500),
        confidence: z.number().min(0).max(1).optional(),
        agent: z.string().max(60).optional().describe('Name of the proposing agent, used for its trust score'),
      },
    },
    async ({ src, dst, kind, reason, confidence, agent }) => {
      if (src === dst) return { ...text('src and dst must differ'), isError: true };
      const result = await withTenant(ctx.db, actor.tenantId, async (tx) => {
        const existing = await tx.selectFrom('edge').select(['id', 'review']).where('src', '=', src).where('dst', '=', dst).where('kind', '=', kind).executeTakeFirst();
        if (existing?.review === 'rejected') return 'the user rejected this connection before — not re-created';
        if (existing) return 'connection already exists';
        await tx
          .insertInto('edge')
          .values({ id: newId(), tenant_id: actor.tenantId, src, dst, kind, origin: 'agent', confidence: confidence ?? 0.6, review: 'unreviewed', evidence: json([{ agent: agent ?? 'mcp-agent', reason }]), extraction_id: null })
          .execute();
        return 'proposed';
      });
      return text(result);
    },
  );

  server.registerTool(
    'propose_tag',
    {
      title: 'Propose a tag',
      description: 'Suggest a tag for a node (created if new). Queued for review like any machine suggestion.',
      inputSchema: { id: z.string().uuid(), tag: z.string().min(1).max(60), reason: z.string().max(500).optional(), agent: z.string().max(60).optional() },
    },
    async ({ id, tag, reason, agent }) => {
      const name = tag.trim().toLowerCase();
      const result = await withTenant(ctx.db, actor.tenantId, async (tx) => {
        let tagId = (
          await tx.selectFrom('node').select('id').where('type', '=', 'tag').where(sql<boolean>`lower(title) = ${name}`).where('deleted_at', 'is', null).executeTakeFirst()
        )?.id;
        if (!tagId) {
          tagId = newId();
          await tx
            .insertInto('node')
            .values({ id: tagId, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: actor.userId || null, type: 'tag', title: name, source: 'agent', source_ref: `tag:${name}`, status: 'ready', props: json({ createdBy: agent ?? 'mcp-agent' }) })
            .onConflict((oc) => oc.columns(['tenant_id', 'source', 'source_ref']).where('source_ref', 'is not', null).doNothing())
            .execute();
        }
        const existing = await tx.selectFrom('edge').select('review').where('src', '=', id).where('dst', '=', tagId).where('kind', '=', 'tagged_with').executeTakeFirst();
        if (existing) return existing.review === 'rejected' ? 'the user rejected this tag before' : 'already tagged';
        await tx
          .insertInto('edge')
          .values({ id: newId(), tenant_id: actor.tenantId, src: id, dst: tagId, kind: 'tagged_with', origin: 'agent', confidence: 0.6, review: 'unreviewed', evidence: json([{ agent: agent ?? 'mcp-agent', reason: reason ?? '' }]), extraction_id: null })
          .execute();
        return 'proposed';
      });
      return text(result);
    },
  );

  server.registerTool(
    'review_queue',
    { title: 'Review queue', description: 'Unreviewed machine and agent suggestions, most uncertain first.', inputSchema: { limit: z.number().int().min(1).max(100).optional() }, annotations: { readOnlyHint: true } },
    async ({ limit }) => text(await reviewQueue(ctx, actor, limit ?? 30)),
  );

  server.registerTool(
    'review_link',
    {
      title: 'Confirm or reject a connection',
      description: 'Only when the user explicitly asked you to decide. Rejected connections are never re-created.',
      inputSchema: { id: z.string().uuid(), verdict: z.enum(['confirmed', 'rejected']) },
    },
    async ({ id, verdict }) => ((await reviewEdge(ctx, actor, id, verdict, 'via MCP')) ? text('ok') : { ...text('not found'), isError: true }),
  );

  server.registerTool(
    'domains',
    { title: 'Life domains', description: 'The user\'s life domains (e.g. privat, arbeit, verein) with document counts.', inputSchema: {}, annotations: { readOnlyHint: true } },
    async () => text((await listDomains(ctx, actor)).map((d) => ({ key: d.key, title: d.title, count: d.count }))),
  );

  server.registerTool(
    'set_domain',
    {
      title: 'Set the domain of a node',
      description: 'Assign a node to a life domain; related unreviewed nodes are re-classified.',
      inputSchema: { id: z.string().uuid(), domain: z.string() },
    },
    async ({ id, domain }) => {
      const r = await setDomain(ctx, actor, id, domain);
      return r ? text(r) : { ...text('unknown domain'), isError: true };
    },
  );

  server.registerResource(
    'node',
    new ResourceTemplate('zettra://node/{id}', { list: undefined }),
    { title: 'Zettra node', description: 'A document, e-mail, note, person, organisation or topic', mimeType: 'application/json' },
    async (uri, { id }) => {
      const d = await getNode(ctx, actor, String(id));
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(d ? { ...d, extractions: undefined } : { error: 'not found' }) }] };
    },
  );

  return server;
}

function tokenMatches(header: string | undefined, expected: string): boolean {
  const given = header?.match(/^Bearer\s+(.+)$/i)?.[1] ?? '';
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Handles one MCP HTTP request statelessly (a fresh server + transport per request). */
export async function handleMcp(ctx: AppContext, actor: Actor, req: Request): Promise<Response> {
  const token = ctx.config.MCP_TOKEN;
  if (!token) return Response.json({ error: 'MCP is disabled — set MCP_TOKEN (≥16 chars) to enable it' }, { status: 404 });
  if (!tokenMatches(req.headers.get('authorization') ?? undefined, token)) {
    return Response.json({ error: 'unauthorized' }, { status: 401, headers: { 'www-authenticate': 'Bearer' } });
  }
  const server = buildServer(ctx, actor);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    // Stateless: release after the response is produced.
    void server.close();
  }
}
