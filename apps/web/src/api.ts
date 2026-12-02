import { currentLocale } from './i18n';
import type { ActionSuggestion, StrokePayload } from './lib/meeting';
import type { Theme } from './lib/theme';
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
  /** null when the node has no file. */
  security?: 'unscanned' | 'clean' | 'suspicious' | 'quarantined' | 'released' | null;
  /** null when the node is not an e-mail. */
  mail_class?: 'spam' | 'bulk' | 'normal' | null;
  /** The case (Vorgang) the node belongs to (list endpoint). */
  case?: { id: string; title: string | null } | null;
}

/** Evidence of a `follows_up` edge from a newer document version to the previous one. */
export interface VersionDiff {
  changes: Array<{ key: string; from: string | number | null; to: string | number | null; direction?: 'up' | 'down'; ratio?: number }>;
  added: string[];
  removed: string[];
  overlap: number;
}

export type MailClass = 'spam' | 'bulk' | 'normal';
export interface SecurityInfo {
  verdict?: string;
  flags?: string[];
  reasons?: string[];
  av?: { status?: string; signature?: string };
  scannedAt?: string;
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
  evidence: Array<{ quote?: string; reason?: string }>;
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
  /** The other end's content kind, security state and whether it has a thumbnail (attachment chips). */
  other_kind?: string | null;
  other_security?: NodeSummary['security'];
  other_thumb?: boolean;
  evidence?: Array<{ reason?: string; quote?: string; agent?: string } & Partial<VersionDiff>>;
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
  /** Active links to other entries — same count as search cards. */
  connections?: number;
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
  meta?: SearchMeta | null;
}

/** Card facts per hit, from /api/search and /api/suggest. */
export interface SearchMeta {
  from: { id: string; type: string; title: string | null } | null;
  amount: number | null;
  currency?: string;
  due: string | null;
  domain: { key: string; title: string } | null;
  mailClass: MailClass | null;
  security: NodeSummary['security'];
  contentKind: string | null;
  source: string | null;
  connections: number;
  thumb: boolean;
  case?: { id: string; title: string | null } | null;
}

export interface Suggestion {
  id: string;
  type: string;
  title: string;
  occurredAt?: string | null;
  summary?: string | null;
  meta?: SearchMeta | null;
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
  /** Action items a meeting recording suggested (older servers omit them). */
  actions?: Array<ActionSuggestion & { meetingId: string; meetingTitle: string | null }>;
  counts: { edges: number; fields: number; actions?: number };
}

/** How the search read a query: the chips above the results. */
export interface SearchFilters {
  tags: Array<{ name: string; title: string | null; ids: string[]; bare: boolean }>;
  types: string[];
  range: { from: string; to: string } | null;
}
export interface Totals {
  count: number;
  /** Money spent (invoices and receipts), per currency. */
  sums: Array<{ currency: string; amount: number }>;
  withAmount: number;
}
export interface SearchResult {
  hits: SearchHit[];
  signals: string[];
  tookMs: number;
  timings: Record<string, number>;
  filters?: SearchFilters;
  totals?: Totals;
}

/** A tag or topic, as the overview, the `#` autocomplete and pickers list it. */
export interface TagSummary {
  id: string;
  type: 'tag' | 'topic';
  title: string;
  parentId: string | null;
  count: number;
}

export interface TagDetail {
  id: string;
  type: 'tag' | 'topic';
  title: string;
  description: string;
  color: string | null;
  parentId: string | null;
  ancestors: Array<{ id: string; title: string }>;
  children: Array<{ id: string; title: string }>;
  personal: boolean;
  suggestions: Array<{ id: string; src: string; title: string | null; type: string; origin: string; confidence: number; evidence: Array<{ reason?: string; hits?: string[]; similarity?: number }>; occurred_at: string | null }>;
  lastScan: { current: boolean; at: string | null; output: { scanned?: number; suggested?: number } } | null;
}

export type FolderFacet =
  | { kind: 'tag'; name: string; segment: string; title: string; ids?: string[] }
  | { kind: 'type'; key: string; segment: string; title: string }
  | { kind: 'period'; token: string; range: { from: string; to: string }; segment: string; title: string };

export interface FolderView {
  path: FolderFacet[];
  totals: Totals;
  tags: Array<{ id: string; ids: string[]; type: string; title: string; segment: string; parentId: string | null; count: number; child: boolean }>;
  years: Array<{ year: number; count: number }>;
  types: Array<{ key: string; count: number }>;
  items: Array<{ id: string; type: string; title: string | null; occurredAt: string | null; review: string | null; via: { id: string; title: string } | null; meta: SearchMeta | null }>;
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
  /** Gross amount of the document the task is for (older servers omit it). */
  amount?: number | null;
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

/** Per person: how many days ahead payments, deadlines and appointments count as "soon"; the daily summary. */
export interface ReminderPrefs {
  days: number;
  dailyBrief: boolean;
}

export interface Attention {
  today: string;
  reminders: ReminderPrefs;
  tasks: TaskItem[];
  counts: Record<TaskItem['bucket'], number>;
  ledger: Ledger;
  links: LinkSuggestion[];
  contracts: ContractItem[];
  newToday: number;
  events: UpcomingEvent[];
  mails: { items: ImportantMail[]; total: number; unread: number };
}

export type MailReason = 'deadline' | 'amount' | 'task' | 'case' | 'known';
export interface ImportantMail {
  id: string;
  title: string | null;
  date: string;
  from: { id: string; type: string; title: string | null } | null;
  amount: number | null;
  due: string | null;
  case: { id: string; title: string | null } | null;
  openTasks: number;
  unread: boolean;
  score: number;
  reasons: MailReason[];
}

/** The person's card arrangement on the Zia page; null = the default. */
/** A row of the notes page or "Zuletzt bearbeitet". */
export interface RecentItem {
  id: string;
  type: string;
  title: string | null;
  excerpt: string | null;
  editedAt: string;
  pinned: boolean;
}

export interface DashboardLayout {
  order: string[];
  hidden: string[];
  collapsed: string[];
}

export interface AskResult {
  question: string;
  intent: string;
  answer: string;
  citations: Array<{ n: number; nodeId: string; title: string; chunkId?: string; quote?: string }>;
  mode: 'facts' | 'llm' | 'extractive' | 'none' | 'memory';
  model?: string;
  /** Without a model: the best matches as cards (amounts and dates from typed fields). */
  results?: Array<{ nodeId: string; type: string; title: string; date: string | null; amount: number | null; due: string | null }>;
  /** Memories the answer used, and new ones Zia noted (unconfirmed) while answering. */
  memories?: Array<Pick<Memory, 'id' | 'text' | 'kind'>>;
  noted?: Array<Pick<Memory, 'id' | 'text' | 'kind'>>;
}

/** Something Zia remembers about the user, from `/api/memory`. */
export interface Memory {
  id: string;
  kind: string;
  text: string;
  origin: string;
  review: 'unreviewed' | 'confirmed' | 'corrected' | 'rejected';
  pinned: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export type RememberStatus = 'created' | 'strengthened' | 'confirmed' | 'suppressed';

/** A group of entries the server recognised as a probable case (`/api/cases/candidates`). */
export interface CaseCandidate {
  key: string;
  title: string;
  org: { id: string; title: string } | null;
  topic: { id: string; title: string } | null;
  nodeIds: string[];
  first: string | null;
  last: string | null;
}

/** An entry that probably belongs to a case (new or existing), with the reasons why. */
export interface CaseMemberSuggestion {
  id: string;
  type: string;
  title: string | null;
  date: string | null;
  score: number;
  reasons: string[];
  inCase: { id: string; title: string | null } | null;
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
  /** Linked entries are spread over several domains: a rule would overfit. */
  generic: boolean;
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
  /** All domains of the account; older servers only send `domain` (the first one). */
  domains?: string[];
  domain: string | null;
  domainMode: DomainMode;
  enabled: boolean;
  config: Record<string, unknown>;
  hasSecret: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  stats: Record<string, unknown>;
  /** Tenant-shared (visible to everyone); otherwise the signed-in person's own account. */
  shared?: boolean;
  /** You shared it: you (or an admin) may make it personal again. */
  sharedByYou?: boolean;
}

/** A security-blocked file (server: services/quarantine.ts). */
export interface QuarantineItem {
  id: string;
  name: string;
  mime: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  receivedAt: string;
  ownerId: string | null;
  owner: string | null;
  source: 'upload' | 'email' | 'archive' | 'folder' | 'connector' | 'agent' | 'other';
  parent: { id: string; type: string; title: string | null; from: string | null } | null;
  flags: string[];
  reasons: string[];
  av: { status: string; signature?: string; engine?: string; version?: string } | null;
  scannedAt: string | null;
  canRelease: boolean;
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
    quarantined?: number;
    counts: Record<string, number>;
    usage: { calls: number; inputTokens: number; outputTokens: number; costUsd: number; errors: number };
    budgetUsd: number | null;
    policy: 'local_only' | 'cloud_allowed' | null;
    effectivePolicy: 'local_only' | 'cloud_allowed';
    /** The tenant's default IANA zone. */
    timezone?: string;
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
  system: { av?: { configured: boolean; ok: boolean; version?: string; error?: string; required?: boolean }; dbSizeBytes: number; jobs: Array<{ name: string; state: string; n: number }>; models: Record<string, ModelInfo> };
}

export interface AuthStatus {
  authEnabled: boolean;
  setupRequired: boolean;
  /** `locale` is the user's saved UI language; null means "follow the browser". */
  user: {
    email: string;
    displayName: string;
    role: string;
    superadmin?: boolean;
    locale?: 'de' | 'en' | null;
    /** IANA zone due phrases are counted in; null until the browser reported it. */
    timezone?: string | null;
    /** The zone follows the browser (default); false = fixed in the account dialog. */
    timezoneAuto?: boolean;
    /** The saved look; null = never chosen (this browser's choice stays). */
    theme?: Theme | null;
    /** Set once the person finished or put aside the setup assistant. */
    onboardedAt?: string | null;
    /** The assistant step to resume at. */
    onboardingStep?: string | null;
  } | null;
}

/** Where Zia's language model runs and the tenant's privacy policy. */
export interface AiStatus {
  policy: 'local_only' | 'cloud_allowed';
  local: ModelInfo;
  cloudReady: boolean;
  canChange: boolean;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The JSON error body (e.g. `{ code: 'quota_exceeded', limit: 'bytes' }`). */
    readonly data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export type Feature = 'ask' | 'cloud_ai' | 'meetings' | 'connectors' | 'mcp' | 'cases' | 'memory' | 'map' | 'demo';
export type QuotaLevel = 'ok' | 'warn' | 'full';
export interface Usage {
  usedBytes: number;
  usedDocs: number;
  maxBytes: number | null;
  maxDocs: number | null;
  levels: { bytes: QuotaLevel; docs: QuotaLevel };
}
export interface Me {
  features: Feature[];
  usage: Usage;
}
export interface AdminGroup {
  id: string;
  name: string;
  maxBytes: number | null;
  maxDocs: number | null;
  features: Feature[];
  members: number;
}
export interface AdminGroups {
  defaultGroupId: string | null;
  features: Feature[];
  groups: AdminGroup[];
  users: Array<Usage & { id: string; email: string | null; displayName: string; role: string; groupId: string; superadmin: boolean }>;
}
export interface GroupInput {
  name: string;
  maxBytes: number | null;
  maxDocs: number | null;
  features: Feature[];
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Server-generated text (briefing, answers, task titles, built-in names) follows the UI language.
  const headers = new Headers(init?.headers);
  headers.set('x-zettra-locale', currentLocale());
  const res = await fetch(path, { ...init, headers });
  // An ended session (logout elsewhere, password change, expiry) sends the UI back to the login.
  if (res.status === 401 && !path.startsWith('/api/auth/')) window.dispatchEvent(new Event('zettra:unauthorized'));
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    let data: Record<string, unknown> = {};
    try {
      data = (await res.json()) as Record<string, unknown>;
      if (typeof data.error === 'string') message = data.error;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, message, data);
  }
  return res.json() as Promise<T>;
}

/**
 * One file into the Briefkasten with upload progress (fetch has none): `onProgress` gets 0–1.
 * Same headers and error shape as `request`.
 */
export function uploadFile(file: File, onProgress: (share: number) => void): Promise<{ filename: string; nodeId: string; duplicate: boolean }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append('file', file);
    xhr.open('POST', '/api/inbox');
    xhr.setRequestHeader('x-zettra-locale', currentLocale());
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onerror = () => reject(new ApiError(0, 'network error'));
    xhr.onload = () => {
      const body = xhr.response as { results?: Array<{ filename: string; nodeId: string; duplicate: boolean }>; error?: string } | null;
      if (xhr.status === 401) window.dispatchEvent(new Event('zettra:unauthorized'));
      const r = body?.results?.[0];
      if (xhr.status >= 200 && xhr.status < 300 && r) resolve(r);
      else reject(new ApiError(xhr.status, body?.error ?? `${xhr.status} ${xhr.statusText}`));
    };
    xhr.send(form);
  });
}

export const jsonBody = (body: unknown): RequestInit => ({
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** Admin calls: the bearer token when one was entered, else the super-admin session cookie. */
function adminInit(token: string, init: RequestInit = {}): RequestInit {
  return { ...init, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } };
}

export interface CalEvent {
  kind: 'event';
  id: string;
  title: string | null;
  start: string;
  end: string | null;
  allDay: boolean;
  location: string | null;
  accountId: string | null;
  accountName: string | null;
  notes: number;
}
export interface CalTask {
  kind: 'task';
  id: string;
  title: string | null;
  date: string;
  taskKind: string;
  done: boolean;
  nodeId: string | null;
  nodeTitle: string | null;
}
export interface CalDeadline {
  kind: 'deadline';
  id: string;
  key: 'due_date' | 'response_deadline' | 'cancel_by' | 'contract_end' | string;
  date: string;
  nodeId: string;
  nodeTitle: string | null;
  review: string;
}
export interface CalDocument {
  kind: 'document';
  id: string;
  type: string;
  title: string | null;
  date: string;
  source: string | null;
}
export interface CalendarRange {
  from: string;
  to: string;
  events: CalEvent[];
  tasks: CalTask[];
  deadlines: CalDeadline[];
  documents: CalDocument[];
}

export type BoardStatus = 'backlog' | 'todo' | 'doing' | 'done';
/** A Kanban card: a task node in its column (GET /api/board). */
export interface BoardCard {
  id: string;
  title: string;
  kind: string;
  status: BoardStatus;
  /** Fractional position key within the column (@zettra/core/rank). */
  rank: string;
  due: string | null;
  doneAt: string | null;
  assignee: { id: string | null; title: string } | null;
  case: { id: string; title: string | null } | null;
  machine: 'zia' | 'agent' | null;
  /** Assigned to my person node, or nobody's and made by me ("Nur meine"). */
  mine: boolean;
}
export interface Board {
  cards: BoardCard[];
  hiddenDone: number;
  /** Cards per column beyond what the board loads. */
  truncated: Record<BoardStatus, number>;
  /** Open tasks outside the selected domain. */
  outsideDomain: number;
  /** The account is linked to its person node ("Das bin ich"). */
  linked: boolean;
}

/** "Das bin ich": the account's person node, or a person (same e-mail) to confirm. */
export interface MyPerson {
  person: { id: string; title: string | null } | null;
  suggestion: { id: string; title: string | null } | null;
}

export type CaseStatus = 'open' | 'waiting' | 'closed';
export interface CaseSummary {
  id: string;
  title: string | null;
  status: CaseStatus;
  statusSource: 'user' | 'auto';
  members: number;
  openTasks: number;
  nextDue: string | null;
  firstAt: string | null;
  lastAt: string | null;
  auto: boolean;
  unreviewed: number;
}
export interface CaseDetail extends CaseSummary {
  timeline: Array<{
    id: string;
    type: string;
    title: string | null;
    summary: string | null;
    date: string | null;
    membership: { edgeId: string; review: string; origin: string };
    mailClass: string | null;
    /** Set by servers that report thumbnails per member; without it no thumbnail is requested. */
    thumb?: boolean;
  }>;
  tasks: Array<{ id: string; title: string; taskKind?: string; due: string | null; done: boolean; nodeId: string; amount?: number | null }>;
  parties: Array<{ id: string; type: string; title: string | null; n: number }>;
}

/** Edge kinds `POST /api/inbox` accepts for `linkKind`. */
export type DropLinkKind = 'related' | 'notes_of' | 'attachment_of' | 'about_topic' | 'tagged_with' | 'part_of' | 'in_case' | 'follows_up' | 'invoice_for';

const dq = (domain?: string) => (domain && domain !== 'all' ? `domain=${encodeURIComponent(domain)}` : '');

export const api = {
  accounts: () => request<Account[]>('/api/accounts'),
  createAccount: (input: Record<string, unknown>) => request<Account>('/api/accounts', { method: 'POST', ...jsonBody(input) }),
  quarantine: () => request<{ admin: boolean; items: QuarantineItem[] }>('/api/quarantine'),
  quarantineCount: () => request<{ count: number }>('/api/quarantine/count'),
  rescanQuarantined: (id: string) => request<{ verdict: 'clean' | 'suspicious' | 'quarantined' }>(`/api/quarantine/${id}/rescan`, { method: 'POST', ...jsonBody({}) }),
  releaseQuarantined: (id: string) => request<{ ok: true }>(`/api/quarantine/${id}/release`, { method: 'POST', ...jsonBody({ confirm: true }) }),
  /** Admins: the blocked file as a password ZIP; the password comes once, in a header. */
  quarantineZip: async (id: string): Promise<{ blob: Blob; password: string; filename: string }> => {
    const res = await fetch(`/api/quarantine/${id}/zip`, { method: 'POST', headers: { 'x-zettra-locale': currentLocale() } });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new ApiError(res.status, data.error ?? `${res.status} ${res.statusText}`, data);
    }
    const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get('content-disposition') ?? '')?.[1];
    return { blob: await res.blob(), password: res.headers.get('x-zip-password') ?? '', filename: name ? decodeURIComponent(name) : 'quarantine.zip' };
  },
  purgeQuarantined: (id: string) => request<{ ok: true }>(`/api/quarantine/${id}`, { method: 'DELETE', ...jsonBody({ confirm: true }) }),
  folderWatch: () => request<{ enabled: boolean; blocked: 'bytes' | 'docs' | null; waiting: number; failing: number }>('/api/folder-watch'),
  googleStatus: () => request<{ configured: boolean }>('/api/oauth/google/status'),
  googleStart: (input: { mail: boolean; calendar: boolean; domains?: string[]; domainMode?: DomainMode; name?: string }) =>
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
    ownerReset: (token: string, id: string) => request<{ link: string; expiresAt: string }>(`/api/admin/tenants/${id}/owner-reset`, adminInit(token, { method: 'POST' })),
    createTenant: (token: string, input: { name: string; ownerEmail?: string; demo?: boolean }) =>
      request<{ id: string; inviteLink?: string; inviteError?: string; seeded?: number }>('/api/admin/tenants', adminInit(token, { method: 'POST', body: JSON.stringify(input) })),
    seedTenant: (token: string, id: string, force = false) =>
      request<{ items: number; skipped: boolean }>(`/api/admin/tenants/${id}/seed`, adminInit(token, { method: 'POST', body: JSON.stringify({ force }) })),
    groups: (token: string, tenantId: string) => request<AdminGroups>(`/api/admin/tenants/${tenantId}/groups`, adminInit(token)),
    saveGroup: (token: string, tenantId: string, input: GroupInput, id?: string) =>
      request<{ id: string }>(`/api/admin/tenants/${tenantId}/groups${id ? `/${id}` : ''}`, adminInit(token, { method: id ? 'PUT' : 'POST', body: JSON.stringify(input) })),
    deleteGroup: (token: string, tenantId: string, id: string, moveTo?: string) =>
      request<{ ok: true }>(`/api/admin/tenants/${tenantId}/groups/${id}${moveTo ? `?moveTo=${moveTo}` : ''}`, adminInit(token, { method: 'DELETE' })),
    setDefaultGroup: (token: string, tenantId: string, groupId: string) =>
      request<{ ok: true }>(`/api/admin/tenants/${tenantId}/default-group`, adminInit(token, { method: 'PUT', body: JSON.stringify({ groupId }) })),
    setUserGroup: (token: string, tenantId: string, userId: string, groupId: string) =>
      request<{ ok: true }>(`/api/admin/tenants/${tenantId}/users/${userId}/group`, adminInit(token, { method: 'PUT', body: JSON.stringify({ groupId }) })),
  },
  cases: (status?: CaseStatus, domain?: string) => {
    const q = new URLSearchParams();
    if (status) q.set('status', status);
    if (domain && domain !== 'all') q.set('domain', domain);
    return request<CaseSummary[]>(`/api/cases?${q}`);
  },
  caseDetail: (id: string) => request<CaseDetail>(`/api/cases/${id}`),
  updateCase: (id: string, patch: { title?: string | null; status?: CaseStatus | null }) => request<{ ok: true }>(`/api/cases/${id}`, { method: 'PATCH', ...jsonBody(patch) }),
  createCase: (title: string, nodeIds: string[] = []) => request<{ id: string }>('/api/cases', { method: 'POST', ...jsonBody({ title, nodeIds }) }),
  caseCandidates: () => request<CaseCandidate[]>('/api/cases/candidates'),
  dismissCaseCandidate: (key: string) => request<{ ok: true }>(`/api/cases/candidates/${encodeURIComponent(key)}/dismiss`, { method: 'POST' }),
  caseSuggest: (title: string) => request<CaseMemberSuggestion[]>(`/api/cases/suggest?title=${encodeURIComponent(title)}`),
  caseSuggestions: (id: string) => request<CaseMemberSuggestion[]>(`/api/cases/${id}/suggestions`),
  addCaseMember: (id: string, nodeId: string) => request<{ ok: true; edgeId?: string; created?: boolean }>(`/api/cases/${id}/members/${nodeId}`, { method: 'PUT' }),
  removeCaseMember: (id: string, nodeId: string) => request<{ ok: true }>(`/api/cases/${id}/members/${nodeId}`, { method: 'DELETE' }),
  calendar: (from: string, to: string, domain?: string) => request<CalendarRange>(`/api/calendar?from=${from}&to=${to}${dq(domain) ? `&${dq(domain)}` : ''}`),
  dashboard: () => request<Dashboard>('/api/dashboard'),
  attention: (domain?: string) => request<Attention>(`/api/attention?${dq(domain)}`),
  brief: (domain?: string) => request<{ text: string; lines: string[] }>(`/api/brief?${dq(domain)}`),
  ask: (question: string, domain?: string) =>
    request<AskResult>('/api/ask', { method: 'POST', ...jsonBody({ question, ...(domain && domain !== 'all' ? { domain } : {}) }) }),
  updateTask: (id: string, patch: { done?: boolean; dismissed?: boolean; snoozeDays?: number; due?: string | null; status?: BoardStatus; rank?: string }) =>
    request<{ ok: true }>(`/api/tasks/${id}`, { method: 'PATCH', ...jsonBody(patch) }),
  createTask: (input: { title: string; due?: string; forNode?: string; status?: Exclude<BoardStatus, 'done'>; rank?: string; domain?: string }) =>
    request<{ id: string }>('/api/tasks', { method: 'POST', ...jsonBody(input) }),
  board: (allDone: boolean, domain?: string) =>
    request<Board>(`/api/board?${allDone ? 'done=all&' : ''}${dq(domain)}`),
  notes: (domain?: string) => request<RecentItem[]>(`/api/notes${domain && domain !== 'all' ? `?domain=${encodeURIComponent(domain)}` : ''}`),
  recent: (domain?: string) => request<RecentItem[]>(`/api/recent${domain && domain !== 'all' ? `?domain=${encodeURIComponent(domain)}` : ''}`),
  setNodeState: (id: string, patch: { seen?: boolean; done?: boolean; pinned?: boolean }) => request<{ ok: true }>(`/api/nodes/${id}/state`, { method: 'PUT', ...jsonBody(patch) }),
  dashboardLayout: () => request<{ layout: DashboardLayout | null }>('/api/dashboard/layout'),
  saveDashboardLayout: (layout: DashboardLayout | null) => request<{ layout: DashboardLayout | null }>('/api/dashboard/layout', { method: 'PUT', ...jsonBody({ layout }) }),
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
  authStatus: () => request<AuthStatus>('/api/auth/status'),
  setup: (input: { code: string; email: string; password: string; displayName?: string }) => request<{ ok: true }>('/api/auth/setup', { method: 'POST', ...jsonBody(input) }),
  login: (email: string, password: string) => request<{ ok: true }>('/api/auth/login', { method: 'POST', ...jsonBody({ email, password }) }),
  logout: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST', ...jsonBody({}) }),
  updateProfile: (patch: { displayName?: string; locale?: 'de' | 'en' | null; timezone?: string; timezoneAuto?: boolean; theme?: Theme; onboardingStep?: string | null; onboarded?: boolean }) =>
    request<{ ok: true }>('/api/account/profile', { method: 'PATCH', ...jsonBody(patch) }),
  myPerson: () => request<MyPerson>('/api/account/person'),
  setMyPerson: (id: string | null) => request<MyPerson>('/api/account/person', { method: 'PUT', ...jsonBody({ id }) }),
  reminders: () => request<ReminderPrefs>('/api/account/reminders'),
  setReminders: (patch: Partial<ReminderPrefs>) => request<ReminderPrefs>('/api/account/reminders', { method: 'PUT', ...jsonBody(patch) }),
  inkStrokes: (nodeId: string, blockId: string) => request<Array<{ id: string; payload: StrokePayload }>>(`/api/nodes/${nodeId}/ink/${blockId}`),
  addInk: (nodeId: string, blockId: string, strokes: Array<{ id: string; payload: StrokePayload }>) =>
    request<{ ids: string[] }>(`/api/nodes/${nodeId}/ink/${blockId}`, { method: 'POST', ...jsonBody({ strokes }) }),
  deleteInk: (nodeId: string, ids: string[]) => request<{ deleted: number }>(`/api/nodes/${nodeId}/ink`, { method: 'DELETE', ...jsonBody({ ids }) }),
  changePassword: (current: string, next: string) => request<{ ok: true }>('/api/account/password', { method: 'POST', ...jsonBody({ current, next }) }),
  people: () =>
    request<{
      users: Array<{ id: string; email: string | null; displayName: string; role: string; lastLoginAt: string | null; isYou: boolean }>;
      invites: Array<{ email: string; role: string; expiresAt: string }>;
    }>('/api/account/people'),
  me: () => request<Me>('/api/account/me'),
  groups: () => request<{ defaultGroupId: string | null; groups: Array<{ id: string; name: string }> }>('/api/account/groups'),
  mcpTokens: () => request<Array<{ id: string; name: string; createdAt: string; lastUsedAt: string | null }>>('/api/account/mcp-tokens'),
  createMcpToken: (name: string) => request<{ id: string; token: string; name: string }>('/api/account/mcp-tokens', { method: 'POST', ...jsonBody({ name }) }),
  revokeMcpToken: (id: string) => request<{ ok: true }>(`/api/account/mcp-tokens/${id}`, { method: 'DELETE' }),
  invite: (input: { email: string; role: 'owner' | 'member'; displayName?: string; groupId?: string }) =>
    request<{ link: string; expiresAt: string }>('/api/account/invites', { method: 'POST', ...jsonBody(input) }),
  resetLink: (userId: string) => request<{ link: string; expiresAt: string }>(`/api/account/users/${userId}/reset`, { method: 'POST', ...jsonBody({}) }),
  linkInfo: (token: string) => request<{ purpose: 'invite' | 'reset'; email: string; displayName: string | null; tenantName: string }>('/api/auth/link', { method: 'POST', ...jsonBody({ token }) }),
  acceptLink: (token: string, password: string, displayName?: string) =>
    request<{ ok: true; email: string }>('/api/auth/accept', { method: 'POST', ...jsonBody({ token, password, ...(displayName ? { displayName } : {}) }) }),
  addUser: (input: { email: string; password: string; displayName?: string; role: 'owner' | 'member' }) => request<{ id: string }>('/api/account/users', { method: 'POST', ...jsonBody(input) }),
  nodeCounts: (type: string) => request<{ all: number; normal: number; bulk: number; spam: number; quarantined: number }>(`/api/nodes/counts?type=${encodeURIComponent(type)}`),
  nodes: (params: { type?: string; limit?: number; mailClass?: MailClass; security?: string; includeSpam?: boolean } = {}) => {
    const q = new URLSearchParams();
    if (params.type) q.set('type', params.type);
    if (params.limit) q.set('limit', String(params.limit));
    if (params.mailClass) q.set('mailClass', params.mailClass);
    if (params.security) q.set('security', params.security);
    if (params.includeSpam) q.set('includeSpam', '1');
    return request<NodeSummary[]>(`/api/nodes?${q}`);
  },
  node: (id: string) => request<NodeDetail>(`/api/nodes/${id}`),
  updateNode: (id: string, patch: { title?: string; summary?: string }) =>
    request<{ ok: true }>(`/api/nodes/${id}`, { method: 'PATCH', ...jsonBody(patch) }),
  deleteNode: (id: string) => request<{ ok: true }>(`/api/nodes/${id}`, { method: 'DELETE' }),
  restoreNode: (id: string) => request<{ ok: true }>(`/api/nodes/${id}/restore`, { method: 'POST' }),
  remember: (text: string, kind?: string, personal?: boolean) =>
    request<{ status: RememberStatus; memory?: Memory }>('/api/memory', { method: 'POST', ...jsonBody({ text, ...(kind ? { kind } : {}), ...(personal ? { personal } : {}) }) }),
  aiStatus: () => request<AiStatus>('/api/ai'),
  setAiPolicy: (policy: AiStatus['policy']) => request<{ policy: AiStatus['policy'] }>('/api/ai/policy', { method: 'PUT', ...jsonBody({ policy }) }),
  seedDemo: () => request<{ items: number; skipped: boolean }>('/api/demo', { method: 'POST', ...jsonBody({}) }),
  memories: (q?: string) => request<Memory[]>(`/api/memory${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  updateMemory: (id: string, patch: Partial<Pick<Memory, 'text' | 'kind' | 'pinned' | 'review'>>) =>
    request<Memory>(`/api/memory/${id}`, { method: 'PATCH', ...jsonBody(patch) }),
  forgetMemory: (id: string) => request<{ ok: true }>(`/api/memory/${id}`, { method: 'DELETE' }),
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
  /** Upload that lands somewhere specific: linked to a node, in a domain and/or tagged (drag & drop targets). */
  uploadTo: async (files: File[], target: { linkTo?: string; linkKind?: DropLinkKind; domain?: string; tag?: string }) => {
    const form = new FormData();
    for (const f of files) form.append('file', f);
    for (const [k, v] of Object.entries(target)) if (v) form.append(k, v);
    return request<{ results: Array<{ filename: string; nodeId: string; duplicate: boolean }> }>('/api/inbox', { method: 'POST', body: form });
  },
  setMailClass: (id: string, mailClass: MailClass, rememberSender = false) =>
    request<{ mailClass: MailClass; senderId: string | null; reclassified: number }>(`/api/nodes/${id}/mail-class`, { method: 'POST', ...jsonBody({ mailClass, rememberSender }) }),
  removeMailRule: (personId: string) => request<{ ok: true }>(`/api/senders/${personId}/mail-rule`, { method: 'DELETE' }),
  setSecurity: (id: string, action: 'release' | 'quarantine') => request<{ ok: true }>(`/api/nodes/${id}/security`, { method: 'POST', ...jsonBody({ action }) }),
  tagNode: (id: string, name: string) => request<{ tagId: string }>(`/api/nodes/${id}/tags`, { method: 'POST', ...jsonBody({ name }) }),
  addEdge: (src: string, dst: string, kind: string) => request<{ id: string; created?: boolean }>('/api/edges', { method: 'POST', ...jsonBody({ src, dst, kind }) }),
  /** Undo of a link or case membership the user just made (only their own confirmed edge). */
  removeEdge: (id: string) => request<{ ok: true }>(`/api/edges/${id}`, { method: 'DELETE' }),
  /** A quick note; `attachments` are files uploaded beforehand that hang on it (`attachment_of`). */
  note: (text: string, attachments: string[] = [], doc?: unknown) =>
    request<{ nodeId: string; duplicate: boolean }>('/api/inbox/note', { method: 'POST', ...jsonBody({ text, ...(attachments.length ? { attachments } : {}), ...(doc ? { doc } : {}) }) }),
  search: (q: string, type?: string, domain?: string, literal?: string[], limit?: number) =>
    request<SearchResult>(
      `/api/search?q=${encodeURIComponent(q)}${type ? `&type=${type}` : ''}${dq(domain) ? `&${dq(domain)}` : ''}${literal?.length ? `&literal=${encodeURIComponent(literal.join(','))}` : ''}${limit ? `&limit=${limit}` : ''}`,
    ),
  tags: (q = '', limit = 20) => request<TagSummary[]>(`/api/tags?q=${encodeURIComponent(q)}&limit=${limit}`),
  tag: (id: string) => request<TagDetail>(`/api/tags/${id}`),
  updateTag: (id: string, patch: { title?: string; description?: string; parentId?: string | null; color?: string | null }) =>
    request<{ ok: true; members: number }>(`/api/tags/${id}`, { method: 'PATCH', ...jsonBody(patch) }),
  tagMembers: (id: string, change: { add?: string[]; remove?: string[] }) =>
    request<{ added: number; removed: number }>(`/api/tags/${id}/members`, { method: 'POST', ...jsonBody(change) }),
  scanTag: (id: string) => request<{ queued: boolean; current?: boolean }>(`/api/tags/${id}/scan`, { method: 'POST' }),
  /** One folder level; `segments` are tag names or ids, years (2025), months (2025-03), `typ:key`. */
  folder: (segments: string[], opts: { limit?: number; sort?: 'asc' | 'desc'; tag?: string } = {}) =>
    request<FolderView>(
      `/api/folder?path=${encodeURIComponent(segments.map(encodeURIComponent).join('/'))}${opts.limit ? `&limit=${opts.limit}` : ''}${opts.sort ? `&sort=${opts.sort}` : ''}${opts.tag ? `&tag=${opts.tag}` : ''}`,
    ),
  suggest: (q: string) => request<Suggestion[]>(`/api/suggest?q=${encodeURIComponent(q)}`),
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
