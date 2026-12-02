import type { JSONContent } from '@tiptap/core';
import { ApiError, request, type SearchMeta, type TaskItem } from '../../api';
import { currentLocale } from '../../i18n';

/** Client for the page endpoints (design doc §16j). Kept apart from api.ts: a 409 carries data. */
export interface PageState {
  nodeId: string;
  version: number;
  doc: JSONContent | null;
  authorId: string | null;
  origin: string | null;
  updatedAt: string | null;
  seed?: { text: string; extractionId?: string };
}

export interface PageVersionInfo {
  version: number;
  origin: 'user' | 'restore' | 'working_copy';
  restored_from: number | null;
  chars: number;
  created_at: string;
  author: string | null;
}

export class PageConflict extends Error {
  constructor(readonly current: PageState) {
    super('conflict');
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('x-zettra-locale', currentLocale());
  if (init.body) headers.set('content-type', 'application/json');
  const res = await fetch(path, { ...init, headers });
  if (res.status === 401) window.dispatchEvent(new Event('zettra:unauthorized'));
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; current?: PageState };
  if (res.status === 409 && data.current) throw new PageConflict(data.current);
  if (!res.ok) throw new ApiError(res.status, data.error ?? `${res.status} ${res.statusText}`);
  return data;
}

export const pageApi = {
  get: (id: string) => call<PageState>(`/api/nodes/${id}/page`),
  /** `keepalive` lets the last save finish while the page is being left. */
  save: (id: string, doc: JSONContent, baseVersion: number, extra: { origin?: 'working_copy'; basedOn?: string; keepalive?: boolean } = {}) =>
    call<{ version: number }>(`/api/nodes/${id}/page`, {
      method: 'PUT',
      headers: { 'if-match': `"${baseVersion}"` },
      body: JSON.stringify({ doc, ...(extra.origin ? { origin: extra.origin, basedOn: extra.basedOn } : {}) }),
      ...(extra.keepalive ? { keepalive: true } : {}),
    }),
  versions: (id: string) => call<PageVersionInfo[]>(`/api/nodes/${id}/page/versions`),
  version: (id: string, v: number) => call<{ version: number; doc: JSONContent }>(`/api/nodes/${id}/page/versions/${v}`),
  restore: (id: string, version: number, baseVersion: number) =>
    call<{ version: number }>(`/api/nodes/${id}/page/restore`, { method: 'POST', body: JSON.stringify({ version, baseVersion }) }),
  createNote: (title?: string, doc?: JSONContent, attachments: string[] = []) =>
    call<{ nodeId: string }>('/api/notes', { method: 'POST', body: JSON.stringify({ ...(title ? { title } : {}), ...(doc ? { doc } : {}), ...(attachments.length ? { attachments } : {}) }) }),
};

/** The live card of an embedded node (`GET /api/nodes/:id/card`). */
export interface NodeCard {
  id: string;
  type: string;
  title: string | null;
  status: string;
  occurredAt: string | null;
  excerpt: string | null;
  done?: boolean;
  meta: SearchMeta | null;
}

export type TaskScope = 'note' | 'linked' | 'all';

export const blockApi = {
  card: (id: string) => request<NodeCard>(`/api/nodes/${id}/card`),
  /** Open tasks for the "Offene Aufgaben" block: this note's, also its links', or all. */
  tasks: (nodeId: string, scope: TaskScope) => request<TaskItem[]>(scope === 'all' ? '/api/tasks' : `/api/tasks?for=${nodeId}&scope=${scope}`),
};
