import { sql } from 'kysely';
import { pageText, type PageDoc } from '@zettra/core';
import { redactRefs } from './pages.js';
import type { Tx } from '../db/db.js';

/** Compact facts for rich result cards (search, ⌘K, lists): one query for a page of ids. */
/** Edge kinds that classify a node rather than connect it — not counted as connections anywhere. */
export const NOT_CONNECTIONS = ['in_domain', 'tagged_with', 'about_topic', 'has_supertag'];

export interface NodeMeta {
  from: { id: string; type: string; title: string | null } | null;
  amount: number | null;
  /** Currency of `amount` (ISO code); EUR when none was read. */
  currency: string;
  due: string | null;
  domain: { key: string; title: string | null } | null;
  mailClass: string | null;
  security: string | null;
  contentKind: string | null;
  source: string | null;
  connections: number;
  /** A preview image can be requested from /api/nodes/:id/thumb. */
  thumb: boolean;
  /** The case (Vorgang) the node belongs to, if any. */
  case: { id: string; title: string | null } | null;
}

const THUMB_KINDS = new Set(['pdf', 'image', 'scan']);

export async function nodeMeta(tx: Tx, ids: string[]): Promise<Map<string, NodeMeta>> {
  if (ids.length === 0) return new Map();
  const rows = await sql<{
    id: string; content_kind: string | null; mime: string | null; blob_sha256: string | null; source: string | null; mail_class: string | null; security: string | null;
    from_id: string | null; from_type: string | null; from_title: string | null;
    amount: string | null; currency: string | null; due: Date | null; domain_key: string | null; domain_title: string | null; connections: number;
    case_id: string | null; case_title: string | null;
  }>`
    select n.id, n.content_kind, n.mime, n.blob_sha256, n.source, n.mail_class, n.security,
           s.id as from_id, s.type as from_type, s.title as from_title,
           (select f.value_num from node_field f where f.node_id = n.id and f.key = 'amount_gross' and f.review <> 'rejected' order by f.confidence desc limit 1) as amount,
           (select upper(f.value_text) from node_field f where f.node_id = n.id and f.key = 'currency' and f.review <> 'rejected' order by (f.origin = 'user') desc, f.confidence desc limit 1) as currency,
           (select f.value_date from node_field f where f.node_id = n.id and f.key in ('due_date', 'response_deadline', 'cancel_by') and f.review <> 'rejected' order by f.value_date limit 1) as due,
           d.props->>'key' as domain_key, d.title as domain_title, k.id as case_id, k.title as case_title,
           (select count(*)::int from edge e join node o on o.id = case when e.src = n.id then e.dst else e.src end and o.deleted_at is null
              where (e.src = n.id or e.dst = n.id) and e.review <> 'rejected'
              and e.kind <> all(${NOT_CONNECTIONS}::text[])) as connections
    from node n
    left join lateral (
      select o.id, o.type, o.title from edge e join node o on o.id = e.dst and o.deleted_at is null
      where e.src = n.id and e.kind = 'sender' and e.review <> 'rejected'
      order by (o.type = 'org') desc, e.confidence desc limit 1
    ) s on true
    left join lateral (
      select dn.props, dn.title from edge e join node dn on dn.id = e.dst
      where e.src = n.id and e.kind = 'in_domain' and e.review <> 'rejected'
      order by e.confidence desc limit 1
    ) d on true
    left join lateral (
      select cn.id, cn.title from edge e join node cn on cn.id = e.dst and cn.type = 'case' and cn.deleted_at is null
      where e.src = n.id and e.kind = 'in_case' and e.review <> 'rejected' order by e.created_at limit 1
    ) k on true
    where n.id = any(${ids}::uuid[])`.execute(tx);
  return new Map(
    rows.rows.map((r) => [
      r.id,
      {
        from: r.from_id ? { id: r.from_id, type: r.from_type!, title: r.from_title } : null,
        amount: r.amount === null ? null : Number(r.amount),
        currency: r.currency ?? 'EUR',
        due: r.due ? r.due.toISOString().slice(0, 10) : null,
        domain: r.domain_key ? { key: r.domain_key, title: r.domain_title } : null,
        mailClass: r.mail_class,
        security: r.security,
        contentKind: r.content_kind,
        source: r.source,
        connections: r.connections,
        case: r.case_id ? { id: r.case_id, title: r.case_title } : null,
        thumb:
          !!r.blob_sha256 &&
          r.security === 'clean' &&
          (THUMB_KINDS.has(r.content_kind ?? '') || /^(application\/pdf|image\/)/.test(r.mime ?? '')),
      },
    ]),
  );
}

export interface NodeCard {
  id: string;
  type: string;
  title: string | null;
  status: string;
  occurredAt: Date | null;
  /** First lines of the readable text (mail body, document text, note page), for the inline preview. */
  excerpt: string | null;
  /** Tasks only. */
  done?: boolean;
  meta: NodeMeta | null;
}

/**
 * What a card of a node embedded in a note shows: title, type, the typed facts of `nodeMeta`
 * (amount, due, sender, thumbnail) and a short text excerpt. Undefined when the node is gone.
 */
export async function nodeCard(tx: Tx, id: string): Promise<NodeCard | undefined> {
  const n = await tx.selectFrom('node').select(['id', 'type', 'title', 'status', 'occurred_at', 'summary', 'props']).where('id', '=', id).where('deleted_at', 'is', null).executeTakeFirst();
  if (!n) return undefined;
  const page = await tx.selectFrom('page_version').select('doc').where('node_id', '=', id).orderBy('version', 'desc').limit(1).executeTakeFirst();
  const text = page
    ? pageText(await redactRefs(tx, page.doc as PageDoc, 'viewer'))
    : (
        await sql<{ text: string | null }>`
          select (select string_agg(p->>'text', E'\n\n') from jsonb_array_elements(e.output->'pages') p) as text
          from extraction e where e.node_id = ${id} and e.status = 'succeeded' and jsonb_typeof(e.output->'pages') = 'array'
          order by e.started_at desc limit 1`.execute(tx)
      ).rows[0]?.text;
  const props = n.props as Record<string, unknown>;
  return {
    id: n.id,
    type: n.type,
    title: n.title,
    status: n.status,
    occurredAt: n.occurred_at,
    excerpt: (text ?? n.summary ?? '').trim().slice(0, 700) || null,
    ...(n.type === 'task' ? { done: props.done === true } : {}),
    meta: (await nodeMeta(tx, [id])).get(id) ?? null,
  };
}
