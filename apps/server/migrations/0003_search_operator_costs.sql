-- pg_trgm's similarity functions are declared with the default cost of 1, so the planner thinks
-- evaluating them on every row is free and prefers a sequential scan over the trigram GIN index.
-- Realistic costs make it pick the index (measured: title lookup 93 ms → 12 ms on 20k nodes).
-- Requires superuser like 0002; without it we only log a notice.
do $$
begin
  alter function word_similarity_op(text, text) cost 100;
  alter function similarity_op(text, text) cost 100;
  alter function texticlike(text, text) cost 10;
exception when insufficient_privilege then
  raise notice 'could not tune pg_trgm function costs (needs superuser)';
end $$;
