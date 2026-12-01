-- Attachment security (typed for filtering, invariant 6). null = node has no file.
--   unscanned | clean | suspicious | quarantined | released
alter table node add column security text;
update node set security = 'unscanned' where blob_sha256 is not null;
create index node_security_attention on node (tenant_id, security) where security in ('suspicious', 'quarantined');

-- E-mail classification (typed mirror of the `mail_class` field, which carries provenance + review).
--   spam | bulk | normal   (null for non-mail)
alter table node add column mail_class text;
update node set mail_class = case when (props->>'bulk')::boolean then 'bulk' else 'normal' end where type = 'email';
create index node_mail_class on node (tenant_id, mail_class) where mail_class in ('spam', 'bulk');
