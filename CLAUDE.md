# Zettra — contributor orientation

The authoritative specification is [`docs/design.md`](docs/design.md). This file lists what you
must not violate.

## Binding invariants (design doc §16)

1. Originals are immutable; derivations are new, versioned rows.
2. Every machine output has provenance (origin, model run / extraction, evidence) and a review state.
3. Soft similarity is computed live and never stored as an edge.
4. Rejected outputs are kept and suppress re-creation of the same pair/value.
5. Automatic first, correct later: machine output is applied as `unreviewed`; user corrections
   are never overwritten by a later pipeline run.
6. Typed columns for filter/sort fields; JSONB only for non-queried payload.
7. Every pipeline step is idempotent, keyed by `(node, step, step_version, input_hash)`.
8. The privacy policy is checked before model routing; `local_only` data never leaves the host.
9. `tenant_id` on every table, enforced by RLS; `space_id` is a filter, never the tenancy boundary.
10. The search hot path contains no LLM call.
11. External writes (calendar, mail) always need explicit confirmation.
12. Questions about amounts, dates and deadlines are answered from typed fields (SQL), never by
    LLM arithmetic; LLM answers must carry validated citations.
13. Agent (MCP) writes are `origin = 'agent'`, `unreviewed` — same review queue, no shortcuts.
14. Machine guesses never become rules on their own; rules (domain e-mail domains/entities/keywords)
    are created by explicit user action only.

## Conventions

- TypeScript only (strict). ML runs in model-server containers called over HTTP — no Python code.
- English code, comments and docs.
- Prompts are versioned files; every model call is logged as a `model_run`.
- Unit-test pure logic; integration-test SQL against a real Postgres (Testcontainers).
- Mark deferred work with `// SPEC-GAP:` at the code site.
