import Anthropic from '@anthropic-ai/sdk';

/**
 * Opt-in cloud LLM (design doc §9). Only reachable through ModelRouter, which checks the privacy
 * policy first; local_only data never gets here (invariant 8).
 */
export class ClaudeClient {
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    readonly model: string,
  ) {
    this.client = new Anthropic({
      apiKey,
      timeout: 120_000,
      maxRetries: 2,
      ...(process.env.ANTHROPIC_BASE_URL ? { baseURL: process.env.ANTHROPIC_BASE_URL } : {}),
    });
  }

  async complete(prompt: string, opts: { maxTokens?: number; effort?: 'low' | 'medium' | 'high' } = {}) {
    const base = {
      model: this.model,
      max_tokens: opts.maxTokens ?? 8000,
      output_config: { effort: opts.effort ?? 'low' },
      messages: [{ role: 'user' as const, content: prompt }],
    };
    // Server-side refusal fallbacks exist for Opus/Sonnet 5.5 (not for Haiku 5.5).
    const response = SUPPORTS_FALLBACKS.test(this.model)
      ? await this.client.beta.messages.create({ ...base, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : await this.client.messages.create(base);
    if (response.stop_reason === 'refusal') {
      throw new Error(`model declined the request (${response.stop_details?.category ?? 'unspecified'})`);
    }
    const text = response.content
      .filter((b): b is Extract<(typeof response.content)[number], { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('');
    return {
      text,
      model: response.model,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    };
  }
}

const SUPPORTS_FALLBACKS = /^claude-(opus-5|sonnet-5-5|fable-5|mythos-5)/;
