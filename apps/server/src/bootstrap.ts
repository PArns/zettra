import { seedGroups } from './services/groups.js';
import { DEFAULT_TOPICS } from '@zettra/core';
import { json, newId, withTenant, asSystem, type Db } from './db/db.js';
import type { Actor } from './context.js';
import { seedDomains } from './services/domains.js';
import { seedSupertags } from './services/supertags.js';

/**
 * Ensures a tenant with an owner, a personal space and the default topic taxonomy exists.
 * Idempotent. SPEC-GAP: real sign-up / auth; v1 runs as the first tenant's owner.
 */
export async function ensureDefaultTenant(db: Db, name = 'Zettra'): Promise<Actor> {
  const existing = await db.selectFrom('tenant').select('id').orderBy('created_at').limit(1).executeTakeFirst();
  if (existing) {
    return withTenant(db, asSystem(existing.id), async (tx) => {
      const user = await tx.selectFrom('app_user').select('id').orderBy('created_at').limit(1).executeTakeFirstOrThrow();
      const space = await tx.selectFrom('space').select('id').orderBy('created_at').limit(1).executeTakeFirstOrThrow();
      const actor = { tenantId: existing.id, userId: user.id, spaceId: space.id };
      await seedTopics(db, actor);
      return actor;
    });
  }
  return createTenant(db, name);
}

/**
 * The actor background work acts as inside a tenant: its first user and first space. Jobs carry
 * only a tenant id; anything they create (mails, events) is owned within that same tenant.
 */
export async function tenantActor(db: Db, tenantId: string): Promise<Actor | undefined> {
  return withTenant(db, asSystem(tenantId), async (tx) => {
    const user = await tx.selectFrom('app_user').select('id').orderBy('created_at').limit(1).executeTakeFirst();
    const space = await tx.selectFrom('space').select('id').orderBy('created_at').limit(1).executeTakeFirst();
    return user && space ? { tenantId, userId: user.id, spaceId: space.id } : undefined;
  });
}

export async function createTenant(db: Db, name: string, displayName = ''): Promise<Actor> {
  const tenantId = newId();
  await db.insertInto('tenant').values({ id: tenantId, name }).execute();
  const { actor, standard } = await withTenant(db, asSystem(tenantId), async (tx) => {
    const userId = newId();
    const spaceId = newId();
    const { standard } = await seedGroups(tx, tenantId);
    await tx.insertInto('app_user').values({ id: userId, tenant_id: tenantId, email: null, display_name: displayName, group_id: standard }).execute();
    await tx.insertInto('space').values({ id: spaceId, tenant_id: tenantId, name: 'Persönlich' }).execute();
    return { actor: { tenantId, userId, spaceId }, standard };
  });
  await db.updateTable('tenant').set({ default_group_id: standard }).where('id', '=', tenantId).execute();
  await seedTopics(db, actor);
  return actor;
}

export async function seedTopics(db: Db, actor: Actor): Promise<void> {
  await withTenant(db, asSystem(actor.tenantId), async (tx) => {
    await seedDomains(tx, actor);
    await seedSupertags(tx, actor);
    const ids = new Map<string, string>();
    const fresh = new Set<string>();
    for (const t of DEFAULT_TOPICS) {
      const row = await tx
        .insertInto('node')
        .values({
          id: newId(),
          tenant_id: actor.tenantId,
          space_id: actor.spaceId,
          owner_id: actor.userId,
          type: 'topic',
          title: t.title,
          source: 'seed',
          source_ref: `topic:${t.key}`,
          status: 'ready',
          props: json({ key: t.key, hints: t.hints }),
        })
        .onConflict((oc) => oc.columns(['tenant_id', 'source', 'source_ref']).where('source_ref', 'is not', null).doNothing())
        .returning('id')
        .executeTakeFirst();
      const id =
        row?.id ??
        (
          await tx
            .selectFrom('node')
            .select('id')
            .where('source', '=', 'seed')
            .where('source_ref', '=', `topic:${t.key}`)
            .executeTakeFirstOrThrow()
        ).id;
      ids.set(t.key, id);
      if (row) fresh.add(t.key);
    }
    for (const t of DEFAULT_TOPICS) {
      if (!t.parent) continue;
      await tx
        .insertInto('edge')
        .values({
          id: newId(),
          tenant_id: actor.tenantId,
          src: ids.get(t.key)!,
          dst: ids.get(t.parent)!,
          kind: 'child_of',
          origin: 'rule',
          review: 'confirmed',
        })
        .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
        .execute();
      // The tag tree reads the typed column (migration 0033). Only a topic seeded just now gets its
      // parent: one the user cleared or moved stays as the user left it.
      if (fresh.has(t.key)) await tx.updateTable('node').set({ parent_id: ids.get(t.parent)! }).where('id', '=', ids.get(t.key)!).execute();
    }
  });
}
