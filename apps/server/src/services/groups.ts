import { quotaLevel, type QuotaUsage } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { newId, withTenant, asSystem, type Tx } from '../db/db.js';

/**
 * User groups (migration 0021): every person is in one group; the group sets the storage and
 * document limits and the features its members may use. `can` is the one feature check, used by
 * the API gate, the pipeline (cloud models) and the MCP server. Super admins may use everything.
 */

export const FEATURES = ['ask', 'cloud_ai', 'meetings', 'connectors', 'mcp', 'cases', 'memory', 'map', 'demo'] as const;
export type Feature = (typeof FEATURES)[number];

export class FeatureDisabled extends Error {
  constructor(readonly feature: Feature) {
    super(`feature_disabled: ${feature}`);
  }
}

export async function featuresInTx(tx: Tx, userId: string): Promise<Set<Feature>> {
  const r = await sql<{ feature: string | null; admin: boolean }>`
    select f.feature, zettra_is_superadmin(u.id) as admin
    from app_user u left join group_feature f on f.group_id = u.group_id
    where u.id = ${userId}::uuid`.execute(tx);
  if (r.rows.some((x) => x.admin)) return new Set(FEATURES);
  return new Set(r.rows.map((x) => x.feature).filter((f): f is Feature => (FEATURES as readonly string[]).includes(f ?? '')));
}

/** The features the actor may use. A system actor (no user: folder watcher, jobs) may use all. */
export async function featuresOf(ctx: AppContext, actor: Actor): Promise<Set<Feature>> {
  if (!actor.userId) return new Set(FEATURES);
  return withTenant(ctx.db, actor, (tx) => featuresInTx(tx, actor.userId));
}

export async function can(ctx: AppContext, actor: Actor, feature: Feature): Promise<boolean> {
  return (await featuresOf(ctx, actor)).has(feature);
}

export async function requireFeature(ctx: AppContext, actor: Actor, feature: Feature): Promise<void> {
  if (!(await can(ctx, actor, feature))) throw new FeatureDisabled(feature);
}

/** A new tenant's groups: "Standard" (the default) and "Unbegrenzt", both with every feature. */
export async function seedGroups(tx: Tx, tenantId: string): Promise<{ standard: string; unlimited: string }> {
  const standard = newId();
  const unlimited = newId();
  await tx
    .insertInto('user_group')
    .values([
      { id: standard, tenant_id: tenantId, name: 'Standard' },
      { id: unlimited, tenant_id: tenantId, name: 'Unbegrenzt' },
    ])
    .execute();
  await tx
    .insertInto('group_feature')
    .values([standard, unlimited].flatMap((g) => FEATURES.map((feature) => ({ tenant_id: tenantId, group_id: g, feature }))))
    .execute();
  return { standard, unlimited };
}

// ---- admin (super admin; owner connection, one tenant at a time through RLS) ---------------

export interface GroupInput {
  name: string;
  maxBytes: number | null;
  maxDocs: number | null;
  features: Feature[];
}

const num = (v: string | number | null) => (v == null ? null : Number(v));

/** Groups and people of a tenant with their usage, for the admin page. */
export async function tenantGroups(ctx: AppContext, tenantId: string) {
  const tenant = await ctx.db.selectFrom('tenant').select('default_group_id').where('id', '=', tenantId).executeTakeFirst();
  if (!tenant) return undefined;
  const admins = new Set((await ctx.db.selectFrom('credential').select('user_id').where('tenant_id', '=', tenantId).where('is_superadmin', '=', true).execute()).map((r) => r.user_id));
  return withTenant(ctx.db, asSystem(tenantId), async (tx) => {
    const groups = await tx.selectFrom('user_group').select(['id', 'name', 'max_bytes', 'max_docs']).orderBy('created_at').execute();
    const features = await tx.selectFrom('group_feature').select(['group_id', 'feature']).execute();
    const users = (
      await sql<{ id: string; email: string | null; display_name: string; role: string; group_id: string; used_bytes: string | null; used_docs: number | null; eff_bytes: string | null; eff_docs: number | null }>`
        select u.id, u.email, u.display_name, u.role, u.group_id, q.used_bytes, q.used_docs, l.max_bytes as eff_bytes, l.max_docs as eff_docs
        from app_user u left join user_usage q on q.user_id = u.id cross join lateral zettra_quota_limits(u.id) l
        order by u.created_at`.execute(tx)
    ).rows;
    return {
      defaultGroupId: tenant.default_group_id,
      features: FEATURES,
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        maxBytes: num(g.max_bytes),
        maxDocs: g.max_docs,
        features: features.filter((f) => f.group_id === g.id).map((f) => f.feature),
        members: users.filter((u) => u.group_id === g.id).length,
      })),
      users: users.map((u) => {
        const usage: QuotaUsage = { usedBytes: Number(u.used_bytes ?? 0), usedDocs: u.used_docs ?? 0, maxBytes: num(u.eff_bytes), maxDocs: u.eff_docs };
        return {
          id: u.id,
          email: u.email,
          displayName: u.display_name,
          role: u.role,
          groupId: u.group_id,
          superadmin: admins.has(u.id),
          ...usage,
          levels: { bytes: quotaLevel(usage.usedBytes, usage.maxBytes), docs: quotaLevel(usage.usedDocs, usage.maxDocs) },
        };
      }),
    };
  });
}

async function writeFeatures(tx: Tx, tenantId: string, groupId: string, features: Feature[]) {
  await tx.deleteFrom('group_feature').where('group_id', '=', groupId).execute();
  if (features.length) await tx.insertInto('group_feature').values([...new Set(features)].map((feature) => ({ tenant_id: tenantId, group_id: groupId, feature }))).execute();
}

/** Creates (no id) or updates a group. 'conflict' when the name is taken. */
export async function saveGroup(ctx: AppContext, tenantId: string, input: GroupInput, id?: string): Promise<string | 'not_found' | 'conflict'> {
  return withTenant(ctx.db, asSystem(tenantId), async (tx) => {
    const clash = await tx.selectFrom('user_group').select('id').where('name', '=', input.name).executeTakeFirst();
    if (clash && clash.id !== id) return 'conflict';
    const values = { name: input.name, max_bytes: input.maxBytes, max_docs: input.maxDocs };
    let groupId = id;
    if (groupId) {
      const r = await tx.updateTable('user_group').set(values).where('id', '=', groupId).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) return 'not_found';
    } else {
      groupId = newId();
      await tx.insertInto('user_group').values({ id: groupId, tenant_id: tenantId, ...values }).execute();
    }
    await writeFeatures(tx, tenantId, groupId, input.features);
    return groupId;
  });
}

/** Deletes a group after moving its members to `moveTo`; the default group cannot be deleted. */
export async function deleteGroup(ctx: AppContext, tenantId: string, id: string, moveTo?: string): Promise<'ok' | 'not_found' | 'is_default' | 'move_required'> {
  const tenant = await ctx.db.selectFrom('tenant').select('default_group_id').where('id', '=', tenantId).executeTakeFirst();
  if (tenant?.default_group_id === id) return 'is_default';
  return withTenant(ctx.db, asSystem(tenantId), async (tx) => {
    const group = await tx.selectFrom('user_group').select('id').where('id', '=', id).executeTakeFirst();
    if (!group) return 'not_found';
    const members = await tx.selectFrom('app_user').select(sql<number>`count(*)::int`.as('n')).where('group_id', '=', id).executeTakeFirstOrThrow();
    if (members.n > 0) {
      const target = moveTo && moveTo !== id ? await tx.selectFrom('user_group').select('id').where('id', '=', moveTo).executeTakeFirst() : undefined;
      if (!target) return 'move_required';
      await tx.updateTable('app_user').set({ group_id: target.id }).where('group_id', '=', id).execute();
    }
    await tx.deleteFrom('user_group').where('id', '=', id).execute();
    return 'ok';
  });
}

export async function setDefaultGroup(ctx: AppContext, tenantId: string, groupId: string): Promise<boolean> {
  const exists = await withTenant(ctx.db, asSystem(tenantId), (tx) => tx.selectFrom('user_group').select('id').where('id', '=', groupId).executeTakeFirst());
  if (!exists) return false;
  await ctx.db.updateTable('tenant').set({ default_group_id: groupId }).where('id', '=', tenantId).execute();
  return true;
}

/** Moves a person to another group; their usage stays, the new limits apply to the next write. */
export async function setUserGroup(ctx: AppContext, tenantId: string, userId: string, groupId: string): Promise<boolean> {
  return withTenant(ctx.db, asSystem(tenantId), async (tx) => {
    if (!(await tx.selectFrom('user_group').select('id').where('id', '=', groupId).executeTakeFirst())) return false;
    const r = await tx.updateTable('app_user').set({ group_id: groupId }).where('id', '=', userId).executeTakeFirst();
    return Number(r.numUpdatedRows) > 0;
  });
}

/** Groups of the caller's tenant (names only), for the owner's invite form. */
export async function groupNames(ctx: AppContext, actor: Actor) {
  const tenant = await ctx.db.selectFrom('tenant').select('default_group_id').where('id', '=', actor.tenantId).executeTakeFirst();
  const groups = await withTenant(ctx.db, actor, (tx) => tx.selectFrom('user_group').select(['id', 'name']).orderBy('created_at').execute());
  return { defaultGroupId: tenant?.default_group_id ?? null, groups };
}
