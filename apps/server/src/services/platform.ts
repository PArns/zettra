import { sql } from 'kysely';
import type { Config } from '../config.js';
import type { Db } from '../db/db.js';
import { json, withTenant, asSystem } from '../db/db.js';
import type { PrivacyPolicy } from '../ai/model-router.js';
import { SecretBox } from '../secrets.js';

/**
 * Platform-wide AI settings (super admin): the Anthropic key (encrypted), which Claude model is
 * used for what, global and per-tenant monthly budgets, and each tenant's AI policy. Cached in
 * memory so the model router can decide synchronously; refreshed on write and every minute.
 */

export const CLOUD_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] as const;
export type CloudModel = (typeof CLOUD_MODELS)[number];

/** USD per million tokens [input, output] (Anthropic first-party list prices). */
const PRICES: Record<string, [number, number]> = {
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
};

export function costUsd(model: string, inputTokens = 0, outputTokens = 0): number {
  let price = PRICES[model];
  if (!price) {
    const base = Object.keys(PRICES).find((k) => model.startsWith(k));
    price = base ? PRICES[base] : undefined;
  }
  if (!price) return 0;
  // Haiku 5.5 is more expensive for prompts above 100K tokens.
  if (model.startsWith('claude-haiku-5-5') && inputTokens > 100_000) price = [0.5, 2.5];
  return Math.round(((inputTokens * price[0] + outputTokens * price[1]) / 1_000_000) * 1e6) / 1e6;
}

export interface AiSettings {
  cloudEnabled: boolean;
  models: { enrich: CloudModel; ask: CloudModel };
  /** Monthly limit across all tenants in USD; null = unlimited. */
  globalBudgetUsd: number | null;
  /** Encrypted key, never leaves the server. */
  keySealed: string | null;
}

export interface TenantAi {
  policy: PrivacyPolicy | null;
  budgetUsd: number | null;
}

const DEFAULTS: AiSettings = {
  cloudEnabled: true,
  models: { enrich: 'claude-haiku-5-5', ask: 'claude-haiku-5-5' },
  globalBudgetUsd: null,
  keySealed: null,
};

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

export class BudgetExceeded extends Error {}

export class Platform {
  private ai: AiSettings = DEFAULTS;
  private google: { clientId?: string; secretSealed?: string } = {};
  private tenants = new Map<string, TenantAi>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: Db,
    private readonly secrets: SecretBox,
    private readonly config: Config,
  ) {}

  async start(): Promise<void> {
    await this.refresh();
    this.timer = setInterval(() => void this.refresh().catch(() => {}), 60_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async refresh(): Promise<void> {
    const row = await this.db.selectFrom('platform_setting').select('value').where('key', '=', 'ai').executeTakeFirst();
    const v = (row?.value ?? {}) as Partial<AiSettings>;
    this.ai = { ...DEFAULTS, ...v, models: { ...DEFAULTS.models, ...(v.models ?? {}) } };
    const g = await this.db.selectFrom('platform_setting').select('value').where('key', '=', 'google').executeTakeFirst();
    this.google = (g?.value ?? {}) as { clientId?: string; secretSealed?: string };
    const tenants = await this.db.selectFrom('tenant').select(['id', 'settings']).execute();
    this.tenants = new Map(
      tenants.map((t) => {
        const ai = ((t.settings as { ai?: Partial<TenantAi> }).ai ?? {}) as Partial<TenantAi>;
        return [t.id, { policy: ai.policy ?? null, budgetUsd: ai.budgetUsd ?? null }];
      }),
    );
  }

  /** A secret sealed in the old format is sealed again (with its AAD) when its settings are written. */
  private reseal(sealed: string | null | undefined, aad: string): string | undefined {
    if (!sealed) return undefined;
    if (!SecretBox.isLegacy(sealed)) return sealed;
    try {
      return this.secrets.encrypt(this.secrets.decrypt(sealed, aad), aad);
    } catch {
      return sealed;
    }
  }

  /** The Anthropic key: admin setting first, ANTHROPIC_API_KEY as fallback. */
  anthropicKey(): string | undefined {
    if (this.ai.keySealed) {
      try {
        return this.secrets.decrypt(this.ai.keySealed, 'platform:anthropic');
      } catch {
        return undefined;
      }
    }
    return this.config.ANTHROPIC_API_KEY;
  }

  cloudReady(): boolean {
    return this.ai.cloudEnabled && !!this.anthropicKey();
  }

  modelFor(purpose: string): CloudModel {
    return purpose === 'ask' ? this.ai.models.ask : this.ai.models.enrich;
  }

  /** A tenant's AI policy; the tenant setting wins over the server default. */
  policyFor(tenantId: string): PrivacyPolicy {
    return this.tenants.get(tenantId)?.policy ?? this.config.ZETTRA_AI_POLICY;
  }

  /** Throws BudgetExceeded when the tenant or the platform reached its monthly budget. */
  async checkBudget(tenantId: string): Promise<void> {
    const tenantBudget = this.tenants.get(tenantId)?.budgetUsd ?? null;
    if (tenantBudget !== null) {
      const spent = await this.monthCost(tenantId);
      if (spent >= tenantBudget) throw new BudgetExceeded(`monthly AI budget reached (${spent.toFixed(2)} of ${tenantBudget.toFixed(2)} USD)`);
    }
    if (this.ai.globalBudgetUsd !== null) {
      const spent = await this.monthCost();
      if (spent >= this.ai.globalBudgetUsd) throw new BudgetExceeded('platform AI budget reached');
    }
  }

  async monthCost(tenantId?: string): Promise<number> {
    if (tenantId) {
      const r = await withTenant(this.db, asSystem(tenantId), (tx) =>
        sql<{ c: string | null }>`select sum(cost_usd) as c from model_run where created_at >= date_trunc('month', now())`.execute(tx),
      );
      return Number(r.rows[0]?.c ?? 0);
    }
    let total = 0;
    for (const id of this.tenants.keys()) total += await this.monthCost(id);
    return total;
  }

  /** Google OAuth app (Gmail + Calendar API), set by the super admin. */
  googleClient(): GoogleClient | undefined {
    if (!this.google.clientId || !this.google.secretSealed) return undefined;
    try {
      return { clientId: this.google.clientId, clientSecret: this.secrets.decrypt(this.google.secretSealed, 'platform:google') };
    } catch {
      return undefined;
    }
  }

  googleView() {
    return { configured: !!this.googleClient(), clientId: this.google.clientId ?? null, redirectUri: `${this.config.PUBLIC_URL}/api/oauth/google/callback` };
  }

  async updateGoogle(patch: { clientId?: string; clientSecret?: string | null }) {
    const next = {
      clientId: patch.clientId ?? this.google.clientId,
      secretSealed: patch.clientSecret === null ? undefined : patch.clientSecret ? this.secrets.encrypt(patch.clientSecret.trim(), 'platform:google') : this.reseal(this.google.secretSealed, 'platform:google'),
    };
    await this.db
      .insertInto('platform_setting')
      .values({ key: 'google', value: json(next) })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: json(next), updated_at: new Date() }))
      .execute();
    await this.refresh();
  }

  // ---- admin writes ------------------------------------------------------------------------
  view() {
    const key = this.anthropicKey();
    return {
      cloudEnabled: this.ai.cloudEnabled,
      models: this.ai.models,
      globalBudgetUsd: this.ai.globalBudgetUsd,
      hasKey: !!key,
      keySource: this.ai.keySealed ? 'admin' : this.config.ANTHROPIC_API_KEY ? 'env' : null,
      keyHint: key ? `…${key.slice(-4)}` : null,
      availableModels: CLOUD_MODELS,
    };
  }

  async updateAi(patch: { anthropicKey?: string | null; models?: Partial<AiSettings['models']>; globalBudgetUsd?: number | null; cloudEnabled?: boolean }) {
    const next: AiSettings = {
      ...this.ai,
      ...(patch.cloudEnabled !== undefined ? { cloudEnabled: patch.cloudEnabled } : {}),
      ...(patch.globalBudgetUsd !== undefined ? { globalBudgetUsd: patch.globalBudgetUsd } : {}),
      models: { ...this.ai.models, ...(patch.models ?? {}) },
      ...(patch.anthropicKey !== undefined ? { keySealed: patch.anthropicKey ? this.secrets.encrypt(patch.anthropicKey.trim(), 'platform:anthropic') : null } : { keySealed: this.reseal(this.ai.keySealed, 'platform:anthropic') ?? null }),
    };
    await this.db
      .insertInto('platform_setting')
      .values({ key: 'ai', value: json(next) })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: json(next), updated_at: new Date() }))
      .execute();
    await this.refresh();
  }

  async updateTenant(tenantId: string, patch: { name?: string; policy?: PrivacyPolicy | null; budgetUsd?: number | null; timezone?: string }) {
    const t = await this.db.selectFrom('tenant').select(['settings']).where('id', '=', tenantId).executeTakeFirst();
    if (!t) return false;
    const settings = { ...(t.settings as Record<string, unknown>) };
    const ai = { ...((settings.ai as Record<string, unknown>) ?? {}) };
    if (patch.policy !== undefined) ai.policy = patch.policy;
    if (patch.budgetUsd !== undefined) ai.budgetUsd = patch.budgetUsd;
    settings.ai = ai;
    await this.db
      .updateTable('tenant')
      .set({ settings: json(settings), ...(patch.name ? { name: patch.name } : {}), ...(patch.timezone ? { timezone: patch.timezone } : {}) })
      .where('id', '=', tenantId)
      .execute();
    await this.refresh();
    return true;
  }

  tenantAi(tenantId: string): TenantAi {
    return this.tenants.get(tenantId) ?? { policy: null, budgetUsd: null };
  }
}
