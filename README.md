# Zettra

A self-hosted, AI-first **personal document graph** with a Jarvis-style start page. Drop in PDFs,
scans, photos, handwriting, audio, e-mails — Zettra extracts the text (OCR, handwriting,
transcription), enriches it with document types, fields, deadlines, topics and tags, links
everything into a graph, makes it instantly searchable and exposes it to agents. Every machine
decision is applied automatically and can be corrected in the UI ("automatic first, correct later").

- Design document: [`docs/design.md`](docs/design.md)
- Contributor orientation & invariants: [`CLAUDE.md`](CLAUDE.md)

## Status

**Phase 0 + Phase 3 + the first Jarvis features are running end-to-end:**

| Area | State |
| ---- | ----- |
| Jarvis dashboard | Reminder feed (overdue / today / this week / later) with done, snooze, not-needed; fixed costs; cancellation windows; new links to confirm; spoken morning brief (browser speech) |
| Ask | Questions answered **with proof**: deadlines, tasks, fixed costs, contracts and spending are computed from extracted facts (SQL); other questions cite document passages — clicking a citation opens the document with the passage highlighted |
| Paper-to-action | Invoices → pay task with **GiroCode** (scan with your banking app), authority letters → respond, contracts → "cancel or keep?" before the notice deadline (+ cancellation letter draft), appointments from mails; understands "zu zahlen bis", "sofort/heute fällig", "zahlbar innerhalb von 14 Tagen" |
| Linking & tagging | Organisation nodes from letterheads, documents sharing contract/customer/invoice numbers or file references are linked with evidence, people/orgs mentioned in text, tags — all reviewable, rejected links never come back |
| Life domains | Privat / Arbeit / Verein / custom — onboarding asks for your domains and then for **learning sources** (frequent sender domains, organisations, people, tags); classification learns from the graph and re-sorts related items when you correct one; whole workspace filterable per domain |
| MCP | `/mcp` (streamable HTTP, bearer token): ask, search, get_node, neighbors, attention, tasks, add_note, propose_link/propose_tag (agent suggestions land in the review queue), domains, set_domain |
| Learning curve | Precision per link kind, field and agent from your confirmations/corrections; weekly feedback |
| Briefkasten | Web upload / drag & drop anywhere, watched folder (scanner), notes, e-mail files with attachments |
| Extraction | Text, HTML, PDF text layer, e-mail; images → vision OCR, audio → transcription when a model is connected |
| Search | Hybrid: German full-text + trigram titles + HNSW vectors, fused with RRF; ⌘K palette; p50 ≈ 20 ms on 20k docs |
| Privacy | Local models by default; Claude only with `ZETTRA_AI_POLICY=cloud_allowed`; health/insurance topics always stay local |
| Multi-tenancy | `tenant_id` everywhere, enforced by Postgres row-level security (tested) |

Works without any GPU or model: every feature above has a deterministic fallback; connected models
(local or Claude) make enrichment and answers smarter. Next: PDF OCR tier, mail/calendar sync,
cases, version diff, canvas — see design doc §15 and §18.

### Connect an agent via MCP

Set `MCP_TOKEN` and point any MCP client with streamable-HTTP support at `http://<host>:4000/mcp`
with the header `Authorization: Bearer <MCP_TOKEN>`. For Claude Code:

```bash
claude mcp add --transport http zettra http://localhost:4000/mcp --header "Authorization: Bearer $MCP_TOKEN"
```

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
