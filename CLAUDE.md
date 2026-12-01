# Zettra — contributor orientation

The authoritative specification is [`docs/design.md`](docs/design.md). This file lists what you
must not violate.

## Binding invariants (design doc §16)

1. Originals are immutable; derivations are new, versioned rows.
2. Every machine output has provenance (origin, model run / extraction, evidence) and a review state.
3. Soft similarity is computed live and never stored as an edge.
4. Rejected suggestions are kept and suppress re-proposal of the same pair.
5. Auto-accept thresholds use calibrated precision per edge kind, not raw model scores.
6. Typed columns for filter/sort fields; JSONB only for non-queried payload.
7. Every pipeline step is idempotent, keyed by `(node, step, step_version, input_hash)`.
8. The privacy policy is checked before model routing; `local_only` data never leaves the host.
9. Every query is scoped by `owner_id`.
10. The search hot path contains no LLM call.

## Conventions

- English code, comments and docs. TypeScript strict; Python typed (mypy/pyright).
- Prompts are versioned files; every model call is logged as a `model_run`.
- Unit-test pure logic; integration-test SQL against a real Postgres (Testcontainers).
- Mark deferred work with `// SPEC-GAP:` at the code site.
