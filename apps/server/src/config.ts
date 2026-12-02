import { z } from 'zod';

const optionalUrl = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== '' ? v.trim().replace(/\/+$/, '') : undefined));

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  DATABASE_URL: z.string().default('postgres://postgres@localhost:5432/zettra'),
  /**
   * Optional superuser connection for migrations and role setup. When set, the server itself
   * connects as the (non-superuser) user in DATABASE_URL, which is created/updated on boot.
   */
  DATABASE_ADMIN_URL: z.string().optional().transform((v) => (v && v.trim() !== '' ? v.trim() : undefined)),
  PORT: z.coerce.number().int().default(4000),
  HOST: z.string().default('127.0.0.1'),
  /** api = HTTP only, worker = jobs only, all = both in one process (dev default). */
  ROLE: z.enum(['api', 'worker', 'all']).default('all'),
  DATA_DIR: z.string().default('./data'),
  /** Watched drop-box folder (scanner / synced folder). Empty disables the watcher. */
  INBOX_DIR: z.string().optional(),
  WEB_DIST_DIR: z.string().optional(),
  MAX_UPLOAD_MB: z.coerce.number().default(512),
  /** Files at most below one top-level mail or archive, across all nesting levels. */
  MAX_CONTAINER_FILES: z.coerce.number().int().min(1).default(1000),
  /** Login for the web UI and REST API. "off" only for tests or a trusted single-user network. */
  ZETTRA_AUTH: z.enum(['on', 'off']).default('on'),
  /** true behind a reverse proxy that sets X-Forwarded-For (login throttling per real client IP). */
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  /**
   * Number of reverse proxies in front of Zettra that append to X-Forwarded-For (the right-most
   * entries). Default: 1 with TRUST_PROXY=true, else 0 (the header is ignored).
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).optional(),
  /** Optional fixed first-run setup code; otherwise a random one is printed to the log at startup. */
  ZETTRA_SETUP_CODE: z.string().optional().transform((v) => (v && v.trim() !== '' ? v.trim() : undefined)),

  // Virus scanning: a clamd container (TCP INSTREAM). Without it only the built-in heuristics run.
  CLAMAV_HOST: z.string().optional().transform((v) => (v && v.trim() !== '' ? v.trim() : undefined)),
  CLAMAV_PORT: z.coerce.number().int().default(3310),
  /** true: files wait (job retries) while the scanner is unreachable instead of being processed unscanned. */
  AV_REQUIRED: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),

  // Model services — all OpenAI-compatible HTTP endpoints (vLLM, Ollama, TEI, speaches …).
  LLM_URL: optionalUrl,
  LLM_MODEL: z.string().default('qwen3:8b'),
  EMBED_URL: optionalUrl,
  EMBED_MODEL: z.string().default('bge-m3'),
  EMBED_DIM: z.coerce.number().int().default(1024),
  OCR_URL: optionalUrl,
  OCR_MODEL: z.string().default('PaddlePaddle/PaddleOCR-VL'),
  ASR_URL: optionalUrl,
  ASR_MODEL: z.string().default('Systran/faster-whisper-large-v3'),
  /** Speaker diarization + speaker embeddings (POST {url}/diarize). Always local: voices are biometric data. */
  DIARIZE_URL: optionalUrl,
  DIARIZE_MODEL: z.string().default('speaker-diarization'),
  MODEL_API_KEY: z.string().default('local'),

  // Opt-in cloud LLM (Claude). Used only when ZETTRA_AI_POLICY=cloud_allowed and no local LLM is set.
  ANTHROPIC_API_KEY: z.string().optional().transform((v) => (v && v.trim() !== '' ? v.trim() : undefined)),
  ZETTRA_AI_POLICY: z.enum(['local_only', 'cloud_allowed']).default('local_only'),
  /** Topics whose documents never leave the host, whatever the global policy says. */
  LOCAL_ONLY_TOPICS: z
    .string()
    .default('gesundheit,versicherung-kranken')
    .transform((v) => v.split(',').map((x) => x.trim()).filter(Boolean)),

  /** 32-byte key (hex/base64) for connector secrets; generated into DATA_DIR/secret.key if unset. */
  ZETTRA_SECRET_KEY: z.string().optional().transform((v) => (v && v.trim() !== '' ? v.trim() : undefined)),
  /**
   * Connectors may reach private/LAN hosts (read from the environment by security/net-guard.ts,
   * listed here for documentation). Off by default: a user-supplied URL must not reach internals.
   */
  ALLOW_PRIVATE_CONNECTOR_HOSTS: z.string().optional(),
  /** IMAP ports allowed besides 143 and 993 (comma-separated; read by security/net-guard.ts). */
  IMAP_EXTRA_PORTS: z.string().optional(),
  /** Minutes between automatic mail/calendar syncs (0 = manual only). */
  SYNC_INTERVAL_MIN: z.coerce.number().min(0).default(10),

  /** Public base URL of this instance (OAuth redirect URIs), e.g. https://zettra.example.org */
  PUBLIC_URL: z.string().default('http://localhost:4000').transform((v) => v.replace(/\/+$/, '')),
  /** Test hook: serve all Google endpoints (OAuth, Gmail, Calendar) from one base URL. */
  GOOGLE_API_BASE: optionalUrl,

  /** Bearer token for the super-admin API (/api/admin). Unset = super admin disabled. */
  ZETTRA_ADMIN_TOKEN: z.string().optional().transform((v) => (v && v.trim().length >= 16 ? v.trim() : undefined)),

  /** Bearer token for the MCP endpoint (/mcp). Unset = MCP disabled. */
  MCP_TOKEN: z.string().optional().transform((v) => (v && v.trim().length >= 16 ? v.trim() : undefined)),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
