-- 0016 marked everybody who existed then as onboarded (so people already using Zettra were not
-- interrupted). That also caught instances that were installed but never set up. Their first
-- person gets the setup assistant after all, by this rule (all must hold):
--   * onboarded_at is exactly the 0016 backfill value (the migration's transaction time, which is
--     also its schema_migration.applied_at) and no assistant step was ever saved — so the person
--     never finished or put aside the assistant themselves;
--   * they are the tenant's first person (its owner; invited people are left alone);
--   * they own no content (no document, mail, note or transcript, also none in the trash);
--   * the tenant never chose its life domains (the pre-0016 first-run step).
-- Anyone who used Zettra fails at least one of these and keeps their state.
update app_user u set onboarded_at = null
where u.onboarded_at = (select m.applied_at from schema_migration m where m.name = '0016_onboarding.sql')
  and u.onboarding_step is null
  and u.id = (select f.id from app_user f where f.tenant_id = u.tenant_id order by f.created_at, f.id limit 1)
  and not exists (select 1 from node n where n.owner_id = u.id and n.type in ('document', 'email', 'note', 'transcript'))
  and coalesce((select (t.settings -> 'onboarding' ->> 'domainsDone')::boolean from tenant t where t.id = u.tenant_id), false) = false;
