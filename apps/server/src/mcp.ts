import { timingSafeEqual } from 'node:crypto';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { EDGE_KINDS, isSingleValuedSlot } from '@zettra/core';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Actor, AppContext } from './context.js';
import { json, newId, withTenant } from './db/db.js';
import { ask } from './services/ask.js';
import { upcomingEvents } from './connectors/calendar.js';
import { getCase, listCases } from './services/cases.js';
import { recall, remember } from './services/memory.js';
import { domainIdForKey, inDomainSql, listDomains, setDomain } from './services/domains.js';
import { ingest } from './services/ingest.js';
import { featuresOf, type Feature } from './services/groups.js';
import { mcpTokenActor } from './services/mcp-tokens.js';
import { quotaError } from './services/quota.js';
import { attention, contracts, createTask, ledger, openTasks, updateTask } from './services/assistant.js';
import { getNode, neighbors, reviewEdge, reviewQueue } from './services/nodes.js';
import { search } from './services/search.js';
import { getMeeting, personStatements } from './services/meetings.js';
import { applySupertag, listSupertags, setField, supertagInstances, SupertagError } from './services/supertags.js';

/**
 * MCP server (design doc §10): agents use Zettra as memory. Reads are direct; writes made by
 * agents land as `origin = 'agent'`, `unreviewed` — in the same review queue as Zia's own
 * suggestions, so their trust is earned via the acceptance rate (design doc §18 #9).
 */
/** Tools behind a group feature; a tool the person may not use is not even listed. */
const TOOL_FEATURES: Record<string, Feature> = {
  ask: 'ask',
  meeting_transcript: 'meetings',
  person_statements: 'meetings',
  cases: 'cases',
  get_case: 'cases',
  recall: 'memory',
  remember: 'memory',
  neighbors: 'map',
};

function buildServer(ctx: AppContext, actor: Actor, features: Set<Feature>): McpServer {
  const server = new McpServer(
    { name: 'zettra', version: '0.3.0' },
    {
      instructions:
        "Zettra is the user's personal document graph (letters, invoices, contracts, e-mails, notes) with tasks, deadlines, " +
        'fixed costs and life domains (privat/arbeit/verein). Prefer `ask` for questions — it answers with citations. ' +
        'Use `recall` for what Zia knows about the user, `search` + `get_node` to read sources, `timeline` for "what happened when", `upcoming_events` for the calendar. ' +
        'You may write: new content (`add_note`, `upload_document`, `add_event_note`, `create_task`) is stored directly; ' +
        'statements about existing content (`propose_link`, `propose_tag`, `propose_field`, `apply_supertag`, `set_field`) are queued for the user to review. ' +
        'Supertags are the user\'s entity types (#Rechnung, #Vertrag, #Auto …): `list_supertags` shows them with their fields, `supertag_instances` lists their nodes as a table. ' +
        'Never invent amounts or dates — answer those from `ask`, `ledger` or `get_node` fields.',
    },
  );
  // Registers a tool only when its feature is enabled for this person; a write over the person's
  // limit answers with a clear tool error instead of failing the request.
  const tool = ((name: string, config: unknown, cb: (...args: unknown[]) => Promise<unknown>) => {
    const feature = TOOL_FEATURES[name];
    if (feature && !features.has(feature)) return undefined;
    return (server.registerTool.bind(server) as (n: string, c: unknown, f: unknown) => unknown)(name, config, async (...args: unknown[]) => {
      try {
        return await cb(...args);
      } catch (err) {
        const q = quotaError(err);
        if (!q) throw err;
        return { content: [{ type: 'text' as const, text: `quota_exceeded: the user's ${q.limit === 'bytes' ? 'storage' : 'document'} limit (${q.max}) is reached; nothing was stored.` }], isError: true };
      }
    });
  }) as typeof server.registerTool;
  const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
  const domainId = (key?: string) => (key ? withTenant(ctx.db, actor, (tx) => domainIdForKey(tx, key)) : Promise.resolve(undefined));
  const domainArg = z.string().optional().describe('Optional life domain key, e.g. "privat", "arbeit", "verein"');

  tool(
    'ask',
    {
      title: 'Ask Zettra',
      description: 'Answer a question from the user\'s documents. Deadlines, tasks, costs and contracts are computed from extracted facts; other questions cite document passages.',
      inputSchema: { question: z.string().min(2), domain: domainArg },
      annotations: { readOnlyHint: true },
    },
    async ({ question, domain }) => text(await ask(ctx, actor, question, await domainId(domain))),
  );

  tool(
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

  tool(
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

  tool(
    'neighbors',
    {
      title: 'Graph neighbourhood',
      description: 'Nodes connected to a node, up to 3 hops (rejected connections excluded).',
      inputSchema: { id: z.string().uuid(), depth: z.number().int().min(1).max(3).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ id, depth }) => text(await neighbors(ctx, actor, id, depth ?? 1)),
  );

  tool(
    'meeting_transcript',
    {
      title: 'Meeting transcript',
      description: 'Transcript of a recorded meeting note: who said what (speaker names where known; unconfirmed attributions are marked), plus the typed notes with the time they were written.',
      inputSchema: { noteId: z.string().uuid() },
      annotations: { readOnlyHint: true },
    },
    async ({ noteId }) => {
      const m = await getMeeting(ctx, actor, noteId);
      if (!m) return { ...text('meeting note not found'), isError: true };
      return text({
        note: m.note,
        event: m.event,
        recording: m.recording,
        transcript: m.utterances.map((u) => ({ start: u.start, end: u.end, speaker: u.personName ?? u.label, confirmed: u.review === 'confirmed', text: u.text })),
        notes: m.marks.filter((x) => x.kind === 'text').map((x) => ({ t: x.t, text: (x.payload as { text: string }).text })),
        openSpeakerQuestions: m.questions.length,
      });
    },
  );

  tool(
    'person_statements',
    {
      title: 'What a person said',
      description: "Statements a person made in recorded meetings, newest meeting first, with the meeting note and time in the recording.",
      inputSchema: { personId: z.string().uuid(), limit: z.number().int().min(1).max(500).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ personId, limit }) => text(await personStatements(ctx, actor, personId, limit ?? 100)),
  );

  tool(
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

  tool(
    'complete_task',
    {
      title: 'Complete a task',
      description: 'Mark a task as done (or not needed). Only tasks an agent created (create_task) can be changed; the user decides on their own tasks and on Zia’s.',
      inputSchema: { id: z.string().uuid(), notNeeded: z.boolean().optional() },
    },
    async ({ id, notNeeded }) => {
      const ok = await updateTask(ctx, actor, id, notNeeded ? { dismissed: true } : { done: true }, { agent: true });
      return ok ? text('ok') : { ...text('task not found or not created by an agent'), isError: true };
    },
  );

  tool(
    'list_tasks',
    { title: 'Open tasks', description: 'All open tasks with due dates and source documents.', inputSchema: { domain: domainArg }, annotations: { readOnlyHint: true } },
    async ({ domain }) => text(await openTasks(ctx, actor, undefined, await domainId(domain))),
  );

  tool(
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

  tool(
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
      const result = await withTenant(ctx.db, actor, async (tx) => {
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

  tool(
    'propose_tag',
    {
      title: 'Propose a tag',
      description: 'Suggest a tag for a node (created if new). Queued for review like any machine suggestion.',
      inputSchema: { id: z.string().uuid(), tag: z.string().min(1).max(60), reason: z.string().max(500).optional(), agent: z.string().max(60).optional() },
    },
    async ({ id, tag, reason, agent }) => {
      const name = tag.trim().toLowerCase();
      const result = await withTenant(ctx.db, actor, async (tx) => {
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

  tool(
    'review_queue',
    { title: 'Review queue', description: 'Unreviewed machine and agent suggestions, most uncertain first.', inputSchema: { limit: z.number().int().min(1).max(100).optional() }, annotations: { readOnlyHint: true } },
    async ({ limit }) => text(await reviewQueue(ctx, actor, limit ?? 30)),
  );

  tool(
    'review_link',
    {
      title: 'Give an opinion on a suggested connection',
      description:
        "Record your opinion (confirmed / rejected) on an open machine suggestion. It does not decide: the suggestion stays unreviewed and the user decides in the review queue. Connections the user made or already decided are refused.",
      inputSchema: { id: z.string().uuid(), verdict: z.enum(['confirmed', 'rejected']) },
    },
    async ({ id, verdict }) => {
      const r = await reviewEdge(ctx, actor, id, verdict, 'via MCP', 'agent');
      if (r === 'noted') return text('opinion noted — the user decides in the review queue');
      return { ...text(r === 'decided' ? 'the user decided this connection — not changed' : 'not found'), isError: true };
    },
  );

  tool(
    'domains',
    { title: 'Life domains', description: 'The user\'s life domains (e.g. privat, arbeit, verein) with document counts.', inputSchema: {}, annotations: { readOnlyHint: true } },
    async () => text((await listDomains(ctx, actor)).map((d) => ({ key: d.key, title: d.title, count: d.count }))),
  );

  tool(
    'set_domain',
    {
      title: 'Set the domain of a node',
      description: "Propose a life domain for a node. Queued for the user's review (unreviewed); a domain the user set or rejected is not changed.",
      inputSchema: { id: z.string().uuid(), domain: z.string() },
    },
    async ({ id, domain }) => {
      const r = await setDomain(ctx, actor, id, domain, 'agent');
      if (!r) return { ...text('unknown domain'), isError: true };
      return 'refused' in r ? { ...text(r.refused), isError: true } : text('proposed');
    },
  );

  // ---- additional read tools -------------------------------------------------------------

  tool(
    'upcoming_events',
    {
      title: 'Upcoming calendar events',
      description: 'Calendar events (all connected calendars) from today on, with location, attendee count and number of linked notes.',
      inputSchema: { days: z.number().int().min(1).max(90).optional(), domain: domainArg },
      annotations: { readOnlyHint: true },
    },
    async ({ days, domain }) => {
      const d = await domainId(domain);
      return text(await upcomingEvents(ctx, actor, days ?? 7, d ? (alias) => inDomainSql(alias, d) : undefined));
    },
  );

  tool(
    'ledger',
    {
      title: 'Fixed costs',
      description: 'Recurring payments (insurance, subscriptions, rent …) detected from documents, with monthly/yearly totals. Amounts come from typed fields.',
      inputSchema: { domain: domainArg },
      annotations: { readOnlyHint: true },
    },
    async ({ domain }) => text(await ledger(ctx, actor, await domainId(domain))),
  );

  tool(
    'contracts',
    {
      title: 'Contract radar',
      description: 'Contracts with term, notice period and the last day to cancel.',
      inputSchema: { domain: domainArg },
      annotations: { readOnlyHint: true },
    },
    async ({ domain }) => text(await contracts(ctx, actor, await domainId(domain))),
  );

  tool(
    'timeline',
    {
      title: 'Timeline',
      description: 'Nodes ordered by date within a period — optionally only those connected to a person, organisation, topic or tag (relatedTo).',
      inputSchema: {
        from: z.iso.date().optional().describe('YYYY-MM-DD, default: 90 days ago'),
        to: z.iso.date().optional().describe('YYYY-MM-DD, default: today + 30 days'),
        relatedTo: z.string().uuid().optional(),
        types: z.array(z.string()).optional().describe('e.g. ["document","email","event","note"]'),
        domain: domainArg,
        limit: z.number().int().min(1).max(200).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ from, to, relatedTo, types, domain, limit }) => {
      const d = await domainId(domain);
      const start = from ?? new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
      const end = to ?? new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
      const kinds = types?.length ? types : ['document', 'email', 'note', 'event', 'transcript'];
      const rows = await withTenant(ctx.db, actor, async (tx) =>
        (
          await sql<{ id: string; type: string; title: string | null; occurred_at: Date; summary: string | null }>`
            select n.id, n.type, n.title, n.occurred_at, n.summary
            from node n
            where n.deleted_at is null and n.occurred_at >= ${start}::date and n.occurred_at < ${end}::date + 1
              and n.type = any(${kinds}::text[])
              and ${
                relatedTo
                  ? sql<boolean>`exists (select 1 from edge e where e.review <> 'rejected' and ((e.src = n.id and e.dst = ${relatedTo}) or (e.dst = n.id and e.src = ${relatedTo})))`
                  : sql<boolean>`true`
              }
              and ${d ? inDomainSql('n', d) : sql<boolean>`true`}
            order by n.occurred_at asc
            limit ${limit ?? 100}`.execute(tx)
        ).rows,
      );
      return text(rows.map((r) => ({ id: r.id, type: r.type, title: r.title, date: r.occurred_at.toISOString(), summary: r.summary?.slice(0, 300) ?? null })));
    },
  );

  tool(
    'cases',
    {
      title: 'Cases (Vorgänge)',
      description: 'Matters that assembled themselves from mail threads, attachments, reference numbers and meetings: status, members, open tasks, next due date.',
      inputSchema: { status: z.enum(['open', 'waiting', 'closed']).optional(), domain: domainArg },
      annotations: { readOnlyHint: true },
    },
    async ({ status, domain }) => {
      const d = await domainId(domain);
      return text(await listCases(ctx, actor, { ...(status ? { status } : {}), ...(d ? { domainId: d } : {}) }));
    },
  );

  tool(
    'get_case',
    {
      title: 'Read a case',
      description: 'A case as a timeline of its documents, mails and events, with tasks and the people/organisations involved.',
      inputSchema: { id: z.string().uuid() },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const c = await getCase(ctx, actor, id);
      return c ? text(c) : { ...text('case not found'), isError: true };
    },
  );

  tool(
    'recall',
    {
      title: 'Recall from Zia\'s memory',
      description: "What Zia remembers about the user (preferences, routines, people, facts), most relevant first. Unconfirmed memories are marked.",
      inputSchema: { query: z.string().min(1).max(300) },
      annotations: { readOnlyHint: true },
    },
    async ({ query }) => text((await recall(ctx, actor, query, { limit: 15, budget: 6000 })).map((x) => ({ id: x.id, kind: x.kind, text: x.text, review: x.review }))),
  );

  tool(
    'remember',
    {
      title: 'Remember something about the user',
      description:
        'Store a short, lasting statement about the user (third person, e.g. "Pays rent on the 1st"). It is queued as unconfirmed; ' +
        'something the user told Zia to forget is not stored again. Never store secrets or health data.',
      inputSchema: { text: z.string().min(6).max(300), kind: z.enum(['preference', 'fact', 'routine', 'person', 'note']).optional(), agent: z.string().max(60).optional() },
    },
    async ({ text: body, kind, agent }) => {
      const r = await remember(ctx, actor, { text: body, kind: kind ?? 'note', origin: 'agent', evidence: { agent: agent ?? 'mcp-agent' } });
      return text({ status: r.status, ...(r.memory ? { id: r.memory.id } : {}) });
    },
  );

  // ---- additional write tools ------------------------------------------------------------

  tool(
    'upload_document',
    {
      title: 'Upload a document',
      description: 'Put a file (PDF, image, e-mail .eml, text, audio …) into the drop box as base64. It runs through OCR, extraction, linking and tagging like any upload.',
      inputSchema: {
        filename: z.string().min(1).max(300),
        contentBase64: z.string().min(4).max(28_000_000).describe('File content, base64 (max ~20 MB)'),
        mime: z.string().max(120).optional(),
        title: z.string().max(300).optional(),
      },
    },
    async ({ filename, contentBase64, mime, title }) => {
      const bytes = Buffer.from(contentBase64, 'base64');
      if (bytes.length === 0) return { ...text('empty or invalid base64'), isError: true };
      const r = await ingest(ctx, actor, { bytes, filename, ...(mime ? { mime } : {}), source: 'mcp', ...(title ? { title } : {}) });
      return text(r);
    },
  );

  tool(
    'add_event_note',
    {
      title: 'Add meeting notes to an event',
      description: 'Store notes (e.g. a meeting summary) and attach them to a calendar event. The link is marked as an agent suggestion for review.',
      inputSchema: { eventId: z.string().uuid(), text: z.string().min(1).max(200_000), title: z.string().max(300).optional(), agent: z.string().max(60).optional() },
    },
    async ({ eventId, text: body, title, agent }) => {
      const ev = await withTenant(ctx.db, actor, (tx) =>
        tx.selectFrom('node').select(['id', 'title']).where('id', '=', eventId).where('type', '=', 'event').where('deleted_at', 'is', null).executeTakeFirst(),
      );
      if (!ev) return { ...text('event not found'), isError: true };
      const r = await ingest(ctx, actor, {
        bytes: new TextEncoder().encode(body),
        filename: 'meeting-notes.md',
        mime: 'text/markdown',
        source: 'mcp',
        type: 'note',
        title: title ?? `Notizen: ${ev.title ?? 'Termin'}`,
        link: { nodeId: eventId, kind: 'notes_of', origin: 'agent', ...(agent ? { agent } : {}) },
      });
      return text(r);
    },
  );

  tool(
    'create_task',
    {
      title: 'Create a task',
      description: 'Create a task/reminder, optionally with a due date and attached to the node it is about (document, e-mail, event).',
      inputSchema: {
        title: z.string().min(2).max(300),
        due: z.iso.date().optional().describe('YYYY-MM-DD'),
        forNode: z.string().uuid().optional(),
        kind: z.enum(['todo', 'pay', 'reply', 'appointment', 'cancel']).optional(),
        status: z.enum(['backlog', 'todo', 'doing']).optional().describe('Board column (default todo)'),
        agent: z.string().max(60).optional(),
      },
    },
    async ({ title, due, forNode, kind, status, agent }) => {
      const result = await createTask(ctx, actor, { title, due, forNode, kind, origin: 'agent', agent, status });
      return result ? text({ taskId: result }) : { ...text('forNode not found'), isError: true };
    },
  );

  tool(
    'update_task',
    {
      title: 'Update a task',
      description:
        'Mark done / re-open, move to a board column (status), dismiss as not needed, snooze by N days, or rename a task. ' +
        'Only tasks an agent created (create_task); a board column the user chose is never overridden, and the user decides on their own tasks and on Zia’s.',
      inputSchema: {
        id: z.string().uuid(),
        done: z.boolean().optional(),
        status: z.enum(['backlog', 'todo', 'doing', 'done']).optional(),
        dismissed: z.literal(true).optional(),
        snoozeDays: z.number().int().min(1).max(365).optional(),
        title: z.string().min(2).max(300).optional(),
      },
    },
    async ({ id, done, status, dismissed, snoozeDays, title }) => {
      const patch = { ...(done !== undefined ? { done } : {}), ...(status ? { status } : {}), ...(dismissed ? { dismissed } : {}), ...(snoozeDays ? { snoozeDays } : {}), ...(title ? { title } : {}) };
      if (!Object.keys(patch).length) return { ...text('nothing to change'), isError: true };
      const r = await updateTask(ctx, actor, id, patch, { agent: true });
      if (r === 'placed_by_user') return { ...text('not changed: the user placed this task on their board; an agent never overrides that'), isError: true };
      return r ? text('ok') : { ...text('task not found or not created by an agent'), isError: true };
    },
  );

  tool(
    'propose_field',
    {
      title: 'Propose a fact',
      description:
        'Suggest a typed fact on a node (e.g. key "amount" = 42.5, "due_date" = 2026-12-24, "iban", "customer_number"). Exactly one of text/number/date. ' +
        'Queued for review; values the user rejected before are not re-created.',
      inputSchema: {
        id: z.string().uuid(),
        key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
        text: z.string().min(1).max(500).optional(),
        number: z.number().finite().optional(),
        date: z.iso.date().optional(),
        reason: z.string().max(500).optional(),
        confidence: z.number().min(0).max(1).optional(),
        agent: z.string().max(60).optional(),
      },
    },
    async ({ id, key, text: valueText, number, date, reason, confidence, agent }) => {
      const given = [valueText, number, date].filter((v) => v !== undefined).length;
      if (given !== 1) return { ...text('give exactly one of text, number, date'), isError: true };
      const result = await withTenant(ctx.db, actor, async (tx) => {
        const node = await tx.selectFrom('node').select('id').where('id', '=', id).where('deleted_at', 'is', null).executeTakeFirst();
        if (!node) return undefined;
        const existing = await tx.selectFrom('node_field').select(['value_text', 'value_num', 'value_date', 'review', 'origin']).where('node_id', '=', id).where('key', '=', key).execute();
        const same = existing.find((f) =>
          valueText !== undefined
            ? f.value_text === valueText
            : number !== undefined
              ? f.value_num !== null && Number(f.value_num) === number
              : f.value_date !== null && new Date(f.value_date).toISOString().slice(0, 10) === date,
        );
        if (same?.review === 'rejected') return 'the user rejected this value before — not re-created';
        if (same) return 'value already present';
        // A one-value field the user set or corrected is decided: no competing agent value beside it.
        if (isSingleValuedSlot(key) && existing.some((f) => f.origin === 'user' || f.review === 'confirmed' || f.review === 'corrected')) return 'the user decided this field — not changed';
        await tx
          .insertInto('node_field')
          .values({
            id: newId(),
            tenant_id: actor.tenantId,
            node_id: id,
            key,
            value_text: valueText ?? null,
            value_num: number ?? null,
            value_date: date ? new Date(`${date}T00:00:00Z`) : null,
            value_node: null,
            value_bool: null,
            origin: 'agent',
            confidence: confidence ?? 0.6,
            review: 'unreviewed',
            extraction_id: null,
            evidence: json([{ agent: agent ?? 'mcp-agent', reason: reason ?? '' }]),
          })
          .execute();
        return 'proposed';
      });
      return result ? text(result) : { ...text('node not found'), isError: true };
    },
  );

  // ---- supertags (entity types) ------------------------------------------------------------
  const failed = (err: unknown) => {
    if (err instanceof SupertagError) return { ...text(err.message), isError: true };
    throw err;
  };

  tool(
    'list_supertags',
    {
      title: 'List supertags',
      description: "The user's entity types (supertags) with their fields (key, label, type) and instance counts. Supertags can extend another one.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      text(
        (await listSupertags(ctx, actor, 'en')).map((d) => ({
          id: d.id,
          key: d.key,
          name: d.name,
          extends: d.parentId,
          count: d.count,
          fields: d.allFields.map((f) => ({ key: f.key, label: f.label, type: f.type, ...(f.options ? { options: f.options } : {}) })),
        })),
      ),
  );

  tool(
    'supertag_instances',
    {
      title: 'Supertag instances',
      description: 'All nodes with a supertag (including supertags extending it) and their field values, sortable and filterable on typed fields.',
      inputSchema: {
        supertag: z.string().min(1).max(60).describe('Supertag id or key, e.g. "invoice"'),
        sort: z.string().max(40).optional().describe('Field key, "title" or "occurred_at"'),
        dir: z.enum(['asc', 'desc']).optional(),
        filters: z.array(z.object({ key: z.string(), op: z.enum(['eq', 'contains', 'gt', 'lt', 'empty', 'set']), value: z.unknown().optional() })).max(10).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ supertag, ...q }) => {
      try {
        const r = await supertagInstances(ctx, actor, supertag, q, 'en');
        if (!r) return { ...text('supertag not found'), isError: true };
        return text({
          supertag: r.supertag,
          total: r.total,
          rows: r.rows.map((row) => ({ id: row.node.id, type: row.node.type, title: row.node.title, ...Object.fromEntries(Object.entries(row.values).map(([k, v]) => [k, v?.value ?? null])) })),
        });
      } catch (err) {
        return failed(err);
      }
    },
  );

  tool(
    'apply_supertag',
    {
      title: 'Propose a supertag',
      description: 'Suggest that a node is an instance of a supertag (e.g. this document is a #Vertrag). Queued for review; supertags the user removed before are not re-applied.',
      inputSchema: { id: z.string().uuid(), supertag: z.string().min(1).max(60).describe('Supertag id or key'), reason: z.string().max(500).optional(), agent: z.string().max(60).optional() },
    },
    async ({ id, supertag, reason, agent }) => {
      try {
        return text(await applySupertag(ctx, actor, id, supertag, { origin: 'agent', ...(agent ? { agent } : {}), ...(reason ? { reason } : {}) }));
      } catch (err) {
        return failed(err);
      }
    },
  );

  tool(
    'set_field',
    {
      title: 'Propose a supertag field value',
      description:
        "Suggest a value for a field of one of the node's supertags (see list_supertags for keys and types): text/number/money as number/date as YYYY-MM-DD/checkbox as boolean/" +
        'person, org or node as {"id": uuid} or a name. Queued for review; never overwrites what the user set, values the user rejected are not re-created.',
      inputSchema: { id: z.string().uuid(), key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), value: z.unknown(), reason: z.string().max(500).optional(), agent: z.string().max(60).optional() },
    },
    async ({ id, key, value, reason, agent }) => {
      try {
        return text(await setField(ctx, actor, id, key, value, { origin: 'agent', ...(agent ? { agent } : {}), ...(reason ? { reason } : {}) }));
      } catch (err) {
        return failed(err);
      }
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
export async function handleMcp(ctx: AppContext, fallback: Actor, req: Request): Promise<Response> {
  const bearer = req.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1] ?? '';
  // A personal token acts as its person; the instance-wide MCP_TOKEN (legacy) as the default actor.
  const actor = (await mcpTokenActor(ctx, bearer)) ?? (ctx.config.MCP_TOKEN && tokenMatches(req.headers.get('authorization') ?? undefined, ctx.config.MCP_TOKEN) ? fallback : undefined);
  if (!actor) return Response.json({ error: 'unauthorized' }, { status: 401, headers: { 'www-authenticate': 'Bearer' } });
  const features = await featuresOf(ctx, actor);
  if (!features.has('mcp')) return Response.json({ error: 'feature_disabled', code: 'feature_disabled', feature: 'mcp' }, { status: 403 });
  const server = buildServer(ctx, actor, features);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    // Stateless: release after the response is produced.
    void server.close();
  }
}
