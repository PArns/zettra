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
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
