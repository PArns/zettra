-- Platform operators ("super admin") sign in like everyone else; this flag lets their session use
-- the admin API (besides the ZETTRA_ADMIN_TOKEN bearer token for scripts).
alter table credential add column is_superadmin boolean not null default false;
-- Existing installations: whoever ran the first-run setup operates the platform.
update credential set is_superadmin = true
where email = (select email from credential order by created_at asc limit 1);
