-- The first-login setup assistant, per person. `onboarded_at` is set when the person finished or
-- put the assistant aside; `onboarding_step` is where to resume (null once finished).
-- People who already use Zettra count as onboarded: the column is added with now() as its default
-- (filled in for existing rows without touching RLS), and the default is dropped for new people.
alter table app_user add column onboarded_at timestamptz default now();
alter table app_user alter column onboarded_at drop default;
alter table app_user add column onboarding_step text check (onboarding_step ~ '^[a-z]{2,20}$');
