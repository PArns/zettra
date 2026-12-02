-- Mail and calendar accounts belong to a person (typed, filtered on every list and sync).
--
-- owner_id set:  a personal account. Only its owner sees and manages it; what it syncs is stored
--                as the owner's (their quota counts it, their group's features apply).
-- owner_id null: a tenant-shared account (how every account worked before). Everyone in the tenant
--                sees it; its sync runs as the tenant's first person, exactly as before.
-- A person's accounts go with the person (cascade), never silently becoming shared.
alter table account add column owner_id uuid references app_user(id) on delete cascade;
create index account_owner on account (tenant_id, owner_id);

-- Existing accounts were connected by the operator: they become the tenant's first super admin's,
-- else the tenant's first person's (the creating owner). Shared again is one click for them.
update account a set owner_id = coalesce(
  (select c.user_id from credential c where c.tenant_id = a.tenant_id and c.is_superadmin order by c.created_at limit 1),
  (select u.id from app_user u where u.tenant_id = a.tenant_id order by u.created_at limit 1)
);
