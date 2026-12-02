import type pg from 'pg';

/**
 * Runtime role (audit L7): with DATABASE_ADMIN_URL set, migrations run over that (superuser)
 * connection and the server itself connects as the user named in DATABASE_URL — created or
 * updated here on every boot: LOGIN, no superuser/createdb/createrole, BYPASSRLS (it plays the
 * owner connection; tenant transactions still drop to `zettra_app`, where RLS applies), DML on
 * all tables, and the pg-boss schema as its own (pg-boss migrates it itself).
 */
export async function provisionAppRole(admin: pg.Pool, appUrl: string): Promise<void> {
  const url = new URL(appUrl);
  const role = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) throw new Error(`DATABASE_URL user "${role}" is not a plain role name`);
  if (!password) throw new Error('DATABASE_URL needs a password for the runtime role');
  const client = await admin.connect();
  try {
    const me = (await client.query<{ u: string }>('select current_user as u')).rows[0]!.u;
    if (me === role) return; // same user: nothing to separate
    const r = client.escapeIdentifier(role);
    await client.query('select pg_advisory_lock(7346522)');
    try {
      const exists = (await client.query('select 1 from pg_roles where rolname = $1', [role])).rowCount;
      await client.query(`${exists ? 'alter' : 'create'} role ${r} with login nosuperuser nocreatedb nocreaterole noreplication bypassrls password ${client.escapeLiteral(password)}`);
      await client.query(`grant zettra_app to ${r}`);
      await client.query(`grant usage on schema public to ${r}`);
      await client.query(`grant select, insert, update, delete on all tables in schema public to ${r}`);
      await client.query(`grant usage, select, update on all sequences in schema public to ${r}`);
      await client.query(`grant execute on all functions in schema public to ${r}`);
      // pg-boss creates and migrates its own schema: it belongs to the runtime role.
      await client.query(`create schema if not exists pgboss authorization ${r}`);
      await client.query(`
        do $$
        declare o record;
        begin
          execute format('alter schema pgboss owner to %I', ${client.escapeLiteral(role)});
          for o in select c.relname, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
                   where n.nspname = 'pgboss' and c.relkind in ('r', 'p', 'v', 'S') loop
            execute format('alter %s pgboss.%I owner to %I', case o.relkind when 'v' then 'view' when 'S' then 'sequence' else 'table' end, o.relname, ${client.escapeLiteral(role)});
          end loop;
          for o in select p.oid::regprocedure as sig, p.prokind from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'pgboss' loop
            execute format('alter %s %s owner to %I', case o.prokind when 'p' then 'procedure' else 'function' end, o.sig, ${client.escapeLiteral(role)});
          end loop;
          for o in select t.typname from pg_type t join pg_namespace n on n.oid = t.typnamespace
                   where n.nspname = 'pgboss' and t.typtype = 'e' loop
            execute format('alter type pgboss.%I owner to %I', o.typname, ${client.escapeLiteral(role)});
          end loop;
        end $$`);
    } finally {
      await client.query('select pg_advisory_unlock(7346522)').catch(() => {});
    }
  } finally {
    client.release();
  }
}
