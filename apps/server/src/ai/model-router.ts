import type { Config } from '../config.js';
import { ClaudeClient } from './claude.js';

/**
 * Every model call goes through this router (design doc §9). It
 *  1. checks the privacy policy before routing (invariant 8),
 *  2. talks to OpenAI-compatible HTTP endpoints (vLLM, Ollama, TEI, Whisper servers),
 *  3. reports each call so it can be logged as a `model_run`.
 *
 * All configured endpoints are self-hosted and count as `local`.
 * SPEC-GAP: cloud providers (Claude) as opt-in backends with `cloud_allowed` policy.
 */

export type ModelRole = 'llm' | 'embed' | 'ocr' | 'asr' | 'diarize';
export type PrivacyPolicy = 'local_only' | 'cloud_allowed';
export type ProviderLocality = 'local' | 'cloud';

export interface ModelCallReport {
  purpose: string;
  provider: string;
  model: string;
  promptVersion?: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs: number;
  ok: boolean;
  error?: string;
  /** USD, for cloud calls (budgets). */
  costUsd?: number;
}

/** Supplied by the platform settings (super admin): key, model per purpose, budget. */
export interface CloudProvider {
  ready(): boolean;
  anthropicKey(): string | undefined;
  modelFor(purpose: string): string;
  checkBudget(tenantId: string): Promise<void>;
  costUsd(model: string, inputTokens?: number, outputTokens?: number): number;
}

export type ModelCallReporter = (report: ModelCallReport) => Promise<void> | void;

interface Endpoint {
  url: string;
  model: string;
  locality: ProviderLocality;
}

export class PrivacyViolation extends Error {}

export function assertAllowed(policy: PrivacyPolicy, locality: ProviderLocality): void {
  if (policy === 'local_only' && locality !== 'local') {
    throw new PrivacyViolation('local_only data must not be sent to a cloud provider');
  }
}

export class ModelRouter {
  private readonly endpoints: Partial<Record<ModelRole, Endpoint>>;
  private cloud: CloudProvider | undefined;

  constructor(
    private readonly config: Config,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    const ep = (url: string | undefined, model: string): Endpoint | undefined =>
      url ? { url, model, locality: 'local' } : undefined;
    this.endpoints = {
      llm: ep(config.LLM_URL, config.LLM_MODEL),
      embed: ep(config.EMBED_URL, config.EMBED_MODEL),
      ocr: ep(config.OCR_URL, config.OCR_MODEL),
      asr: ep(config.ASR_URL, config.ASR_MODEL),
      diarize: ep(config.DIARIZE_URL, config.DIARIZE_MODEL),
    };
  }

  /** The tenant-wide default policy; per-document restrictions can only make it stricter. */
  get defaultPolicy(): PrivacyPolicy {
    return this.config.ZETTRA_AI_POLICY;
  }

  /** Whether a language model may be used for data under `policy` (local first, cloud opt-in). */
  setCloud(provider: CloudProvider): void {
    this.cloud = provider;
  }

  llmAvailable(policy: PrivacyPolicy): boolean {
    return this.endpoints.llm !== undefined || (policy === 'cloud_allowed' && !!this.cloud?.ready());
  }

  describeLlm(): { configured: boolean; model?: string; url?: string; cloud?: boolean } {
    if (this.endpoints.llm) return { configured: true, model: this.endpoints.llm.model, url: this.endpoints.llm.url };
    if (this.cloud?.ready()) return { configured: true, model: this.cloud.modelFor('enrich'), cloud: true };
    return { configured: false };
  }

  /** Free-text completion (used by Ask). Local endpoint first, Claude only if the policy allows. */
  async chatText(
    prompt: string,
    opts: { purpose: string; policy: PrivacyPolicy; promptVersion?: string; report?: ModelCallReporter; tenantId?: string },
  ): Promise<string> {
    if (this.endpoints.llm) {
      return this.call('llm', opts.purpose, opts.policy, opts.report, async (e) => {
        const data = await this.postJson(
          `${e.url}/chat/completions`,
          { model: e.model, temperature: 0, messages: [{ role: 'user', content: prompt }] },
          180_000,
        );
        return {
          value: String(data?.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim(),
          inputTokens: data?.usage?.prompt_tokens,
          outputTokens: data?.usage?.completion_tokens,
        };
      }, opts.promptVersion);
    }
    return this.cloudCall(prompt, opts);
  }

  private async cloudCall(
    prompt: string,
    opts: { purpose: string; policy: PrivacyPolicy; promptVersion?: string; report?: ModelCallReporter; tenantId?: string },
  ): Promise<string> {
    const key = this.cloud?.ready() ? this.cloud.anthropicKey() : undefined;
    if (!this.cloud || !key) throw new Error('no language model configured (LLM_URL or Anthropic key)');
    assertAllowed(opts.policy, 'cloud');
    // Budgets are enforced before the call; callers fall back to heuristics / extractive answers.
    if (opts.tenantId) await this.cloud.checkBudget(opts.tenantId);
    const model = this.cloud.modelFor(opts.purpose);
    const started = Date.now();
    try {
      const r = await new ClaudeClient(key, model).complete(prompt, { effort: 'low' });
      await opts.report?.({
        purpose: opts.purpose,
        provider: 'anthropic',
        model: r.model,
        latencyMs: Date.now() - started,
        ok: true,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        costUsd: this.cloud.costUsd(model, r.inputTokens, r.outputTokens),
        ...(opts.promptVersion ? { promptVersion: opts.promptVersion } : {}),
      });
      return r.text;
    } catch (err) {
      await opts.report?.({
        purpose: opts.purpose,
        provider: 'anthropic',
        model,
        latencyMs: Date.now() - started,
        ok: false,
        error: (err as Error).message.slice(0, 500),
        ...(opts.promptVersion ? { promptVersion: opts.promptVersion } : {}),
      });
      throw err;
    }
  }

  available(role: ModelRole): boolean {
    return this.endpoints[role] !== undefined;
  }

  describe(role: ModelRole): { configured: boolean; model?: string; url?: string } {
    const e = this.endpoints[role];
    return e ? { configured: true, model: e.model, url: e.url } : { configured: false };
  }

  private endpoint(role: ModelRole, policy: PrivacyPolicy): Endpoint {
    const e = this.endpoints[role];
    if (!e) throw new Error(`no model endpoint configured for role "${role}"`);
    assertAllowed(policy, e.locality);
    return e;
  }

  private async call<T>(
    role: ModelRole,
    purpose: string,
    policy: PrivacyPolicy,
    report: ModelCallReporter | undefined,
    run: (e: Endpoint) => Promise<{ value: T; inputTokens?: number; outputTokens?: number }>,
    promptVersion?: string,
  ): Promise<T> {
    const e = this.endpoint(role, policy);
    const started = Date.now();
    try {
      const r = await run(e);
      await report?.({
        purpose,
        provider: e.url,
        model: e.model,
        latencyMs: Date.now() - started,
        ok: true,
        ...(promptVersion ? { promptVersion } : {}),
        ...(r.inputTokens !== undefined ? { inputTokens: r.inputTokens } : {}),
        ...(r.outputTokens !== undefined ? { outputTokens: r.outputTokens } : {}),
      });
      return r.value;
    } catch (err) {
      await report?.({
        purpose,
        provider: e.url,
        model: e.model,
        latencyMs: Date.now() - started,
        ok: false,
        error: (err as Error).message.slice(0, 500),
        ...(promptVersion ? { promptVersion } : {}),
      });
      throw err;
    }
  }

  private async postJson(url: string, body: unknown, timeoutMs: number): Promise<any> {
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.config.MODEL_API_KEY}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`${url} → HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.json();
  }

  /** Chat completion constrained to a JSON object; returns the parsed object. */
  async chatJson(
    prompt: string,
    opts: { purpose: string; policy: PrivacyPolicy; promptVersion?: string; report?: ModelCallReporter; tenantId?: string },
  ): Promise<unknown> {
    if (!this.endpoints.llm) return parseJsonLoose(await this.cloudCall(prompt, opts));
    return this.call(
      'llm',
      opts.purpose,
      opts.policy,
      opts.report,
      async (e) => {
        const data = await this.postJson(
          `${e.url}/chat/completions`,
          {
            model: e.model,
            temperature: 0,
            response_format: { type: 'json_object' },
            messages: [{ role: 'user', content: prompt }],
          },
          180_000,
        );
        const content: string = data?.choices?.[0]?.message?.content ?? '';
        return {
          value: parseJsonLoose(content),
          inputTokens: data?.usage?.prompt_tokens,
          outputTokens: data?.usage?.completion_tokens,
        };
      },
      opts.promptVersion,
    );
  }

  async embed(texts: string[], opts: { purpose: string; policy: PrivacyPolicy; report?: ModelCallReporter }): Promise<number[][]> {
    return this.call('embed', opts.purpose, opts.policy, opts.report, async (e) => {
      const data = await this.postJson(`${e.url}/embeddings`, { model: e.model, input: texts }, 120_000);
      const vectors: number[][] = (data?.data ?? [])
        .slice()
        .sort((a: { index: number }, b: { index: number }) => a.index - b.index)
        .map((d: { embedding: number[] }) => d.embedding);
      if (vectors.length !== texts.length) throw new Error('embedding count mismatch');
      return { value: vectors, inputTokens: data?.usage?.prompt_tokens };
    });
  }

  /** Vision-LLM OCR: returns Markdown that preserves the layout (headings, lists, tables). */
  async ocrImage(
    image: Uint8Array,
    mime: string,
    opts: { purpose: string; policy: PrivacyPolicy; report?: ModelCallReporter },
  ): Promise<string> {
    return this.call(
      'ocr',
      opts.purpose,
      opts.policy,
      opts.report,
      async (e) => {
        const dataUri = `data:${mime};base64,${Buffer.from(image).toString('base64')}`;
        const data = await this.postJson(
          `${e.url}/chat/completions`,
          {
            model: e.model,
            temperature: 0,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'image_url', image_url: { url: dataUri } },
                  {
                    type: 'text',
                    text: 'Transcribe all text in this image, including handwriting, as Markdown. Keep the reading order and structure (headings, lists, tables). Output only the transcription.',
                  },
                ],
              },
            ],
          },
          300_000,
        );
        return {
          value: String(data?.choices?.[0]?.message?.content ?? '').trim(),
          inputTokens: data?.usage?.prompt_tokens,
          outputTokens: data?.usage?.completion_tokens,
        };
      },
      'ocr-v1',
    );
  }

  async transcribe(
    audio: Uint8Array,
    filename: string,
    opts: { purpose: string; policy: PrivacyPolicy; report?: ModelCallReporter },
  ): Promise<{ text: string; language?: string; segments: Array<{ start: number; end: number; text: string; speaker?: string }> }> {
    return this.call('asr', opts.purpose, opts.policy, opts.report, async (e) => {
      const form = new FormData();
      form.append('file', new Blob([Buffer.from(audio)]), filename);
      form.append('model', e.model);
      form.append('response_format', 'verbose_json');
      const res = await this.fetchImpl(`${e.url}/audio/transcriptions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.config.MODEL_API_KEY}` },
        body: form,
        signal: AbortSignal.timeout(3_600_000),
      });
      if (!res.ok) throw new Error(`ASR HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const data: any = await res.json();
      const segments = Array.isArray(data?.segments)
        ? data.segments.map((s: any) => ({
            start: Number(s.start ?? 0),
            end: Number(s.end ?? 0),
            text: String(s.text ?? '').trim(),
            ...(s.speaker ? { speaker: String(s.speaker) } : {}),
          }))
        : [];
      return { value: { text: String(data?.text ?? ''), language: data?.language, segments } };
    });
  }

  /**
   * Speaker diarization + one embedding per speaker. Voices are biometric data, so this is always
   * routed under `local_only`, whatever the caller's policy (invariant 8).
   */
  async diarize(audio: Uint8Array, filename: string, opts: { purpose: string; report?: ModelCallReporter }): Promise<Diarization> {
    return this.call('diarize', opts.purpose, 'local_only', opts.report, async (e) => {
      const form = new FormData();
      form.append('file', new Blob([Buffer.from(audio)]), filename);
      form.append('model', e.model);
      const res = await this.fetchImpl(`${e.url}/diarize`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.config.MODEL_API_KEY}` },
        body: form,
        signal: AbortSignal.timeout(3_600_000),
      });
      if (!res.ok) throw new Error(`diarize HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      return { value: parseDiarization(await res.json()) };
    });
  }
}

export interface Diarization {
  segments: Array<{ start: number; end: number; speaker: string }>;
  /** One L2-normalised speaker embedding per diarization label. */
  embeddings: Record<string, number[]>;
}

/** Validates a diarizer response and re-normalises the embeddings (cosine needs unit vectors). */
export function parseDiarization(data: any): Diarization {
  if (!Array.isArray(data?.segments) || typeof data?.embeddings !== 'object' || data.embeddings === null) throw new Error('diarizer returned no segments/embeddings');
  const segments = data.segments
    .map((s: any) => ({ start: Number(s.start), end: Number(s.end), speaker: String(s.speaker ?? '') }))
    .filter((s: { start: number; end: number; speaker: string }) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start && s.speaker);
  const embeddings: Record<string, number[]> = {};
  for (const [label, v] of Object.entries(data.embeddings as Record<string, unknown>)) {
    if (!Array.isArray(v) || v.length === 0 || v.length > 4096) continue;
    const vec = v.map(Number);
    if (!vec.every(Number.isFinite)) continue;
    const norm = Math.sqrt(vec.reduce((s, x) => s + x * x, 0)) || 1;
    embeddings[label] = vec.map((x) => x / norm);
  }
  return { segments, embeddings };
}

/** Accepts plain JSON or JSON wrapped in a Markdown fence / thinking preamble. */
export function parseJsonLoose(content: string): unknown {
  const trimmed = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start !== -1 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error('model did not return JSON');
  }
}
