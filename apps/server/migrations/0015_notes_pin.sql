-- Notes get a home: pinned notes stay on top of the notes list, per person. A typed column on the
-- existing per-user state row (RLS already applies), because the list sorts on it (invariant 6).
alter table node_user_state add column pinned_at timestamptz;
