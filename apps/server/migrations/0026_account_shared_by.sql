-- Who shared a tenant-shared account. Making it personal again is theirs to decide (or an admin's);
-- before this, anyone who could see a shared account could take it over.
-- null on a shared account = shared before this column existed (or the sharer left): admins only.
alter table account add column shared_by uuid references app_user(id) on delete set null;
