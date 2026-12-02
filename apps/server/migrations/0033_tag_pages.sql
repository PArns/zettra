-- Tag pages and virtual folders (design §16k).
--
-- 1. A tag (node type 'tag' or 'topic') may have a parent tag: Gesundheit › Arzt › Zahnarzt. A typed
--    column, set only by an explicit user action (invariant 14; the seeded topic tree counts as
--    the user's starting point). Filtering by a parent includes its descendants (recursive CTE).
alter table node add column parent_id uuid references node(id) on delete set null;
create index node_parent on node (parent_id) where parent_id is not null;

-- The seeded topic hierarchy lived in `child_of` edges; it moves into the column.
update node t set parent_id = e.dst
from edge e
where e.src = t.id and e.kind = 'child_of' and e.review <> 'rejected' and t.type = 'topic';

-- No cycles: the new parent must not be the node itself or one of its descendants.
-- Security definer: the walk must see personal tags the acting person cannot.
create or replace function zettra_parent_acyclic() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.parent_id is null or new.parent_id is not distinct from old.parent_id then return new; end if;
  -- Two concurrent re-parents (A under B, B under A) would each pass the check alone: serialise
  -- re-parenting per tenant for the rest of the transaction.
  perform pg_advisory_xact_lock(hashtext('zettra-tag-parent:' || new.tenant_id::text));
  if new.parent_id = new.id or exists (
    with recursive up(id) as (
      select parent_id from node where id = new.parent_id
      union
      select n.parent_id from node n join up on n.id = up.id where n.parent_id is not null
    )
    select 1 from up where id = new.id
  ) then
    raise exception 'parent cycle' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger node_parent_acyclic before insert or update of parent_id on node
  for each row execute function zettra_parent_acyclic();

-- 2. The tag filter joins edges by target and kind; folder facets group members by year.
create index if not exists edge_dst_member on edge (dst, src) where kind in ('tagged_with', 'about_topic') and review <> 'rejected';
