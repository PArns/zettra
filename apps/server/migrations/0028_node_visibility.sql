-- Node-level privacy (audit M2). What a personal mail/calendar account syncs is personal: only its
-- owner sees it — other members and owners of the tenant neither. Enforced by row-level security
-- with the acting person in `app.user_id` (set by withTenant); background work without a person
-- (pipeline, admin statistics) sees the whole tenant as before.
--
--   node.visibility = 'shared'   everyone in the tenant (default, everything before)
--   node.visibility = 'personal' only node.owner_id
--
-- Derived nodes follow their source: attachments and archive members (attachment_of), events from
-- invitations (derived_from), tasks found in a mail (due_for) and a case started by a personal
-- item. Entity nodes (people, organisations, topics, tags) stay shared; the edges from personal
-- items to them are hidden with the item.

alter table node add column visibility text not null default 'shared' check (visibility in ('shared', 'personal'));
create index node_personal on node (tenant_id, owner_id) where visibility = 'personal';

create or replace function zettra_user() returns uuid
language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;
grant execute on function zettra_user() to zettra_app;

-- Node: shared, or the person's own, or no person in this transaction (system work).
create policy node_visibility on node as restrictive for all
  using (visibility = 'shared' or zettra_user() is null or owner_id = zettra_user())
  with check (visibility = 'shared' or zettra_user() is null or owner_id = zettra_user());

-- Everything hanging off a node (chunks, typed fields, extractions, page versions, ink, …) is
-- visible only with its node. The subquery is itself under the node policy.
do $$
declare t text;
begin
  for t in
    select c.table_name from information_schema.columns c
    join pg_class k on k.relname = c.table_name and k.relnamespace = 'public'::regnamespace and k.relrowsecurity
    where c.table_schema = 'public' and c.column_name = 'node_id'
  loop
    execute format(
      'create policy node_visibility on %I as restrictive for all using (zettra_user() is null or exists (select 1 from node n where n.id = %I.node_id))',
      t, t);
  end loop;
end $$;
create policy node_visibility on note_mark as restrictive for all
  using (zettra_user() is null or exists (select 1 from node n where n.id = note_mark.note_id));
create policy node_visibility on edge as restrictive for all
  using (zettra_user() is null or (exists (select 1 from node n where n.id = edge.src) and exists (select 1 from node n where n.id = edge.dst)));

-- Sources whose nodes are made from another node (and so share its privacy).
create or replace function zettra_derived_source(src text) returns boolean
language sql immutable as $$
  select src in ('email-attachment', 'archive', 'action', 'invite')
$$;

-- A new item from a personal account is personal to the account's owner.
create or replace function zettra_node_from_account() returns trigger
language plpgsql security definer set search_path = public as $$
declare own uuid;
begin
  if new.props ? 'accountId' and (tg_op = 'INSERT' or new.props->>'accountId' is distinct from old.props->>'accountId') then
    select owner_id into own from account where id::text = new.props->>'accountId' and tenant_id = new.tenant_id;
    if own is not null then
      new.visibility := 'personal';
      new.owner_id := own;
    end if;
  end if;
  return new;
end $$;
create trigger node_from_account before insert or update of props on node
  for each row execute function zettra_node_from_account();

-- A node made from or for a personal one in the same transaction is personal too:
--  * machine-made children (an attachment, an invitation's event, a task found in a mail), and
--  * what the item's owner writes about it — a note or meeting notes on their personal event or
--    mail (notes_of), its recording (transcript_of), a to-do in such a note (due_for).
-- Someone else cannot link to a personal node at all (it is invisible to them), and older nodes
-- merely linked later (e.g. the same file uploaded before) keep their visibility.
create or replace function zettra_edge_visibility() returns trigger
language plpgsql security definer set search_path = public as $$
declare d record;
begin
  if new.kind in ('attachment_of', 'derived_from', 'due_for', 'notes_of', 'transcript_of') then
    select visibility, owner_id into d from node where id = new.dst;
    if d.visibility = 'personal' then
      update node set visibility = 'personal', owner_id = d.owner_id
       where id = new.src and visibility = 'shared' and xmin = pg_current_xact_id()::xid
         and (zettra_derived_source(source) or owner_id = d.owner_id);
    end if;
  end if;
  return null;
end $$;
create trigger edge_visibility after insert on edge
  for each row execute function zettra_edge_visibility();

-- A case is personal when every member is a personal item of one person; otherwise it is shared
-- (and described by its shared members only, see services/cases.ts refreshCase). Computed over
-- all members whoever triggers it, so a member someone cannot see still counts.
create or replace function zettra_case_visibility(c uuid) returns text
language plpgsql security definer set search_path = public as $$
declare m record; vis text;
begin
  select count(*) as n, bool_and(n.visibility = 'personal') as all_personal, count(distinct n.owner_id) as owners, min(n.owner_id::text)::uuid as owner
    into m
    from edge e join node n on n.id = e.src and n.deleted_at is null
   where e.dst = c and e.kind = 'in_case' and e.review <> 'rejected'
     and e.tenant_id = coalesce(zettra_tenant(), e.tenant_id);
  vis := case when m.n > 0 and m.all_personal and m.owners = 1 then 'personal' else 'shared' end;
  update node set visibility = vis, owner_id = case when vis = 'personal' then m.owner else owner_id end
   where id = c and type = 'case' and tenant_id = coalesce(zettra_tenant(), tenant_id) and visibility is distinct from vis;
  return vis;
end $$;
grant execute on function zettra_case_visibility(uuid) to zettra_app;

-- Re-applies an account's privacy to everything it synced (and what was made from that): on a
-- switch between personal and shared, and for the backfill below.
create or replace function zettra_apply_account_visibility(acc uuid) returns void
language plpgsql security definer set search_path = public as $$
declare own uuid; ten uuid;
begin
  select owner_id, tenant_id into own, ten from account where id = acc and tenant_id = coalesce(zettra_tenant(), tenant_id);
  if ten is null then return; end if;
  with recursive d(id) as (
    select id from node where tenant_id = ten and props->>'accountId' = acc::text
    union
    select e.src from edge e join d on e.dst = d.id join node s on s.id = e.src
     where e.kind in ('attachment_of', 'derived_from', 'due_for') and zettra_derived_source(s.source)
  )
  update node n set visibility = case when own is null then 'shared' else 'personal' end,
                    owner_id = coalesce(own, n.owner_id)
    from d where n.id = d.id;
  -- Cases follow their members (rare: only on a switch).
  perform zettra_case_visibility(c.id) from node c where c.tenant_id = ten and c.type = 'case' and c.deleted_at is null;
end $$;
grant execute on function zettra_apply_account_visibility(uuid) to zettra_app;

-- Backfill: everything already synced from personal accounts.
select zettra_apply_account_visibility(id) from account where owner_id is not null;
-- Cases whose members are all personal items of one person are that person's.
select zettra_case_visibility(id) from node where type = 'case';
