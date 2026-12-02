-- The person's look (dark is the app's default): saved with the account so it follows them across
-- devices. Null = never chosen; the browser's own choice (localStorage) then stays.
alter table app_user add column theme text check (theme in ('dark', 'light', 'system'));
