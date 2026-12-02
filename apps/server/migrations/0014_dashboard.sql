-- The interactive dashboard: per-user read/done state for nodes (so "important mails" empties as
-- you work through it) and the person's card layout.

-- One row per (user, node) once the user has seen or finished it. Typed columns, because the
-- dashboard filters on them; another user's state is never visible or affected.
create table node_user_state (
  tenant_id   uuid not null references tenant(id) on delete cascade,
  user_id     uuid not null references app_user(id) on delete cascade,
  node_id     uuid not null references node(id) on delete cascade,
  seen_at     timestamptz,
  done_at     timestamptz,
  updated_at  timestamptz not null default now(),
  primary key (user_id, node_id)
);
create index node_user_state_node on node_user_state (node_id);

alter table node_user_state enable row level security;
alter table node_user_state force row level security;
create policy tenant_isolation on node_user_state using (tenant_id = zettra_tenant()) with check (tenant_id = zettra_tenant());
grant select, insert, update, delete on node_user_state to zettra_app;

-- Card order, hidden and collapsed cards. Never queried, so JSONB (invariant 6).
alter table app_user add column dashboard jsonb;
