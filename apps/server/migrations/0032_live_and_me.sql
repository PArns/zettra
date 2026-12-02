-- 1. The account's own person node ("Das bin ich"). Set only by the person themselves (invariant
--    14: a machine guess — e.g. a person whose e-mail matches — is offered, never applied). The
--    board's "Nur meine" filter reads it.
alter table app_user add column person_id uuid references node(id) on delete set null;

-- 2. Live channel: a change to a node, an edge or a board place sends a small NOTIFY on
--    `zettra_change` that the API fans out to the open /api/events streams of the tenant. The
--    payload is ids and kinds only — never content — plus the owner when the change is personal
--    (node.visibility, migration 0028), so the hub sends it to that person alone. Security definer:
--    the owner lookup must see the node even when the writing transaction's RLS hides it.
create or replace function zettra_notify_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  k text := tg_argv[0];
  r record;
  ids uuid[];
  owners uuid[];
  found int;
  ty text;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  if k = 'node' then
    ids := array[r.id];
    ty := r.type;
    -- A personal node without an owner is nobody's to see.
    if r.visibility = 'personal' then owners := array[coalesce(r.owner_id, nobody)]; end if;
    found := 1;
  else
    if k = 'edge' then ids := array[r.src, r.dst]; ty := r.kind; else ids := array[r.node_id]; end if;
    select count(*)::int, array_agg(distinct coalesce(n.owner_id, nobody)) filter (where n.visibility = 'personal')
      into found, owners from node n where n.id = any(ids);
  end if;
  -- A node already gone (cascade) leaves its privacy unknown: its own delete event covers it.
  -- Personal endpoints of two different people: visible to nobody.
  if found < cardinality(array(select distinct unnest(ids))) or cardinality(owners) > 1 then return null; end if;
  perform pg_notify('zettra_change', json_build_object('t', r.tenant_id, 'k', k, 'ids', ids, 'ty', ty, 'o', owners[1])::text);
  return null;
end $$;

create trigger node_live_write after insert or delete on node for each row execute function zettra_notify_change('node');
create trigger node_live_update after update on node for each row
  when (old.title is distinct from new.title or old.props is distinct from new.props or old.deleted_at is distinct from new.deleted_at
        or old.occurred_at is distinct from new.occurred_at or old.visibility is distinct from new.visibility or old.owner_id is distinct from new.owner_id)
  execute function zettra_notify_change('node');
create trigger edge_live after insert or update or delete on edge for each row execute function zettra_notify_change('edge');
create trigger task_board_live after insert or update or delete on task_board for each row execute function zettra_notify_change('board');
