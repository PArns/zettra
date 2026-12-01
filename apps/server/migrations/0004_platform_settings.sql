-- Platform-wide settings managed by the super admin (not tenant data, hence no tenant_id / RLS).
-- The application role `zettra_app` gets no access: only the owner connection (admin API) reads it.
create table if not exists platform_setting (
  key         text primary key,
  value       jsonb not null default '{}',
  updated_at  timestamptz not null default now()
);

-- Cost of every model call in USD (0 for local models), for budgets and the admin overview.
alter table model_run add column if not exists cost_usd numeric(14, 6) not null default 0;
create index if not exists model_run_month on model_run (tenant_id, created_at) where cost_usd > 0;
