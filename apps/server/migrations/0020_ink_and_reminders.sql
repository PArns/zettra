-- Handwriting blocks on a page (design doc §16j): the strokes of one "Handschrift" block of a node,
-- independent of meeting marks (no recording time). `block_id` is the block's id in the page JSON.
create table ink_stroke (
  id          uuid primary key,
  tenant_id   uuid not null references tenant(id) on delete cascade,
  node_id     uuid not null references node(id) on delete cascade,
  block_id    uuid not null,
  payload     jsonb not null,              -- points [x, y, pressure, ms], colour, width (1000-wide sheet units)
  created_at  timestamptz not null default now()
);
create index ink_stroke_block on ink_stroke (node_id, block_id, created_at);
alter table ink_stroke enable row level security;
alter table ink_stroke force row level security;
create policy tenant_isolation on ink_stroke using (tenant_id = zettra_tenant()) with check (tenant_id = zettra_tenant());
grant select, insert, update, delete on ink_stroke to zettra_app;

-- Reminder preferences per person: how many days ahead payments, deadlines and appointments count
-- as "soon", and whether Zia prepares the daily summary.
alter table app_user add column remind_days int not null default 7 check (remind_days between 1 and 60);
alter table app_user add column daily_brief boolean not null default true;
