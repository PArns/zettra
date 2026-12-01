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
  evidence?: Array<{ reason?: string; quote?: string; agent?: string }>;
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
  models: Record<'llm' | 'embed' | 'ocr' | 'asr', ModelInfo & { cloud?: boolean }>;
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


export interface TaskItem {
  id: string;
  title: string;
  kind: 'pay' | 'respond' | 'cancel_review' | 'sign' | 'appointment' | string;
  due: string | null;
  bucket: 'overdue' | 'today' | 'week' | 'later' | 'undated';
  docId: string | null;
  docTitle: string | null;
  confidence: number;
  canPay: boolean;
}

export interface LinkSuggestion {
  id: string;
  kind: string;
  confidence: number;
  origin: string;
  evidence: Array<{ reason?: string; quote?: string; agent?: string }>;
  src_id: string;
  src_title: string | null;
  src_type: string;
  dst_id: string;
  dst_title: string | null;
  dst_type: string;
}

export interface Ledger {
  items: Array<{ nodeId: string; title: string | null; issuer: string | null; monthly: number; amount: number | null; interval: string | null; review: string }>;
  monthlyTotal: number;
  yearlyTotal: number;
}

export interface ContractItem {
  nodeId: string;
  title: string | null;
  issuer: string | null;
  cancelBy: string | null;
  end: string | null;
  notice: string | null;
  monthly: number | null;
  daysLeft: number | null;
}

export interface Attention {
  today: string;
  tasks: TaskItem[];
  counts: Record<TaskItem['bucket'], number>;
  ledger: Ledger;
  links: LinkSuggestion[];
  contracts: ContractItem[];
  newToday: number;
  events: UpcomingEvent[];
}

export interface AskResult {
  question: string;
  intent: string;
  answer: string;
  citations: Array<{ n: number; nodeId: string; title: string; chunkId?: string; quote?: string }>;
  mode: 'facts' | 'llm' | 'extractive' | 'none';
  model?: string;
}

export interface Domain {
  id: string;
  key: string;
  title: string;
  isDefault: boolean;
  count: number;
  rules: { emailDomains: string[]; keywords: string[]; entities: string[] };
}

export interface LearningSuggestion {
  kind: 'email_domain' | 'org' | 'person' | 'tag';
  ref: string;
  label: string;
  count: number;
  guess: string | null;
  ruleFor: string | null;
}

export interface QualityRow {
  task: string;
  origin: string;
  confirmed: number;
  corrected: number;
  rejected: number;
  unreviewed: number;
  precision: number | null;
}


export type DomainMode = 'always' | 'mostly' | 'sometimes' | 'none';

export interface Account {
  id: string;
  kind: 'imap' | 'ics' | 'caldav' | 'google';
  name: string;
  domain: string | null;
  domainMode: DomainMode;
  enabled: boolean;
  config: Record<string, unknown>;
  hasSecret: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  stats: Record<string, unknown>;
}

export interface ConnectionTest {
  ok: boolean;
  message: string;
  folders?: Array<{ path: string; specialUse?: string }>;
  calendars?: string[];
  events?: number;
}

export interface UpcomingEvent {
  id: string;
  title: string | null;
  start: string;
  end: string;
  all_day: boolean;
  location: string | null;
  notes: number;
  attendees: number;
}

export interface AdminOverview {
  tenants: Array<{
    id: string;
    name: string;
    createdAt: string;
    users: number;
    accounts: number;
    storageBytes: number;
    failed: number;
    counts: Record<string, number>;
    usage: { calls: number; inputTokens: number; outputTokens: number; costUsd: number; errors: number };
    budgetUsd: number | null;
    policy: 'local_only' | 'cloud_allowed' | null;
    effectivePolicy: 'local_only' | 'cloud_allowed';
  }>;
  totals: { tenants: number; costUsd: number; calls: number; storageBytes: number };
  ai: {
    cloudEnabled: boolean;
    models: { enrich: string; ask: string };
    globalBudgetUsd: number | null;
    hasKey: boolean;
    keySource: 'admin' | 'env' | null;
    keyHint: string | null;
    availableModels: string[];
    defaultPolicy: string;
  };
  google: { configured: boolean; clientId: string | null; redirectUri: string };
  system: { dbSizeBytes: number; jobs: Array<{ name: string; state: string; n: number }>; models: Record<string, ModelInfo> };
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

function adminInit(token: string, init: RequestInit = {}): RequestInit {
  return { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers ?? {}) } };
}

const dq = (domain?: string) => (domain && domain !== 'all' ? `domain=${encodeURIComponent(domain)}` : '');

export const api = {
  accounts: () => request<Account[]>('/api/accounts'),
  createAccount: (input: Record<string, unknown>) => request<Account>('/api/accounts', { method: 'POST', ...jsonBody(input) }),
  googleStatus: () => request<{ configured: boolean }>('/api/oauth/google/status'),
  googleStart: (input: { mail: boolean; calendar: boolean; domain?: string; domainMode?: DomainMode; name?: string }) =>
    request<{ url: string }>('/api/oauth/google/start', { method: 'POST', ...jsonBody(input) }),
  testAccount: (input: { kind: string; config: Record<string, unknown>; password?: string }) =>
    request<ConnectionTest>('/api/accounts/test', { method: 'POST', ...jsonBody(input) }),
  updateAccount: (id: string, patch: Record<string, unknown>) => request<{ ok: true; reclassified: number }>(`/api/accounts/${id}`, { method: 'PATCH', ...jsonBody(patch) }),
  deleteAccount: (id: string) => request<{ ok: true }>(`/api/accounts/${id}`, { method: 'DELETE' }),
  syncAccount: (id: string) => request<Record<string, unknown>>(`/api/accounts/${id}/sync?wait=1`, { method: 'POST' }),
  upcomingEvents: (days = 7, domain?: string) => request<UpcomingEvent[]>(`/api/events/upcoming?days=${days}${dq(domain) ? `&${dq(domain)}` : ''}`),
  eventNote: (id: string, text: string) => request<{ nodeId: string }>(`/api/events/${id}/note`, { method: 'POST', ...jsonBody({ text }) }),
  admin: {
    overview: (token: string) => request<AdminOverview>('/api/admin/overview', adminInit(token)),
    updateGoogle: (token: string, patch: { clientId?: string; clientSecret?: string | null }) =>
      request<{ configured: boolean; clientId: string | null; redirectUri: string }>('/api/admin/google', adminInit(token, { method: 'PUT', body: JSON.stringify(patch) })),
    updateAi: (token: string, patch: Record<string, unknown>) => request<AdminOverview['ai']>('/api/admin/ai', adminInit(token, { method: 'PUT', body: JSON.stringify(patch) })),
    testAi: (token: string) => request<{ ok: boolean; model?: string; reply?: string; latencyMs?: number; costUsd?: number; message?: string }>('/api/admin/ai/test', adminInit(token, { method: 'POST' })),
    updateTenant: (token: string, id: string, patch: Record<string, unknown>) =>
      request<{ ok: true }>(`/api/admin/tenants/${id}`, adminInit(token, { method: 'PATCH', body: JSON.stringify(patch) })),
    createTenant: (token: string, name: string) => request<{ id: string }>('/api/admin/tenants', adminInit(token, { method: 'POST', body: JSON.stringify({ name }) })),
  },
  dashboard: () => request<Dashboard>('/api/dashboard'),
  attention: (domain?: string) => request<Attention>(`/api/attention?${dq(domain)}`),
  brief: (domain?: string) => request<{ text: string; lines: string[] }>(`/api/brief?${dq(domain)}`),
  ask: (question: string, domain?: string) =>
    request<AskResult>('/api/ask', { method: 'POST', ...jsonBody({ question, ...(domain && domain !== 'all' ? { domain } : {}) }) }),
  updateTask: (id: string, patch: { done?: boolean; dismissed?: boolean; snoozeDays?: number }) =>
    request<{ ok: true }>(`/api/tasks/${id}`, { method: 'PATCH', ...jsonBody(patch) }),
  cancellation: (id: string) => request<{ letter: string }>(`/api/nodes/${id}/cancellation`),
  quality: () => request<{ links: QualityRow[]; fields: QualityRow[]; agents: QualityRow[]; weekly: Array<{ week: string; correct: number; wrong: number }> }>('/api/insights/quality'),
  domains: () => request<Domain[]>('/api/domains'),
  chooseDomains: (keys: string[], newTitles: string[]) => request<Domain[]>('/api/domains/choose', { method: 'POST', ...jsonBody({ keys, newTitles }) }),
  learningSuggestions: () => request<LearningSuggestion[]>('/api/domains/suggestions'),
  learn: (assignments: Array<{ kind: LearningSuggestion['kind']; ref: string; domain: string }>) =>
    request<{ reclassified: number }>('/api/domains/learn', { method: 'POST', ...jsonBody({ assignments }) }),
  domainRules: (key: string, rules: { emailDomains?: string[]; keywords?: string[] }) =>
    request<{ ok: true }>(`/api/domains/${encodeURIComponent(key)}/rules`, { method: 'PATCH', ...jsonBody(rules) }),
  setDomain: (nodeId: string, domain: string) => request<{ reclassified: number }>(`/api/nodes/${nodeId}/domain`, { method: 'POST', ...jsonBody({ domain }) }),
  onboarding: () => request<{ domainsDone: boolean }>('/api/onboarding'),
  completeOnboarding: () => request<{ ok: true }>('/api/onboarding/complete', { method: 'POST' }),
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
  search: (q: string, type?: string, domain?: string) =>
    request<{ hits: SearchHit[]; signals: string[]; tookMs: number; timings: Record<string, number> }>(
      `/api/search?q=${encodeURIComponent(q)}${type ? `&type=${type}` : ''}${dq(domain) ? `&${dq(domain)}` : ''}`,
    ),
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
