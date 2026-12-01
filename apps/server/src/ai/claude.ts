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
    this.client = new Anthropic({ apiKey, timeout: 120_000, maxRetries: 2 });
  }

  async complete(prompt: string, opts: { maxTokens?: number; effort?: 'low' | 'medium' | 'high' } = {}) {
    const response = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: opts.maxTokens ?? 8000,
      // Re-run declined requests on a fallback model chosen by refusal category.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: opts.effort ?? 'low' },
      messages: [{ role: 'user', content: prompt }],
    });
    if (response.stop_reason === 'refusal') {
      throw new Error(`model declined the request (${response.stop_details?.category ?? 'unspecified'})`);
    }
    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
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
