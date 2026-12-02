-- Action items a meeting's recording suggests (machine output, invariant 2). Accepting one creates a
-- real task (a `task` node linked `due_for` → the meeting); a rejected one stays rejected and
-- suppresses the same item on every later run (invariant 4). Typed columns for what the meeting
-- page and the review filter on (state, assignee, due date — invariant 6).
create table action_item (
  id             uuid primary key,
  tenant_id      uuid not null references tenant(id) on delete cascade,
  meeting_id     uuid not null references node(id) on delete cascade,   -- the meeting note
  recording_id   uuid not null references node(id) on delete cascade,
  utterance_id   uuid references utterance(id) on delete set null,      -- evidence: where it was said
  at             real not null,                                         -- seconds into the recording (kept if the utterance is re-transcribed)
  speaker        text,                                                  -- who said it, at extraction time
  quote          text not null,
  key            text not null,                                         -- normalised wording (actionKey)
  title          text not null,
  assignee_id    uuid references node(id) on delete set null,
  assignee_name  text,
  assignee_self  boolean not null default false,                       -- the speaker committed themself
  due            date,
  due_phrase     text,
  origin         text not null check (origin in ('model', 'heuristic')),
  review         text not null default 'unreviewed' check (review in ('unreviewed', 'confirmed', 'rejected')),
  confidence     real not null default 0,
  extraction_id  uuid references extraction(id) on delete set null,
  model_run_id   uuid,                                                  -- the model_run that produced it (null for heuristics)
  task_id        uuid references node(id) on delete set null,          -- the task an accepted item became
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (meeting_id, key)
);
create index action_item_meeting on action_item (meeting_id, review, at);
create index action_item_open on action_item (tenant_id, review, created_at desc) where review = 'unreviewed';
create index action_item_assignee on action_item (assignee_id, due) where assignee_id is not null;

alter table action_item enable row level security;
alter table action_item force row level security;
create policy tenant_isolation on action_item using (tenant_id = zettra_tenant()) with check (tenant_id = zettra_tenant());
grant select, insert, update, delete on action_item to zettra_app;
