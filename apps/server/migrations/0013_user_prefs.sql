-- Per-user preferences: the UI and generated-text language follows the person, on every device.
alter table app_user add column locale text check (locale in ('de', 'en'));
