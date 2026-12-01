-- Supertags (design doc §16i): definitions are node(type='supertag') rows (title = name,
-- props = key, icon, colour, parent, fields, builtin/hidden), applied via `has_supertag` edges,
-- values in node_field. Only the per-tenant key needs a guarantee of its own.
create unique index node_supertag_key on node (tenant_id, (props->>'key')) where type = 'supertag' and deleted_at is null;
-- Ref fields (person / org / node) store the linked node in value_node; find "where is X used".
create index node_field_value_node on node_field (value_node) where value_node is not null;
