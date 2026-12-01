import { z } from 'zod';

const optionalUrl = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== '' ? v.trim().replace(/\/+$/, '') : undefined));

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  DATABASE_URL: z.string().default('postgres://postgres@localhost:5432/zettra'),
  PORT: z.coerce.number().int().default(4000),
  HOST: z.string().default('127.0.0.1'),
  /** api = HTTP only, worker = jobs only, all = both in one process (dev default). */
  ROLE: z.enum(['api', 'worker', 'all']).default('all'),
  DATA_DIR: z.string().default('./data'),
  /** Watched drop-box folder (scanner / synced folder). Empty disables the watcher. */
  INBOX_DIR: z.string().optional(),
  WEB_DIST_DIR: z.string().optional(),
  MAX_UPLOAD_MB: z.coerce.number().default(512),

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
  MODEL_API_KEY: z.string().default('local'),

  // Opt-in cloud LLM (Claude). Used only when ZETTRA_AI_POLICY=cloud_allowed and no local LLM is set.
  ANTHROPIC_API_KEY: z.string().optional().transform((v) => (v && v.trim() !== '' ? v.trim() : undefined)),
  CLOUD_LLM_MODEL: z.string().default('claude-opus-5-5'),
  ZETTRA_AI_POLICY: z.enum(['local_only', 'cloud_allowed']).default('local_only'),
  /** Topics whose documents never leave the host, whatever the global policy says. */
  LOCAL_ONLY_TOPICS: z
    .string()
    .default('gesundheit,versicherung-kranken')
    .transform((v) => v.split(',').map((x) => x.trim()).filter(Boolean)),

  /** 32-byte key (hex/base64) for connector secrets; generated into DATA_DIR/secret.key if unset. */
  ZETTRA_SECRET_KEY: z.string().optional().transform((v) => (v && v.trim() !== '' ? v.trim() : undefined)),
  /** Minutes between automatic mail/calendar syncs (0 = manual only). */
  SYNC_INTERVAL_MIN: z.coerce.number().min(0).default(10),

  /** Bearer token for the MCP endpoint (/mcp). Unset = MCP disabled. */
  MCP_TOKEN: z.string().optional().transform((v) => (v && v.trim().length >= 16 ? v.trim() : undefined)),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
