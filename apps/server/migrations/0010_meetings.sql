-- Meetings (design doc §16h): who said what in a recording, the ink and typed marks written
-- alongside it, and the questions Zettra asks about unknown voices.
-- Speaker embeddings are biometric data: they never leave the host (invariant 8) and a person's
-- voiceprint is trained only from answers the user confirmed (invariant 14).

-- One transcript segment of a meeting recording, attributed to a diarization label and, once
-- known, to a person. Machine attributions are unreviewed; user decisions are never overwritten.
create table utterance (
  id             uuid primary key,
  tenant_id      uuid not null references tenant(id) on delete cascade,
  recording_id   uuid not null references node(id) on delete cascade,
  ord            int not null,
  start_s        real not null,
  end_s          real not null,
  text           text not null,
  speaker_label  text,
  person_id      uuid references node(id) on delete set null,
  origin         text not null default 'model' check (origin in ('model', 'user')),
  review         text not null default 'unreviewed' check (review in ('unreviewed', 'confirmed', 'rejected')),
  confidence     real not null default 0,
  extraction_id  uuid references extraction(id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (recording_id, ord)
);
create index utterance_recording on utterance (recording_id, start_s);
create index utterance_person on utterance (person_id, created_at desc) where person_id is not null;

-- The running mean of a person's speaker embedding; one per person, from confirmed answers only.
create table voiceprint (
  person_id   uuid primary key references node(id) on delete cascade,
  tenant_id   uuid not null references tenant(id) on delete cascade,
  embedding   real[] not null,
  samples     int not null default 0,
  seconds     real not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Ink strokes and typed paragraphs on a meeting note, timed against the recording start.
create table note_mark (
  id          uuid primary key,
  tenant_id   uuid not null references tenant(id) on delete cascade,
  note_id     uuid not null references node(id) on delete cascade,
  kind        text not null check (kind in ('stroke', 'text')),
  t           real not null,               -- seconds since the recording started
  page        int not null default 1,
  payload     jsonb not null,              -- stroke: points/pressure/colour/width; text: { text }
  created_at  timestamptz not null default now()
);
create index note_mark_note on note_mark (note_id, t);

-- "Who is this?" — one per diarization label of a recording that could not be matched confidently.
create table speaker_question (
  id                uuid primary key,
  tenant_id         uuid not null references tenant(id) on delete cascade,
  recording_id      uuid not null references node(id) on delete cascade,
  speaker_label     text not null,
  snippet_start     real not null,
  snippet_end       real not null,
  candidates        jsonb not null default '[]',   -- [{ personId, score }]
  embedding         real[],                        -- the label's speaker embedding (for re-matching)
  seconds           real not null default 0,       -- speech of this label, the voiceprint weight
  status            text not null default 'open' check (status in ('open', 'answered', 'skipped')),
  answer_person_id  uuid references node(id) on delete set null,
  answered_by       text check (answered_by in ('user', 'auto')),
  created_at        timestamptz not null default now(),
  answered_at       timestamptz,
  unique (recording_id, speaker_label)
);
create index speaker_question_open on speaker_question (tenant_id, created_at desc) where status = 'open';

do $$
declare t text;
begin
  foreach t in array array['utterance','voiceprint','note_mark','speaker_question']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = zettra_tenant()) with check (tenant_id = zettra_tenant())', t);
    execute format('grant select, insert, update, delete on %I to zettra_app', t);
  end loop;
end $$;
