-- 1. The account's own person node ("Das bin ich"). Set only by the person themselves (invariant
--    14: a machine guess — e.g. a person whose e-mail matches — is offered, never applied). The
--    board's "Nur meine" filter reads it.
alter table app_user add column person_id uuid references node(id) on delete set null;

-- 2. Live channel (design §10.1): a statement that changes nodes, edges or board places sends
--    NOTIFYs on `zettra_change` that the API fans out to the tenant's open /api/events streams.
--    Statement-level triggers with transition tables: a bulk statement makes one NOTIFY per
--    (tenant, kind, type, owner) group, not one per row. The payload is ids and kinds only — never
--    content — plus the owner when the change is personal (node.visibility, 0028), so the hub sends
--    it to that person alone. Too many ids for one payload (8000-byte limit) become `"r": true`:
--    "something changed, refetch". Security definer: the owner lookup must see every node even when
--    the writing transaction's RLS hides some.

-- One group of changed ids. More than 150 (about 6 KB of uuids) → a resync marker instead.
create or replace function zettra_live_send(t uuid, k text, ty text, o uuid, ids uuid[]) returns void
language plpgsql as $$
begin
  if t is null or coalesce(cardinality(ids), 0) = 0 then return; end if;
  if cardinality(ids) > 150 then
    perform pg_notify('zettra_change', json_build_object('t', t, 'k', k, 'ty', ty, 'o', o, 'r', true)::text);
  else
    perform pg_notify('zettra_change', json_build_object('t', t, 'k', k, 'ty', ty, 'o', o, 'ids', ids)::text);
  end if;
end $$;

-- A personal node without an owner is nobody's to see: owner = the nil uuid.
create or replace function zettra_live_node() returns trigger
language plpgsql security definer set search_path = public as $$
declare g record;
begin
  if tg_op = 'INSERT' then
    for g in select n.tenant_id t, n.type ty, case when n.visibility = 'personal' then coalesce(n.owner_id, '00000000-0000-0000-0000-000000000000') end o, array_agg(n.id) ids
             from new_rows n group by 1, 2, 3 loop
      perform zettra_live_send(g.t, 'node', g.ty, g.o, g.ids);
    end loop;
  elsif tg_op = 'DELETE' then
    for g in select n.tenant_id t, n.type ty, case when n.visibility = 'personal' then coalesce(n.owner_id, '00000000-0000-0000-0000-000000000000') end o, array_agg(n.id) ids
             from old_rows n group by 1, 2, 3 loop
      perform zettra_live_send(g.t, 'node', g.ty, g.o, g.ids);
    end loop;
  else
    -- Only changes a view shows. A node that was shared (or changed owner) tells everyone it was
    -- the owner's before, so other members drop it — ids only.
    for g in select n.tenant_id t, n.type ty,
                    case when n.visibility = 'personal' and o.visibility = 'personal' and n.owner_id is not distinct from o.owner_id
                         then coalesce(n.owner_id, '00000000-0000-0000-0000-000000000000') end o,
                    array_agg(n.id) ids
             from new_rows n join old_rows o on o.id = n.id
             where (n.title, n.props, n.deleted_at, n.occurred_at, n.visibility, n.owner_id)
                   is distinct from (o.title, o.props, o.deleted_at, o.occurred_at, o.visibility, o.owner_id)
             group by 1, 2, 3 loop
      perform zettra_live_send(g.t, 'node', g.ty, g.o, g.ids);
    end loop;
  end if;
  return null;
end $$;

-- An edge is visible with both its nodes: one with a personal endpoint goes to that owner only;
-- endpoints of two different people, or a node already gone (cascade — its own event covers it),
-- send nothing.
create or replace function zettra_live_edge() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  g record;
  ts uuid[]; ks text[]; ss uuid[]; ds uuid[];
begin
  -- A transition table exists only for its event, so each branch names only its own.
  if tg_op = 'INSERT' then
    select array_agg(tenant_id), array_agg(kind), array_agg(src), array_agg(dst) into ts, ks, ss, ds from new_rows;
  elsif tg_op = 'DELETE' then
    select array_agg(tenant_id), array_agg(kind), array_agg(src), array_agg(dst) into ts, ks, ss, ds from old_rows;
  else
    select array_agg(tenant_id), array_agg(kind), array_agg(src), array_agg(dst) into ts, ks, ss, ds
    from (select tenant_id, kind, src, dst from new_rows union select tenant_id, kind, src, dst from old_rows) u;
  end if;
  for g in
    with ch as (select * from unnest(ts, ks, ss, ds) as c(t, ty, src, dst)),
    seen as (
      select ch.t, ch.ty, ch.src, ch.dst,
             (select count(*) from node n where n.id in (ch.src, ch.dst)) = case when ch.src = ch.dst then 1 else 2 end as whole,
             (select array_agg(distinct coalesce(n.owner_id, '00000000-0000-0000-0000-000000000000')) from node n
               where n.id in (ch.src, ch.dst) and n.visibility = 'personal') owners
      from ch
    )
    select t, ty, owners[1] o, array_agg(distinct x) ids
    from seen, unnest(array[src, dst]) x
    where whole and coalesce(cardinality(owners), 0) <= 1
    group by 1, 2, 3
  loop
    perform zettra_live_send(g.t, 'edge', g.ty, g.o, g.ids);
  end loop;
  return null;
end $$;

create or replace function zettra_live_board() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  g record;
  ids uuid[];
begin
  if tg_op = 'INSERT' then select array_agg(node_id) into ids from new_rows;
  elsif tg_op = 'DELETE' then select array_agg(node_id) into ids from old_rows;
  else select array_agg(node_id) into ids from (select node_id from new_rows union select node_id from old_rows) u;
  end if;
  -- The board row's tenant is its node's; a node already gone sends nothing (its own event does).
  for g in
    select n.tenant_id t, case when n.visibility = 'personal' then coalesce(n.owner_id, '00000000-0000-0000-0000-000000000000') end o,
           array_agg(distinct n.id) ids
    from node n where n.id = any(ids)
    group by 1, 2
  loop
    perform zettra_live_send(g.t, 'board', null, g.o, g.ids);
  end loop;
  return null;
end $$;

-- Transition tables allow one event per trigger.
create trigger node_live_ins after insert on node referencing new table as new_rows for each statement execute function zettra_live_node();
create trigger node_live_upd after update on node referencing old table as old_rows new table as new_rows for each statement execute function zettra_live_node();
create trigger node_live_del after delete on node referencing old table as old_rows for each statement execute function zettra_live_node();
create trigger edge_live_ins after insert on edge referencing new table as new_rows for each statement execute function zettra_live_edge();
create trigger edge_live_upd after update on edge referencing old table as old_rows new table as new_rows for each statement execute function zettra_live_edge();
create trigger edge_live_del after delete on edge referencing old table as old_rows for each statement execute function zettra_live_edge();
create trigger task_board_live_ins after insert on task_board referencing new table as new_rows for each statement execute function zettra_live_board();
create trigger task_board_live_upd after update on task_board referencing old table as old_rows new table as new_rows for each statement execute function zettra_live_board();
create trigger task_board_live_del after delete on task_board referencing old table as old_rows for each statement execute function zettra_live_board();
