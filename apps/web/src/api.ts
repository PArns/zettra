/** Thin typed client for the Zettra REST API. */

export interface NodeSummary {
  id: string;
  type: string;
  title: string | null;
  summary: string | null;
  status: string;
  error?: string | null;
  occurred_at: string | null;
  created_at: string;
  content_kind?: string | null;
  source?: string;
  original_name?: string | null;
}

export interface Field {
  id: string;
  key: string;
  value_text: string | null;
  value_num: string | null;
  value_date: string | null;
  origin: string;
  confidence: number;
  review: string;
  evidence: Array<{ quote?: string }>;
}

export interface EdgeView {
  id: string;
  kind: string;
  direction: 'out' | 'in';
  origin: string;
  confidence: number;
  review: string;
  other_id: string;
  other_type: string;
  other_title: string | null;
}

export interface Extraction {
  id: string;
  step: string;
  step_version: string;
  input_hash: string;
  model: string | null;
  status: string;
  error: string | null;
  started_at: string;
  finished_at: string | null;
  output: unknown;
}

export interface NodeDetail {
  node: NodeSummary & {
    blob_sha256: string | null;
    mime: string | null;
    props: Record<string, unknown>;
    lang: string | null;
    source_ref: string | null;
    updated_at: string;
  };
  fields: Field[];
  edges: EdgeView[];
  pages: Array<{ page?: number; text: string }>;
  chunks: { count: number; embedded: number };
  extractions: Extraction[];
}

export interface ModelInfo {
  configured: boolean;
  model?: string;
  url?: string;
}

export interface Dashboard {
  userName: string;
  counts: Record<string, number>;
  status: Record<string, number>;
  reviewPending: number;
  recent: NodeSummary[];
  deadlines: Array<{ field_id: string; key: string; due: string; node_id: string; title: string | null; review: string; confidence: number }>;
  topics: Array<{ id: string; title: string; count: number }>;
  modelRuns: Array<{ purpose: string; ok: boolean; count: number; avg_ms: number }>;
  jobs: Record<string, number>;
  models: Record<'llm' | 'embed' | 'ocr' | 'asr', ModelInfo>;
  now: string;
}

export interface SearchHit {
  node: { id: string; type: string; title: string | null; summary: string | null; occurredAt: string | null; status: string };
  score: number;
  ranks: Record<string, number>;
  snippet: string | null;
  anchor: { page?: number } | null;
}

export interface ReviewQueue {
  edges: Array<{
    id: string; kind: string; origin: string; confidence: number; created_at: string;
    src_id: string; src_title: string | null; src_type: string;
    dst_id: string; dst_title: string | null; dst_type: string;
  }>;
  fields: Array<{
    id: string; key: string; value_text: string | null; value_num: string | null; value_date: string | null;
    origin: string; confidence: number; evidence: Array<{ quote?: string }>; node_id: string; node_title: string | null; node_type: string;
  }>;
  counts: { edges: number; fields: number };
}

export interface Topic {
  id: string;
  title: string;
  key: string;
  parent_id: string | null;
  count: number;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      message = ((await res.json()) as { error?: string }).error ?? message;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, message);
  }
  return res.json() as Promise<T>;
}

const jsonBody = (body: unknown): RequestInit => ({
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export const api = {
  dashboard: () => request<Dashboard>('/api/dashboard'),
  nodes: (params: { type?: string; limit?: number } = {}) => {
    const q = new URLSearchParams();
    if (params.type) q.set('type', params.type);
    if (params.limit) q.set('limit', String(params.limit));
    return request<NodeSummary[]>(`/api/nodes?${q}`);
  },
  node: (id: string) => request<NodeDetail>(`/api/nodes/${id}`),
  updateNode: (id: string, patch: { title?: string; summary?: string }) =>
    request<{ ok: true }>(`/api/nodes/${id}`, { method: 'PATCH', ...jsonBody(patch) }),
  deleteNode: (id: string) => request<{ ok: true }>(`/api/nodes/${id}`, { method: 'DELETE' }),
  reprocess: (id: string) => request<{ ok: true }>(`/api/nodes/${id}/reprocess`, { method: 'POST' }),
  neighbors: (id: string, depth = 1) =>
    request<{ nodes: Array<{ id: string; type: string; title: string | null; depth: number }>; edges: Array<{ id: string; src: string; dst: string; kind: string; review: string; confidence: number }> }>(
      `/api/nodes/${id}/neighbors?depth=${depth}`,
    ),
  upload: async (files: File[]) => {
    const form = new FormData();
    for (const f of files) form.append('file', f);
    return request<{ results: Array<{ filename: string; nodeId: string; duplicate: boolean }> }>('/api/inbox', { method: 'POST', body: form });
  },
  note: (text: string, title?: string) =>
    request<{ nodeId: string; duplicate: boolean }>('/api/inbox/note', { method: 'POST', ...jsonBody({ text, ...(title ? { title } : {}) }) }),
  search: (q: string, type?: string) =>
    request<{ hits: SearchHit[]; signals: string[]; tookMs: number; timings: Record<string, number> }>(`/api/search?q=${encodeURIComponent(q)}${type ? `&type=${type}` : ''}`),
  suggest: (q: string) => request<Array<{ id: string; type: string; title: string }>>(`/api/suggest?q=${encodeURIComponent(q)}`),
  topics: () => request<Topic[]>('/api/topics'),
  review: () => request<ReviewQueue>('/api/review'),
  reviewEdge: (id: string, verdict: 'confirmed' | 'rejected') =>
    request<{ ok: true }>(`/api/review/edges/${id}`, { method: 'POST', ...jsonBody({ verdict }) }),
  reviewField: (id: string, verdict: 'confirmed' | 'rejected' | 'corrected', value?: { text?: string; num?: number; date?: string }) =>
    request<{ ok: true }>(`/api/review/fields/${id}`, { method: 'POST', ...jsonBody({ verdict, ...(value ? { value } : {}) }) }),
  jobs: () =>
    request<Array<{ id: string; state: string; data: { nodeId: string; force?: boolean }; created_on: string; started_on: string | null; completed_on: string | null; retry_count: number; output: unknown }>>(
      '/api/debug/jobs',
    ),
  modelRuns: () =>
    request<Array<{ id: string; purpose: string; provider: string; model: string; latency_ms: number | null; ok: boolean; error: string | null; created_at: string; input_tokens: number | null; output_tokens: number | null }>>(
      '/api/debug/model-runs',
    ),
};
