-- Zia's memory: short statements about the user's life that matter later (preferences, facts,
-- routines, people). Written by the user ("merk dir …"), by Zia herself (unreviewed, proposed in
-- an answer) or by agents over MCP (unreviewed). Indexed for recall: full text (German + simple),
-- trigram and an optional embedding.
create table zia_memory (
  id            uuid primary key,
  tenant_id     uuid not null references tenant(id) on delete cascade,
  -- null = shared in the tenant; a user id = only for that user
  user_id       uuid references app_user(id) on delete cascade,
  kind          text not null check (kind in ('preference', 'fact', 'routine', 'person', 'note')),
  text          text not null check (char_length(text) between 3 and 500),
  key           text not null,                      -- normalised words, for dedup
  subject_id    uuid references node(id) on delete set null,  -- the person / org / case it is about
  origin        text not null check (origin in ('user', 'zia', 'agent')),
  review        text not null default 'unreviewed' check (review in ('unreviewed', 'confirmed', 'rejected')),
  pinned        boolean not null default false,     -- always in Zia's context
  confidence    real not null default 0.6,
  evidence      jsonb not null default '[]',        -- question / answer it came from
  use_count     int not null default 0,
  last_used_at  timestamptz,
  embedding     halfvec(1024),
  tsv           tsvector generated always as (to_tsvector('german', text) || to_tsvector('simple', text)) stored,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (tenant_id, key)
);
create index zia_memory_tsv on zia_memory using gin (tsv);
create index zia_memory_trgm on zia_memory using gin (text gin_trgm_ops);
create index zia_memory_embedding on zia_memory using hnsw (embedding halfvec_cosine_ops);
create index zia_memory_subject on zia_memory (subject_id) where subject_id is not null;

alter table zia_memory enable row level security;
alter table zia_memory force row level security;
create policy tenant_isolation on zia_memory using (tenant_id = zettra_tenant()) with check (tenant_id = zettra_tenant());
grant select, insert, update, delete on zia_memory to zettra_app;
