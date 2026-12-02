-- A personal memory is one user's: the same words from another user (or shared) are a separate row.
-- Before, one key per tenant made a second user's statement confirm — and return — the first user's
-- private memory. Table keeps tenant_id + RLS (0009); only the dedup scope changes.
alter table zia_memory drop constraint zia_memory_tenant_id_key_key;
create unique index zia_memory_scope_key on zia_memory (tenant_id, coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid), key);
