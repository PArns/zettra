-- One-time links: invitations to a tenant and password resets. Looked up before a session exists,
-- so outside RLS like `credential`; only the sha256 of the token is stored.
create table auth_token (
  token_hash    text primary key,
  purpose       text not null check (purpose in ('invite', 'reset')),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  user_id       uuid references app_user(id) on delete cascade,   -- reset: whose password
  email         text,                                              -- invite: for whom
  role          text,
  display_name  text,
  created_by    uuid references app_user(id) on delete set null,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  used_at       timestamptz
);
create index auth_token_tenant on auth_token (tenant_id, purpose) where used_at is null;
