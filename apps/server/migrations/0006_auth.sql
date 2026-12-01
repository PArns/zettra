-- Login credentials and sessions. Both are looked up before the tenant is known (by e-mail or
-- cookie), so they live outside RLS; they hold no document data, only who may act for which tenant.
create table credential (
  email          text primary key,                 -- lower-cased
  user_id        uuid not null unique references app_user(id) on delete cascade,
  tenant_id      uuid not null references tenant(id) on delete cascade,
  password_hash  text not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table session (
  token_hash     text primary key,                 -- sha256 of the cookie value
  user_id        uuid not null references app_user(id) on delete cascade,
  tenant_id      uuid not null references tenant(id) on delete cascade,
  created_at     timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  expires_at     timestamptz not null,
  user_agent     text
);
create index session_by_user on session (user_id);
create index session_by_expiry on session (expires_at);

alter table app_user add column last_login_at timestamptz;
