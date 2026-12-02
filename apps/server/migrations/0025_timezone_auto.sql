-- A person's zone either follows their browser ("Automatisch", the default: the app reports the
-- browser's zone whenever it differs) or is fixed by them in the account dialog.
alter table app_user add column timezone_auto boolean not null default true;
