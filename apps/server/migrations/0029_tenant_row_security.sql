-- The application role reads only its own tenant row (audit INFO). The connecting owner
-- connection (migrations, admin API, background jobs outside tenant transactions) is a superuser
-- or a BYPASSRLS role and keeps seeing all tenants.
alter table tenant enable row level security;
alter table tenant force row level security;
create policy own_tenant on tenant for all to zettra_app using (id = zettra_tenant()) with check (id = zettra_tenant());
