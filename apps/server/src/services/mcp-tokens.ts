import { createHash, randomBytes } from 'node:crypto';
import type { Actor, AppContext } from '../context.js';
import { withTenant, asSystem } from '../db/db.js';

/**
 * Personal MCP tokens: an agent with such a token acts as exactly this person — their group's
 * features and limits, their personal memories, their tenant (RLS). Only the sha256 is stored.
 */
const PREFIX = 'zt_';
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');
/** A short, non-secret handle for listing and revoking (the first 16 hex chars of the hash). */
const handleOf = (hash: string) => hash.slice(0, 16);

export async function createMcpToken(ctx: AppContext, actor: Actor, name: string): Promise<{ id: string; token: string; name: string }> {
  const token = `${PREFIX}${randomBytes(32).toString('base64url')}`;
  const hash = hashOf(token);
  await ctx.db.insertInto('mcp_token').values({ token_hash: hash, user_id: actor.userId, tenant_id: actor.tenantId, name }).execute();
  return { id: handleOf(hash), token, name };
}

export async function listMcpTokens(ctx: AppContext, actor: Actor) {
  const rows = await ctx.db.selectFrom('mcp_token').select(['token_hash', 'name', 'created_at', 'last_used_at']).where('user_id', '=', actor.userId).orderBy('created_at').execute();
  return rows.map((r) => ({ id: handleOf(r.token_hash), name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at }));
}

export async function revokeMcpToken(ctx: AppContext, actor: Actor, id: string): Promise<boolean> {
  if (!/^[a-f0-9]{16}$/.test(id)) return false;
  const r = await ctx.db.deleteFrom('mcp_token').where('user_id', '=', actor.userId).where('token_hash', 'like', `${id}%`).executeTakeFirst();
  return Number(r.numDeletedRows) > 0;
}

/** The person behind a personal token, or undefined. */
export async function mcpTokenActor(ctx: AppContext, token: string): Promise<Actor | undefined> {
  if (!token.startsWith(PREFIX) || token.length > 200) return undefined;
  const hash = hashOf(token);
  const row = await ctx.db.selectFrom('mcp_token').select(['user_id', 'tenant_id', 'last_used_at']).where('token_hash', '=', hash).executeTakeFirst();
  if (!row) return undefined;
  if (!row.last_used_at || Date.now() - row.last_used_at.getTime() > 10 * 60_000) {
    await ctx.db.updateTable('mcp_token').set({ last_used_at: new Date() }).where('token_hash', '=', hash).execute();
  }
  const space = await withTenant(ctx.db, asSystem(row.tenant_id), (tx) => tx.selectFrom('space').select('id').orderBy('created_at').limit(1).executeTakeFirst());
  return space ? { tenantId: row.tenant_id, userId: row.user_id, spaceId: space.id } : undefined;
}
