-- User groups: per-user storage and document limits and feature access.
--
-- Every person belongs to exactly one group (`app_user.group_id`); the tenant names the group new
-- people join (`tenant.default_group_id`, filled in by a trigger for every new `app_user`). A group
-- carries the limits (null = unlimited) and the features its members may use (`group_feature`,
-- one row per enabled feature). Super admins are never limited (they operate the platform).
--
-- Usage is a counter row per person (`user_usage`), kept exact by a trigger on `node`, so every
-- write path (upload, notes, connectors, archives, restore, owner change, delete) is accounted for
-- without per-path code and without aggregating over the person's nodes on every upload. The same
-- trigger enforces the limit: the counter update takes the row lock, so concurrent uploads of one
-- person are serialised and the check sees the committed total (no check-then-write race).
--
-- What counts, for the node's owner, while the node is not in the trash:
--   * bytes: the size of the node's original (`blob_sha256`). Derivations (text, thumbnails,
--     chunks, page versions) do not count. Ingest never creates a second live node for bytes that
--     already exist in the tenant, so a blob is counted once, for whoever stored it first.
--   * documents: nodes of type document, email and note. Entities (person, org, topic, tag,
--     domain, case), tasks and calendar events do not count.

create table user_group (
  id          uuid primary key,
  tenant_id   uuid not null references tenant(id) on delete cascade,
  name        text not null check (length(name) between 1 and 60),
  max_bytes   bigint check (max_bytes >= 0),
  max_docs    integer check (max_docs >= 0),
  created_at  timestamptz not null default now(),
  unique (tenant_id, name)
);

-- Enabled features per group (typed rows, queried on every gated request).
create table group_feature (
  tenant_id   uuid not null references tenant(id) on delete cascade,
  group_id    uuid not null references user_group(id) on delete cascade,
  feature     text not null check (feature ~ '^[a-z_]{2,30}$'),
  primary key (group_id, feature)
);

create table user_usage (
  user_id     uuid primary key references app_user(id) on delete cascade,
  tenant_id   uuid not null references tenant(id) on delete cascade,
  used_bytes  bigint not null default 0,
  used_docs   integer not null default 0,
  updated_at  timestamptz not null default now()
);
create index user_usage_tenant on user_usage (tenant_id);

do $$
declare t text;
begin
  foreach t in array array['user_group','group_feature','user_usage']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = zettra_tenant()) with check (tenant_id = zettra_tenant())', t);
    execute format('grant select, insert, update, delete on %I to zettra_app', t);
  end loop;
end $$;

alter table tenant add column default_group_id uuid references user_group(id) on delete set null;
alter table app_user add column group_id uuid references user_group(id);
-- Invitations remember the group the new person joins.
alter table auth_token add column group_id uuid references user_group(id) on delete set null;

-- Seed for existing tenants: "Standard" (default, no limits until the admin sets some, every
-- feature, so nothing changes on upgrade) and "Unbegrenzt"; super admins go to "Unbegrenzt".
do $$
declare
  t record;
  std uuid;
  unl uuid;
  f text;
begin
  for t in select id from tenant loop
    std := gen_random_uuid();
    unl := gen_random_uuid();
    insert into user_group (id, tenant_id, name) values (std, t.id, 'Standard'), (unl, t.id, 'Unbegrenzt');
    foreach f in array array['ask','cloud_ai','meetings','connectors','mcp','cases','memory','map','demo'] loop
      insert into group_feature (tenant_id, group_id, feature) values (t.id, std, f), (t.id, unl, f);
    end loop;
    update tenant set default_group_id = std where id = t.id;
    update app_user u set group_id = case when exists (select 1 from credential c where c.user_id = u.id and c.is_superadmin) then unl else std end
    where u.tenant_id = t.id;
  end loop;
end $$;

-- New people join the tenant's default group unless a group is given.
create or replace function zettra_user_default_group() returns trigger
language plpgsql as $$
begin
  if new.group_id is null then
    select default_group_id into new.group_id from tenant where id = new.tenant_id;
  end if;
  if new.group_id is null then
    raise exception 'tenant % has no default group', new.tenant_id;
  end if;
  return new;
end $$;
create trigger app_user_default_group before insert on app_user
  for each row execute function zettra_user_default_group();
alter table app_user alter column group_id set not null;
create index app_user_group on app_user (group_id);

-- Whether a person of the current tenant is a super admin. `credential` is outside RLS and not
-- readable by zettra_app; this answers only for the tenant of the running transaction.
create or replace function zettra_is_superadmin(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_superadmin from credential where user_id = uid and tenant_id = zettra_tenant()), false)
$$;
revoke all on function zettra_is_superadmin(uuid) from public;
grant execute on function zettra_is_superadmin(uuid) to zettra_app;

-- Effective limits of a person: their group's, none for super admins.
create or replace function zettra_quota_limits(uid uuid, out max_bytes bigint, out max_docs integer)
language sql stable as $$
  select case when zettra_is_superadmin(u.id) then null else g.max_bytes end,
         case when zettra_is_superadmin(u.id) then null else g.max_docs end
  from app_user u join user_group g on g.id = u.group_id
  where u.id = uid
$$;
grant execute on function zettra_quota_limits(uuid) to zettra_app;

create or replace function zettra_node_counts(n node, out bytes bigint, out docs integer)
language sql stable as $$
  select case when n.owner_id is null or n.deleted_at is not null or n.blob_sha256 is null then 0
              else coalesce((select b.size_bytes from blob b where b.tenant_id = n.tenant_id and b.sha256 = n.blob_sha256), 0) end,
         case when n.owner_id is not null and n.deleted_at is null and n.type in ('document', 'email', 'note') then 1 else 0 end
$$;

create or replace function zettra_node_usage() returns trigger
language plpgsql as $$
declare
  o record;
  n record;
  q record;
  lim record;
begin
  if tg_op <> 'INSERT' then
    select * into o from zettra_node_counts(old);
    if o.bytes <> 0 or o.docs <> 0 then
      -- Plain update: on a tenant cascade delete the row is gone already, and that is fine.
      update user_usage set used_bytes = greatest(0, used_bytes - o.bytes), used_docs = greatest(0, used_docs - o.docs), updated_at = now()
      where user_id = old.owner_id;
    end if;
  end if;
  if tg_op <> 'DELETE' then
    select * into n from zettra_node_counts(new);
    if n.bytes <> 0 or n.docs <> 0 then
      insert into user_usage (user_id, tenant_id, used_bytes, used_docs) values (new.owner_id, new.tenant_id, n.bytes, n.docs)
      on conflict (user_id) do update
        set used_bytes = user_usage.used_bytes + excluded.used_bytes, used_docs = user_usage.used_docs + excluded.used_docs, updated_at = now()
      returning used_bytes, used_docs into q;
      select * into lim from zettra_quota_limits(new.owner_id);
      if n.bytes > 0 and lim.max_bytes is not null and q.used_bytes > lim.max_bytes then
        raise exception 'quota_exceeded: storage' using errcode = 'ZQ001',
          detail = json_build_object('limit', 'bytes', 'used', q.used_bytes - n.bytes, 'adding', n.bytes, 'max', lim.max_bytes)::text;
      end if;
      if n.docs > 0 and lim.max_docs is not null and q.used_docs > lim.max_docs then
        raise exception 'quota_exceeded: documents' using errcode = 'ZQ002',
          detail = json_build_object('limit', 'docs', 'used', q.used_docs - n.docs, 'adding', n.docs, 'max', lim.max_docs)::text;
      end if;
    end if;
  end if;
  return null;
end $$;

create trigger node_usage_ins_del after insert or delete on node
  for each row execute function zettra_node_usage();
create trigger node_usage_upd after update of owner_id, type, blob_sha256, deleted_at on node
  for each row
  when (old.owner_id is distinct from new.owner_id or old.type is distinct from new.type
        or old.blob_sha256 is distinct from new.blob_sha256 or (old.deleted_at is null) <> (new.deleted_at is null))
  execute function zettra_node_usage();

-- Existing data.
insert into user_usage (user_id, tenant_id, used_bytes, used_docs)
select n.owner_id, n.tenant_id, sum(c.bytes), sum(c.docs)
from node n cross join lateral zettra_node_counts(n) c
where n.owner_id is not null and n.deleted_at is null
group by n.owner_id, n.tenant_id
having sum(c.bytes) > 0 or sum(c.docs) > 0;

-- Personal MCP tokens: an agent acts as exactly this person (their group, limits and personal
-- data). Looked up before the tenant is known, so outside RLS like `session`; only the hash is kept.
create table mcp_token (
  token_hash    text primary key,
  user_id       uuid not null references app_user(id) on delete cascade,
  tenant_id     uuid not null references tenant(id) on delete cascade,
  name          text not null default '',
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz
);
create index mcp_token_user on mcp_token (user_id);
