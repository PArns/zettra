-- Row-level security only lets the planner use an index for operators whose functions are
-- LEAKPROOF; otherwise every full-text / trigram / ILIKE predicate on an RLS table becomes a
-- sequential scan (measured: 121 ms → 1.7 ms for a title lookup on 20k nodes).
-- These functions only compare their inputs and raise no data-dependent errors, so marking them
-- leakproof does not weaken tenant isolation; the RLS policies stay in force.
-- Requires superuser; without it we keep working, just slower (notice is logged).
do $$
declare f text;
begin
  foreach f in array array[
    'ts_match_vq(tsvector, tsquery)',
    'similarity_op(text, text)',
    'word_similarity_op(text, text)',
    'texticlike(text, text)',
    'textlike(text, text)'
  ]
  loop
    begin
      execute format('alter function %s leakproof', f);
    exception when insufficient_privilege then
      raise notice 'could not mark % leakproof (needs superuser) — RLS queries will not use search indexes', f;
    end;
  end loop;
end $$;
