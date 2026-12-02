-- Kanban board (Aufgaben-Board): a task's column and its place in it. A card IS a task node, so
-- tasks from meetings, notes, Zia and agents appear on their own and board edits show everywhere.
--
-- Done stays where it always was (`node.props.done`): the "Erledigt" column is every done task,
-- whoever marked it. This table holds only the open columns; a task without a row is in "Zu
-- erledigen" at its natural place (by due date). Marking a task done keeps its row, so re-opening
-- returns it to the column it left. `rank` is a fractional key (packages/core rank.ts), so a move
-- is one row update. A row the person made (origin 'user') is a correction: an agent never
-- overwrites it and the pipeline never deletes a task that has one (invariant 5). 'system' rows
-- only come from renumbering a column whose keys grew long; they decide nothing.

create table task_board (
  node_id     uuid primary key references node(id) on delete cascade,
  tenant_id   uuid not null references tenant(id) on delete cascade,
  status      text not null check (status in ('backlog', 'todo', 'doing')),
  rank        text collate "C" not null check (rank ~ '^[0-9a-z]{0,199}[1-9a-z]$'),
  origin      text not null default 'user' check (origin in ('user', 'agent', 'system')),
  updated_at  timestamptz not null default now()
);
create index task_board_column on task_board (tenant_id, status, rank);

alter table task_board enable row level security;
alter table task_board force row level security;
create policy tenant_isolation on task_board using (tenant_id = zettra_tenant()) with check (tenant_id = zettra_tenant());
-- Visible only with its task (personal tasks stay their owner's, see 0028).
create policy node_visibility on task_board as restrictive for all
  using (zettra_user() is null or exists (select 1 from node n where n.id = task_board.node_id));
grant select, insert, update, delete on task_board to zettra_app;
