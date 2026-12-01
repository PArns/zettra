# Zettra

A self-hosted, AI-first **personal document graph** with a Jarvis-style start page. Drop in PDFs,
scans, photos, handwriting, audio, e-mails — Zettra extracts the text (OCR, handwriting,
transcription), enriches it with document types, fields, deadlines, topics and tags, links
everything into a graph, makes it instantly searchable and exposes it to agents. Every machine
decision is applied automatically and can be corrected in the UI ("automatic first, correct later").

- Design document: [`docs/design.md`](docs/design.md)
- Contributor orientation & invariants: [`CLAUDE.md`](CLAUDE.md)

## Status

**Phase 0 (foundation) is running end-to-end:**

| Area | State |
| ---- | ----- |
| Briefkasten | Web upload / drag & drop anywhere, watched folder (scanner), notes, e-mail files (`.eml`) with attachments |
| Extraction | Text, HTML, PDF text layer, e-mail (people + thread + attachments); images → vision OCR, audio → transcription when a model is connected |
| Enrichment | Document type, title, date, summary, typed fields (amount, IBAN, invoice/contract/customer no., deadlines), topics — via LLM or deterministic heuristics |
| Graph | Typed nodes + edges with provenance, confidence and review state; re-runs never overwrite user decisions |
| Search | Hybrid: German full-text + trigram titles + HNSW vectors, fused with RRF; ⌘K palette; p50 ≈ 20 ms on 20k docs |
| UI | Glassmorphism Jarvis dashboard, Notion-style document pages, review queue (keyboard-driven), pipeline/model debug views |
| Multi-tenancy | `tenant_id` everywhere, enforced by Postgres row-level security (tested) |

Next: MCP server and natural-language Q&A (phase 3), PDF OCR tier, entity resolution and
cases (phase 4), mail/calendar sync (phase 5). See design doc §15 and §18.

## Architecture

```
packages/core   pure, unit-tested logic: chunking, RRF, German date/field heuristics,
                taxonomy, merge planner (user decisions win), enrichment contract
apps/server     Node 22 + Hono + Kysely + pg-boss — REST API, pipeline worker, folder watcher,
                model router (OpenAI-compatible endpoints: vLLM, Ollama, TEI, Whisper servers)
apps/web        React 19 + Vite — Jarvis dashboard + Notion-like workspace
```

PostgreSQL 18 (pgvector, pg_trgm, RLS) is the single system of record; originals live in a
content-addressed blob store. No Python: ML runs in model-server containers behind HTTP.

## Run with Docker

```bash
cp .env.example .env
```

```bash
docker compose up -d --build
```

Open <http://localhost:4000>. Files dropped into `./data/inbox` are ingested automatically.

With an NVIDIA GPU, add the local model services (LLM + embeddings via Ollama, PaddleOCR-VL via
vLLM, Whisper via speaches):

```bash
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build
```

> The compose files were written for this phase but not yet run against a Docker daemon;
> the stack below (local Postgres + Node) is what the tests and screenshots were produced with.

## Local development

Requirements: Node 22, pnpm 10, PostgreSQL 16+ with `pgvector` and `pg_trgm`. The connecting
role must be a superuser for the search-tuning migrations (0002/0003); otherwise everything still
works, only slower.

```bash
pnpm install
```

```bash
createdb zettra
```

```bash
pnpm --filter @zettra/core build
```

```bash
pnpm dev
```

API on <http://127.0.0.1:4000>, UI with hot reload on <http://localhost:5173>.
Environment variables: see `.env.example` and `apps/server/src/config.ts`.

```bash
pnpm typecheck
```

```bash
pnpm test
```

```bash
pnpm bench -- 20000
```

`pnpm test` needs a reachable Postgres (`TEST_DATABASE_URL`, default
`postgres://postgres@localhost:5432/postgres`); each test file creates its own database.
`pnpm bench` seeds a synthetic graph into its own tenant and checks the latency budgets of
design doc §7.5 (add `--vectors` for the HNSW path).
