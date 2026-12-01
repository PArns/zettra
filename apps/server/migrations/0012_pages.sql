-- User-authored pages (design doc §16j): a ProseMirror/TipTap JSON block document per node,
-- append-only. Every save is a new version; the current page is the highest version. A note's
-- page is its content; a document's page is the user's layer on top of the immutable original
-- (annotations or a working copy of its text) — the original blob and extractions stay untouched.
create table page_version (
  id            uuid primary key,
  tenant_id     uuid not null references tenant(id) on delete cascade,
  node_id       uuid not null references node(id) on delete cascade,
  version       int not null check (version >= 1),
  doc           jsonb not null,                       -- rendered only by the client
  author_id     uuid references app_user(id) on delete set null,
  -- user = an edit, restore = copy of an older version, working_copy = seeded from an extraction
  origin        text not null default 'user' check (origin in ('user', 'restore', 'working_copy')),
  restored_from int,
  based_on      uuid references extraction(id) on delete set null,
  chars         int not null default 0,
  created_at    timestamptz not null default now(),
  -- optimistic concurrency: two saves on the same base version cannot both succeed
  unique (node_id, version)
);

alter table page_version enable row level security;
alter table page_version force row level security;
create policy tenant_isolation on page_version using (tenant_id = zettra_tenant()) with check (tenant_id = zettra_tenant());
-- append-only: no update/delete grant (history is part of invariant 1)
grant select, insert on page_version to zettra_app;
