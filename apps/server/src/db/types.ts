import type { ColumnType, Generated } from 'kysely';

/** jsonb: read as parsed JSON, written as a JSON string (pg would turn JS arrays into PG arrays). */
export type Json = ColumnType<any, string, string>;
/** jsonb with a database default. */
type JsonDefault = ColumnType<any, string | undefined, string>;
/** nullable jsonb. */
type JsonNullable = ColumnType<any, string | null, string | null>;
/** numeric comes back as string from pg to avoid precision loss. */
type Numeric = ColumnType<string, number, number>;
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type DefaultTimestamp = ColumnType<Date, Date | string | undefined, Date | string>;

export interface TenantTable {
  id: string;
  name: string;
  plan: Generated<string>;
  settings: JsonDefault;
  timezone: Generated<string>;
  created_at: DefaultTimestamp;
  /** The group new people join (migration 0021). */
  default_group_id: ColumnType<string | null, string | null | undefined, string | null>;
}

/** A user group: limits (null = unlimited) and, in group_feature, the enabled features. */
export interface UserGroupTable {
  id: string;
  tenant_id: string;
  name: string;
  max_bytes: ColumnType<string | null, number | null | undefined, number | null>;
  max_docs: ColumnType<number | null, number | null | undefined, number | null>;
  created_at: DefaultTimestamp;
}

export interface GroupFeatureTable {
  tenant_id: string;
  group_id: string;
  feature: string;
}

/** Per-user usage counters, kept by a trigger on node. */
export interface UserUsageTable {
  user_id: string;
  tenant_id: string;
  used_bytes: ColumnType<string, number | undefined, number>;
  used_docs: Generated<number>;
  updated_at: DefaultTimestamp;
}

export interface McpTokenTable {
  token_hash: string;
  user_id: string;
  tenant_id: string;
  name: Generated<string>;
  created_at: DefaultTimestamp;
  last_used_at: Timestamp | null;
}

export interface AppUserTable {
  id: string;
  tenant_id: string;
  email: string | null;
  display_name: Generated<string>;
  role: Generated<string>;
  created_at: DefaultTimestamp;
  last_login_at: Timestamp | null;
  locale: string | null;
  timezone: string | null;
  /** Follow the browser's zone (migration 0025). */
  timezone_auto: Generated<boolean>;
  /** dark | light | system; null = never chosen (migration 0030). */
  theme: string | null;
  dashboard: JsonNullable;
  onboarded_at: Timestamp | null;
  onboarding_step: string | null;
  /** Filled from tenant.default_group_id by a trigger when not given. */
  group_id: ColumnType<string, string | undefined, string>;
  remind_days: Generated<number>;
  daily_brief: Generated<boolean>;
  /** The person node that is this account ("Das bin ich", migration 0032); set by the person only. */
  person_id: Generated<string | null>;
}

/** A task's Kanban column and place (migration 0031). */
export interface TaskBoardTable {
  node_id: string;
  tenant_id: string;
  status: 'backlog' | 'todo' | 'doing';
  rank: string;
  origin: Generated<'user' | 'agent' | 'system'>;
  updated_at: DefaultTimestamp;
}

export interface NodeUserStateTable {
  tenant_id: string;
  user_id: string;
  node_id: string;
  seen_at: Timestamp | null;
  done_at: Timestamp | null;
  pinned_at: Timestamp | null;
  updated_at: DefaultTimestamp;
}

export interface CredentialTable {
  email: string;
  user_id: string;
  tenant_id: string;
  password_hash: string;
  is_superadmin: Generated<boolean>;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export interface SessionTable {
  token_hash: string;
  user_id: string;
  tenant_id: string;
  created_at: DefaultTimestamp;
  last_seen_at: DefaultTimestamp;
  expires_at: Timestamp;
  user_agent: string | null;
}

export interface AuthTokenTable {
  token_hash: string;
  purpose: 'invite' | 'reset';
  tenant_id: string;
  user_id: string | null;
  email: string | null;
  role: string | null;
  display_name: string | null;
  created_by: string | null;
  created_at: DefaultTimestamp;
  expires_at: Timestamp;
  used_at: Timestamp | null;
  group_id: ColumnType<string | null, string | null | undefined, string | null>;
}

export interface ZiaMemoryTable {
  id: string;
  tenant_id: string;
  user_id: string | null;
  kind: string;
  text: string;
  key: string;
  subject_id: string | null;
  origin: string;
  review: Generated<string>;
  pinned: Generated<boolean>;
  confidence: Generated<number>;
  evidence: JsonDefault;
  use_count: Generated<number>;
  last_used_at: Timestamp | null;
  embedding: ColumnType<string | null, string | null | undefined, string | null>;
  tsv: ColumnType<string, never, never>;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export interface PageVersionTable {
  id: string;
  tenant_id: string;
  node_id: string;
  version: number;
  doc: ColumnType<any, string, string>;
  author_id: string | null;
  origin: Generated<string>;
  restored_from: number | null;
  based_on: string | null;
  chars: Generated<number>;
  created_at: DefaultTimestamp;
}

export interface SpaceTable {
  id: string;
  tenant_id: string;
  name: string;
  kind: Generated<string>;
  created_at: DefaultTimestamp;
}

export interface BlobTable {
  tenant_id: string;
  sha256: string;
  size_bytes: ColumnType<string, number, number>;
  mime: string | null;
  created_at: DefaultTimestamp;
}

export interface NodeTable {
  id: string;
  tenant_id: string;
  space_id: string;
  owner_id: string | null;
  /** 'shared' (whole tenant) | 'personal' (owner only; enforced by RLS, migration 0028). */
  visibility: Generated<'shared' | 'personal'>;
  type: string;
  title: string | null;
  summary: string | null;
  occurred_at: Timestamp | null;
  source: Generated<string>;
  source_ref: string | null;
  blob_sha256: string | null;
  mime: string | null;
  original_name: string | null;
  content_kind: string | null;
  lang: string | null;
  status: Generated<string>;
  error: string | null;
  props: JsonDefault;
  security: string | null;
  mail_class: string | null;
  /** Parent tag of a tag/topic (migration 0033); set by the user only. */
  parent_id: Generated<string | null>;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
  deleted_at: Timestamp | null;
}

export interface ExtractionTable {
  id: string;
  tenant_id: string;
  node_id: string;
  step: string;
  step_version: string;
  input_hash: string;
  model: string | null;
  status: string;
  error: string | null;
  output: JsonDefault;
  started_at: DefaultTimestamp;
  finished_at: Timestamp | null;
}

export interface NodeFieldTable {
  id: string;
  tenant_id: string;
  node_id: string;
  key: string;
  value_text: string | null;
  value_num: Numeric | null;
  value_date: Timestamp | null;
  value_node: string | null;
  value_bool: boolean | null;
  origin: string;
  confidence: Generated<number>;
  review: Generated<string>;
  extraction_id: string | null;
  evidence: JsonDefault;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export interface EdgeTable {
  id: string;
  tenant_id: string;
  src: string;
  dst: string;
  kind: string;
  origin: string;
  confidence: Generated<number>;
  review: Generated<string>;
  evidence: JsonDefault;
  extraction_id: string | null;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export interface ChunkTable {
  id: string;
  tenant_id: string;
  node_id: string;
  extraction_id: string | null;
  ord: number;
  text: string;
  anchor: JsonDefault;
  tsv: ColumnType<string, never, never>;
  embedding: ColumnType<string | null, string | null, string | null>;
  embedding_model: string | null;
}

export interface FeedbackTable {
  id: string;
  tenant_id: string;
  user_id: string | null;
  target_type: string;
  target_id: string;
  verdict: string;
  previous: JsonNullable;
  correction: JsonNullable;
  note: string | null;
  created_at: DefaultTimestamp;
}

export interface ModelRunTable {
  id: string;
  tenant_id: string;
  purpose: string;
  provider: string;
  model: string;
  prompt_version: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
  ok: boolean;
  error: string | null;
  cost_usd: ColumnType<string, number | undefined, number>;
  created_at: DefaultTimestamp;
}

export interface PlatformSettingTable {
  key: string;
  value: JsonDefault;
  updated_at: DefaultTimestamp;
}

export interface AccountTable {
  id: string;
  tenant_id: string;
  kind: string;
  name: string;
  config: JsonDefault;
  secret_ref: string | null;
  privacy: Generated<string>;
  cursor: JsonDefault;
  last_sync_at: Timestamp | null;
  last_error: string | null;
  created_at: DefaultTimestamp;
  /** null = tenant-shared account (migration 0023). */
  owner_id: string | null;
  /** Who shared it (migration 0026); only they or an admin make it personal again. */
  shared_by: Generated<string | null>;
}

export interface UtteranceTable {
  id: string;
  tenant_id: string;
  recording_id: string;
  ord: number;
  start_s: number;
  end_s: number;
  text: string;
  speaker_label: string | null;
  person_id: string | null;
  origin: Generated<string>;
  review: Generated<string>;
  confidence: Generated<number>;
  extraction_id: string | null;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export interface VoiceprintTable {
  person_id: string;
  tenant_id: string;
  embedding: number[];
  samples: Generated<number>;
  seconds: Generated<number>;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export interface NoteMarkTable {
  id: string;
  tenant_id: string;
  note_id: string;
  kind: 'stroke' | 'text';
  t: number;
  page: Generated<number>;
  payload: Json;
  created_at: DefaultTimestamp;
}

export interface InkStrokeTable {
  id: string;
  tenant_id: string;
  node_id: string;
  block_id: string;
  payload: Json;
  created_at: DefaultTimestamp;
}

export interface SpeakerQuestionTable {
  id: string;
  tenant_id: string;
  recording_id: string;
  speaker_label: string;
  snippet_start: number;
  snippet_end: number;
  candidates: JsonDefault;
  embedding: number[] | null;
  seconds: Generated<number>;
  status: Generated<'open' | 'answered' | 'skipped'>;
  answer_person_id: string | null;
  answered_by: 'user' | 'auto' | null;
  created_at: DefaultTimestamp;
  answered_at: Timestamp | null;
}

export interface ActionItemTable {
  id: string;
  tenant_id: string;
  meeting_id: string;
  recording_id: string;
  utterance_id: string | null;
  at: number;
  speaker: string | null;
  quote: string;
  key: string;
  title: string;
  assignee_id: string | null;
  assignee_name: string | null;
  assignee_self: Generated<boolean>;
  due: ColumnType<Date | null, string | null | undefined, string | null>;
  due_phrase: string | null;
  origin: string;
  review: Generated<string>;
  confidence: Generated<number>;
  extraction_id: string | null;
  model_run_id: string | null;
  task_id: string | null;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export interface DB {
  tenant: TenantTable;
  app_user: AppUserTable;
  space: SpaceTable;
  blob: BlobTable;
  node: NodeTable;
  extraction: ExtractionTable;
  node_field: NodeFieldTable;
  edge: EdgeTable;
  chunk: ChunkTable;
  feedback: FeedbackTable;
  model_run: ModelRunTable;
  account: AccountTable;
  platform_setting: PlatformSettingTable;
  credential: CredentialTable;
  session: SessionTable;
  auth_token: AuthTokenTable;
  zia_memory: ZiaMemoryTable;
  utterance: UtteranceTable;
  voiceprint: VoiceprintTable;
  note_mark: NoteMarkTable;
  ink_stroke: InkStrokeTable;
  speaker_question: SpeakerQuestionTable;
  page_version: PageVersionTable;
  node_user_state: NodeUserStateTable;
  user_group: UserGroupTable;
  group_feature: GroupFeatureTable;
  user_usage: UserUsageTable;
  mcp_token: McpTokenTable;
  action_item: ActionItemTable;
  task_board: TaskBoardTable;
}
