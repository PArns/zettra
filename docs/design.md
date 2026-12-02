# Zettra — Design Document

Status: **v0.5** — phase 0, phase 3 and the first Zia features implemented · 2026-12-01 · supersedes the previous "second brain / supertag" concept
(still available in git history on `main`). v0.2 incorporates the feature interview (§1.4).

---

## 1. Vision

Zettra is a **self-hosted, AI-first personal document graph**.

You drop *anything* into it — PDFs, scans, phone photos, handwritten pages, voice memos,
meeting recordings, e-mails, calendar events, canvas sketches — and Zettra:

1. **stores** the original immutably,
2. **extracts** everything machine-readable (text layer, OCR, handwriting, layout, transcript),
3. **enriches** it (title, summary, document type, dates, amounts, people, organisations, tags),
4. **connects** it to everything related (same sender, same contract, same project, mentioned
   person, follow-up invoice, meeting ↔ transcript ↔ e-mail thread),
5. makes all of it **instantly searchable** (keyword + semantic + filters + graph), and
6. exposes all of it to AI agents via **MCP**.

Crucially, every machine-made decision (tag, link, extracted field, summary) is **inspectable and
correctable**. A debug UI lets the user mark results as *correct* / *wrong* or supply the right
answer; that feedback is stored and used to evaluate and improve the pipeline.

### 1.1 Goals

| #  | Goal                                                                                       |
| -- | ------------------------------------------------------------------------------------------ |
| G1 | Universal drop box: upload / folder watch / e-mail-in / share sheet / API / MCP            |
| G2 | OCR for PDFs, scans, photos, **handwriting**, with layout (blocks, tables, reading order)  |
| G3 | Audio/video transcription with speaker diarisation, summary, action items                  |
| G4 | Automatic, *explainable* tags, metadata and links between documents                        |
| G5 | Human-in-the-loop feedback on every AI output (accept / reject / correct)                  |
| G6 | Fast search: < 100 ms p95 for hybrid search on 1 M chunks on a single box                   |
| G7 | Continuous mail (IMAP/JMAP/Gmail/Graph) and calendar (CalDAV/Google/Graph) sync as objects |
| G8 | MCP server as a first-class interface (read, search, write, ingest)                        |
| G9 | Ink canvas (iPad + Pencil, pressure, colours, pens) that embeds and links documents        |
| G10| Self-hosted, privacy-first: local models by default, cloud models opt-in per policy        |

### 1.2 Non-goals (for now)

- Running as a hosted SaaS in v1 — but the data model is **multi-tenant from day one**
  (`tenant_id` on every table + Postgres row-level security), so SaaS is a deployment decision,
  not a rewrite. v1 ships with one tenant and one user.
- Real-time collaborative editing (no CRDT layer in v1; the canvas syncs per-stroke via the API).
- Native mobile apps. The iPad experience is a PWA first.
- Being a general note-taking editor. Notes exist, but the centre of gravity is *documents*.

### 1.3 Build order

**Backend + debug UI first.** The product UI (search UI, canvas, iPad) comes after the data
model, pipeline and feedback loop are proven via the debug UI and MCP.

### 1.4 Feature interview decisions (2026-12-01)

| Topic | Decision |
| ----- | -------- |
| Audience | Personal first, **SaaS later** → multi-tenant schema + RLS from the start |
| Hardware | Self-hosted server **with NVIDIA GPU** → all models can run locally |
| Privacy | **Local by default, cloud opt-in** per source/tag/topic |
| Core entry | The **Briefkasten** (drop box): throw anything in, Zettra sorts it |
| Sources (all in scope) | Paper mail/scans/photos, e-mail + calendar, audio/meetings, handwriting/iPad |
| Briefkasten channels | Web upload/drag & drop, watched folder/scanner, iOS share sheet/camera (PWA), mail forwarding address |
| Derived from documents | Tags **and topics** (tax, insurance, car…), deadlines & reminders, structured fields, **cases** (Vorgänge/Akten), todos from meetings/mails |
| Search & exploration | Fast search bar, natural-language Q&A with citations, MCP/Claude, graph + timeline, **mind-map view** |
| AI autonomy | **Fully automatic, user corrects afterwards** — every output is applied immediately and marked *unreviewed* |
| Tags | **Hybrid**: curated taxonomy (types, topics) + AI-proposed new tags |
| Mail sync | **Index everything**, rules demote newsletters/spam to metadata-only |
| Canvas | Handwritten notes, annotating documents, mind map/whiteboard, handwriting → clean document |
| Stack | **All TypeScript**; ML runs in off-the-shelf model-server containers behind HTTP APIs |

---

## 2. Prior art — does this already exist?

Short answer: **the pieces exist, the combination does not.** No open-source project combines
DMS-grade OCR, a typed document graph with reviewable AI links, mail/calendar as first-class
objects, transcription, MCP and an ink canvas.

| Project | What it does well | What is missing for Zettra |
| ------- | ----------------- | -------------------------- |
| **paperless-ngx** | Mature self-hosted DMS: OCR (Tesseract/OCRmyPDF), full-text search, ML auto-tagging (classic classifier that learns from corrections), mail-rule ingestion | No graph / document-to-document links, no semantic search, no transcription, mail only as ingestion source, classic OCR weak on handwriting |
| **paperless-gpt / paperless-ai / paperless-ai-next** | Bolt-on LLM titles/tags, vision-LLM OCR, RAG chat on top of paperless-ngx | Constrained by paperless' data model; no linking, no feedback dataset beyond tag edits |
| **Khoj** | Self-hosted AI "second brain" over local files, chat + semantic search | Not a DMS, no OCR/layout pipeline, no graph, no review UI |
| **LifeOS, Rowboat** (small OSS) | Ingest Gmail/Calendar/chat into a searchable personal graph | Young, no document/OCR pipeline, no human review loop |
| **Fabric, Mem** (SaaS) | "Save anything, AI connects it" UX | Cloud-only, closed, no control over models / data, no debug of links |
| **Capacities, Tana, Heptabase** (SaaS) | Typed objects, bidirectional links, whiteboards | Structure is manual; not a DMS; cloud |
| **Obsidian + Excalidraw/ink plugins** | Local files, canvas, pencil drawing | Manual linking, no ingestion pipeline |

**Lessons we adopt:**

- paperless-ngx: *the original file is sacred*, consumption is a pipeline, the classifier must learn
  from user corrections. Archive copy = PDF/A with text layer.
- paperless-gpt: vision-LLMs beat classic OCR on bad scans and handwriting — but must be
  validated; keep classic OCR as fast path.
- Capacities/Tana: typed objects (person, organisation, event, invoice…) are what make links
  meaningful.
- Fabric/Mem: zero-setup auto-connection is the selling point — but we make it **auditable**.

**Decision:** build our own core (data model + pipeline + feedback loop are the product),
reuse best-of-breed OSS *components* (OCR models, ASR, search extensions, canvas libs).

---

## 3. Database choice

### 3.1 Requirements

- Documents with flexible metadata (JSON), plus **typed, indexed** fields for filters/facets.
- Directed, typed, attributed **edges** (with confidence, provenance, review status).
- Graph traversal: mostly 1–3 hops ("everything around this contract"), occasional
  shortest-path / neighbourhood expansion for the graph explorer.
- **BM25 full-text** with German + English stemming, phrase, prefix, fuzzy.
- **Vector** search (HNSW) with pre-filtering by owner/type/date.
- Hybrid ranking (BM25 + vector + graph proximity + recency).
- ACID, point-in-time recovery, boring backups, good tooling, mature drivers.

### 3.2 Candidates

| Option | Pros | Cons | Verdict |
| ------ | ---- | ---- | ------- |
| **PostgreSQL 18 + pgvector + BM25 ext. (ParadeDB `pg_search` or `pg_textsearch`)**, graph as `node`/`edge` tables | Most mature, one transactional store for docs/edges/vectors/FTS, JSONB + typed columns, recursive CTEs for traversal, excellent backup/PITR, huge ecosystem | Graph queries are SQL not Cypher; deep traversals (> 4 hops) are slower than native graph DBs; BM25 needs an extension | **✅ Chosen** |
| **SurrealDB 3.x** | Literally "document + graph + vector + FTS in one", edges are documents, `->rel->` traversal syntax, hybrid search built in | Young (3.0 early 2026, frequent major changes), BSL licence, smaller ops/tooling ecosystem, mostly vendor-reported benchmarks | ❌ Not chosen — revisit only if PG hits a hard limit |
| **ArangoDB** | Mature multi-model (doc + graph + search via ArangoSearch) | Licence changed to BSL for 3.12+, community edition limits, vector search newer | ❌ |
| **Postgres + Apache AGE** (Cypher in PG) | Cypher on top of Postgres | Project activity declining (sparse board reports, low outside contributions), lags behind PG versions | ❌ Risky dependency |
| **Neo4j / Memgraph + separate store** | Best-in-class traversal | Second database to sync, consistency problems, vectors/FTS split again | ❌ Overkill for a personal graph |
| **Dedicated search (Meilisearch / Typesense / OpenSearch) next to PG** | Great typo tolerance and facets | Second source of truth, sync lag, joins with graph impossible | ⏸ Only if PG search can't meet G6 |

### 3.3 Decision

**PostgreSQL 18** as the single system of record:

- `pgvector` (HNSW, `halfvec`) for embeddings,
- a BM25 extension for full-text: start with **`pg_textsearch`** (PostgreSQL licence) and keep
  **ParadeDB `pg_search`** (AGPL, Tantivy-based, also does faceting) as drop-in alternative —
  the search module hides the choice behind an interface; a built-in `tsvector` fallback
  exists for environments without extensions,
- `pg_trgm` for fuzzy title / entity-name matching,
- the graph modelled as **property-graph tables** (`node`, `edge`) — traversal via recursive CTEs
  and materialised neighbourhoods. A personal graph (≈ 10⁵–10⁶ nodes) is well within range.

Rationale: the hard problems here are *extraction quality* and *link quality*, not graph-algorithm
performance. One transactional store means a document, its chunks, embeddings, tags and edges are
always consistent — and the feedback loop can join everything in plain SQL.

**Final (2026-12-01):** PostgreSQL is decided — no SurrealDB spike. Every requirement maps
cleanly:

| Requirement | PostgreSQL mapping |
| ----------- | ------------------ |
| Documents with flexible metadata | `node` row + `props jsonb` (GIN index where needed) |
| Typed, filterable fields | `node_field` with typed `value_*` columns + btree indexes |
| Typed, attributed edges | `edge` table (kind, confidence, review, evidence), indexes on `(src, kind)` and `(dst, kind)` |
| 1–3 hop traversal, mind map | recursive CTE with depth limit + cycle detection (`CYCLE` clause) |
| Shortest path / neighbourhood | recursive CTE; materialised per-node degree/cluster stats for large graphs |
| Full-text (DE/EN) | BM25 extension on `chunk.text`; `tsvector` + `german`/`english` configs as fallback |
| Fuzzy names / typeahead | `pg_trgm` GIN indexes on titles, aliases, entity names |
| Semantic search | `pgvector` HNSW on `halfvec`, iterative index scans for filtered queries |
| Hybrid ranking | one SQL query: BM25 CTE + vector CTE → RRF |
| Facets | `GROUP BY` over typed columns / edges (or `pg_search` aggregates) |
| Multi-tenancy | `tenant_id` everywhere + row-level security; partitioning by tenant possible later |
| Time-ordered ids | native `uuidv7()` (PostgreSQL 18) |
| Job queue | pg-boss tables, transactional with the data |
| Audit / undo | append-only `feedback` + `merge_log`, soft deletes |

The benchmark queries in §7.5 remain as a **performance regression suite** on a synthetic
100 k-document graph (phase 0), not as a DB comparison.

### 3.4 Blob storage

Originals and derived binaries (archive PDFs, page images, thumbnails, audio) live in a
**content-addressed blob store** (`sha256` → object). Interface with two backends: local filesystem
(default) and any S3-compatible store (e.g. Garage, SeaweedFS, AWS S3). Dedup is free.

---

## 4. Architecture

```
                ┌──────────────── clients ─────────────────┐
                │ Debug UI (web) · later: App/PWA · iPad   │
                │ MCP clients (Claude, IDEs, agents)       │
                └──────────────┬──────────────┬────────────┘
                               │ HTTP/JSON    │ MCP (streamable HTTP)
                        ┌──────▼──────────────▼──────┐
                        │        API service         │  TypeScript (Node 22, Hono/Fastify)
                        │  REST · MCP server · auth  │  Zod schemas shared with UI
                        └──────┬──────────────┬──────┘
                               │ SQL (RLS)    │ enqueue
        ┌──────────────────────▼──┐     ┌─────▼──────────────────────────┐
        │ PostgreSQL 18           │◄────┤ Job queue (Postgres-backed)    │
        │ nodes · edges · chunks  │     └─────┬──────────────────────────┘
        │ pgvector · BM25 · trgm  │           │ claim / complete
        └─────────────────────────┘     ┌─────▼──────────────────────────┐
                                        │ Worker (TypeScript)            │
        ┌───────────────┐               │  sync (mail, cal), pipeline    │
        │ Blob store    │◄──────────────┤  orchestration, linking,       │
        │ (fs / S3)     │               │  reminders, search maintenance │
        └───────────────┘               └─────┬──────────────────────────┘
                                              │ HTTP, via model router
                     ┌────────────────────────▼───────────────────────────┐
                     │ Model services (containers, GPU)                    │
                     │ vllm (OCR-VLM, LLM) · ocrmypdf · asr (whisper+diar) │
                     │ embed/rerank (TEI/Ollama) · tika/gotenberg          │
                     │ cloud (Claude) — opt-in only                        │
                     └─────────────────────────────────────────────────────┘
```

- **API (TypeScript):** CRUD, search, review endpoints, MCP server, ingest endpoints.
- **Worker (TypeScript):** one codebase, horizontally scalable; runs connectors (IMAP/JMAP,
  CalDAV, Gmail/Graph), pipeline orchestration, linking, housekeeping. It contains **no ML code**:
  every model is called over HTTP.
- **Model services (off-the-shelf containers, GPU):** we write no Python. Each capability is a
  container with an HTTP API, swappable behind a TS client interface:
  - `vllm` — document VLMs (PaddleOCR-VL, olmOCR-2) and local instruct LLMs, OpenAI-compatible API,
  - `ocrmypdf` — classic OCR + PDF/A archive copy (CLI in a sidecar container),
  - `asr` — a Whisper server with diarisation (e.g. a WhisperX-based API container),
  - `embed` — text-embeddings-inference or Ollama for embeddings and the re-ranker,
  - `tika`/`gotenberg` — office formats → PDF, MIME parsing helpers.
- **Queue:** Postgres-backed (`pg-boss` or own `job` table with `FOR UPDATE SKIP LOCKED`) —
  no Redis; jobs are transactional with the data they produce.
- **Model router:** every AI call goes through it; it enforces the privacy policy (§9) and records
  model, prompt version, latency, cost.

---

## 5. Data model

### 5.1 Principles

1. **Everything referenceable is a node.** Document, page, e-mail, thread, event, transcript,
   person, organisation, tag, canvas, note, collection — all rows in `node` with a `type`.
2. **Edges are first-class and carry provenance.** Every edge records *who* made it (user, rule,
   model), *why* (evidence), *how sure* (confidence) and *its review state*.
3. **Originals are immutable; derivations are versioned.** Re-running a newer OCR model produces a
   new extraction, never overwrites the old one silently.
4. **Typed columns for what we filter on, JSONB for the rest.** Dates, amounts, type, status are
   columns / `node_field` rows with typed value columns; free-form model output lives in JSONB.
5. **Every AI output is reviewable** and every review is stored (`feedback`).

### 5.2 Core tables (simplified)

```sql
-- Tenancy: every table below also carries tenant_id (RLS policy: tenant_id = current_setting).
tenant (id, name, plan, settings jsonb)
app_user (id, tenant_id, email, display_name, role)
space (id, tenant_id, name, kind)          -- personal | shared; a filter + permission scope,
                                           -- never the sharding key (that is tenant_id)

-- Any object in the graph.
node (
  id            uuid pk,             -- uuidv7 (time-ordered)
  tenant_id     uuid not null,
  space_id      uuid not null,
  owner_id      uuid not null,       -- creating user
  type          text not null,       -- document | page | email | thread | event | transcript |
                                     -- person | org | place | tag | topic | case | task |
                                     -- reminder | canvas | note | collection
  title         text,
  summary       text,
  occurred_at   timestamptz,         -- the "document date" (invoice date, mail date, event start)
  created_at    timestamptz, updated_at timestamptz, deleted_at timestamptz,
  source        text,                -- upload | folder | imap:<acct> | caldav:<acct> | mcp | canvas
  source_ref    text,                -- external id (Message-ID, iCal UID, path) for idempotent sync
  blob_sha256   text,                -- original, if any
  mime          text,
  lang          text,
  props         jsonb not null default '{}',   -- type-specific, non-filtered data
  status        text                 -- ingesting | ready | failed
)

-- Typed, indexed fields (filters, facets, sorting). Exactly one value_* is set.
node_field (
  node_id, key text, value_text, value_num numeric, value_date timestamptz,
  value_node uuid, value_bool bool,
  origin text, confidence real, review text,     -- see §5.3
  extraction_id uuid                             -- provenance
)

-- Directed, typed relation.
edge (
  id uuid pk, tenant_id uuid,
  src uuid -> node, dst uuid -> node,
  kind        text,      -- tagged_with | about_topic | in_case | mentions | attachment_of |
                         -- reply_to | part_of | same_entity | related | follows_up |
                         -- invoice_for | transcript_of | embedded_in | annotates |
                         -- derived_from | participant | sender | recipient | due_for …
  origin      text,      -- user | rule | model | connector
  confidence  real,      -- 0..1, calibrated (see §8.3)
  review      text,      -- unreviewed | confirmed | corrected | rejected   (see §5.3)
  evidence    jsonb,     -- [{chunk_id, span:[from,to], bbox?, quote, reason}]
  model_run_id uuid,
  created_at, updated_at,
  unique (src, dst, kind)
)

-- Machine output for a node, per pipeline step + version.
extraction (
  id uuid pk, node_id, step text,          -- pdf_text | ocr | hwr | layout | asr | diarize |
                                           -- enrich | entities | summary
  step_version text, input_hash text,      -- idempotency key: (node_id, step, step_version, input_hash)
  model text, status text, error text,
  output jsonb,                            -- structured result (blocks with bbox, segments …)
  started_at, finished_at, cost jsonb
)

-- Searchable units.
chunk (
  id uuid pk, node_id, extraction_id, ord int,
  text text,
  anchor jsonb,            -- page + bbox | time range | mail part | canvas region
  embedding halfvec(1024),
  -- BM25 index on text, HNSW index on embedding, btree on (owner_id, node type, occurred_at)
)

-- Human judgements on anything machine-made.
feedback (
  id uuid pk, owner_id,
  target_type text,        -- edge | node_field | extraction | chunk | search_result | summary
  target_id uuid,
  verdict text,            -- correct | wrong | partial
  correction jsonb,        -- the right answer, if given
  note text, created_at
)

-- Connectors & sync state.
account (id, owner_id, kind, config jsonb, secret_ref text, cursor jsonb, last_sync_at)
job     (id, kind, payload jsonb, run_after, attempts, locked_by, locked_at, status, dedupe_key)
model_run (id, purpose, model, prompt_version, input_tokens, output_tokens, latency_ms, cost)
```

### 5.3 Review states — "automatic first, correct later"

Per the interview, the AI **applies everything immediately**. Every machine-made edge/field starts
as `unreviewed` and is fully active (visible, searchable, used for linking). The user can then:

- `confirmed` — it's right (positive label),
- `corrected` — replaced by the user's answer (the wrong value is kept in `feedback`),
- `rejected` — removed from the active graph, row kept as negative signal; the same pair is
  never re-created unless the evidence materially changes.

Only a low **noise floor** per kind (e.g. confidence < 0.3) prevents garbage from being written at
all. Calibrated confidence drives the **review queue ordering** (most uncertain + most impactful
first) and the UI (unreviewed low-confidence items are visually marked). A per-tenant setting can
switch a kind to "suggest only" later — the data model supports both.

### 5.4 Tags & topics (hybrid taxonomy)

- **Topics** = `node(type='topic')`, a curated, hierarchical life-area taxonomy (Steuer,
  Versicherung › KFZ, Auto, Wohnung, Gesundheit, Arbeit…). Seeded with a sensible default set,
  editable. Edge `about_topic`.
- **Document types** = a controlled vocabulary (invoice, contract, payslip, letter from authority,
  receipt, policy, statement, meeting, note…) stored as typed field `doc_type`; each type has a
  **field schema** (§5.6).
- **Tags** = `node(type='tag')` + `edge(kind='tagged_with')`, free-form keywords. The tagger
  prefers existing tags (with aliases), and may create new ones; new tags are marked
  `unreviewed` and grouped in the review UI so duplicates can be merged quickly.

All three get descriptions, synonyms (`props.aliases`), hierarchy (`child_of`) and review state
for free because they are nodes.

### 5.5 Entities

People, organisations, places, IBANs, contract/customer numbers become nodes after **entity
resolution** (name normalisation + trigram + embedding + contextual signals such as e-mail address).
Merges are edges (`same_entity`) until accepted, then physically merged with an undo record.

### 5.6 Structured fields per document type

Each `doc_type` declares a field schema (versioned JSON schema in the repo), e.g.

| Type | Fields |
| ---- | ------ |
| invoice | issuer, invoice_no, invoice_date, due_date, amount_gross, amount_net, vat, currency, iban, customer_no |
| contract | parties, contract_no, start, end, minimum_term, notice_period, renewal, monthly_cost |
| policy (insurance) | insurer, policy_no, insured_object, premium, interval, start, renewal_date |
| payslip | employer, period, gross, net, tax, social_security |
| authority letter | authority, file_ref (Aktenzeichen), subject, response_deadline |

Fields land in `node_field` (typed columns → filterable/sortable/aggregatable: "all insurance
premiums per year"). Every value carries evidence (chunk + bbox) so the UI can highlight its source.

### 5.7 Cases (Vorgänge / Akten)

`node(type='case')` groups everything belonging to one matter ("Car purchase 2026", "Tax return
2025", "Water damage flat"). Members via `in_case` edges. The linker proposes cases automatically
when a cluster of strongly linked nodes shares entities/topic/time window, and assigns new
documents to open cases (e.g. a reply from the same insurer with the same claim number). Cases have
a status (open / waiting / closed) and a timeline view.

### 5.8 Deadlines, reminders & todos

- **Deadlines** are typed fields (`due_date`, `notice_period` → computed `cancel_by`,
  `response_deadline`) with evidence.
- A `reminder` node is created automatically (auto-mode) with `due_for` → source node, and an
  optional calendar proposal. **Writing to the external calendar always requires confirmation**,
  even in auto-mode.
- **Todos** (`node(type='task')`) are extracted from meetings, mails and handwritten notes with
  assignee (person), due date and evidence; they link to their case.
- **Board** (`/board`, migration 0031): every task is a Kanban card in Backlog · Zu erledigen · In
  Arbeit · Erledigt. "Erledigt" is `props.done` (ticked off anywhere = in that column); the open
  columns and the order live in `task_board (node_id, status, rank)` — a fractional key
  (`@zettra/core/rank`), so a move is one row update. A task without a row is in "Zu erledigen",
  ordered by due date; re-opening returns it to the column it left. A placement the person made
  is a correction: an agent (`update_task` with `status`) never overrides it, and the pipeline
  never deletes a machine task that has one. "Nur meine" shows cards assigned to the account's
  own person node (`app_user.person_id`, set by the person under "Das bin ich" in the account —
  a person with the account's e-mail is offered, never linked on its own, invariant 14) and the
  person's own cards nobody is assigned to. "Nicht nötig" (`props.dismissed`) can be undone by
  the person who gave that verdict (`PATCH /api/tasks/:id {dismissed: false}`; an agent cannot):
  the card returns to the column it left, and a `withdrawn` feedback row (feedback is append-only)
  cancels the "wrong" one — the quality statistics count neither. The board updates live (§10.1).

---

## 6. Ingestion & processing pipeline

### 6.1 The Briefkasten (entry points)

The drop box is *the* central concept: anything put in is sorted automatically; nothing requires
choosing a folder, type or tag up front.

| Channel | Mechanism |
| ------- | --------- |
| Web upload / drag & drop | Multi-file + folder upload, resumable (tus) for large audio/video |
| Watched folder / scanner | Scanner scan-to-SMB/FTP or synced folder (Nextcloud, Dropbox…) watched by the worker; files are moved to `processed/` after ingest |
| iOS share sheet / camera | PWA with Web Share Target + camera capture (auto-crop, multi-page) |
| Mail forwarding | Per-tenant inbound address (`inbox+<token>@…`) via IMAP polling or an SMTP inbound hook; the mail and its attachments are ingested |
| Connectors | Continuous mail/calendar sync (§11) |
| MCP / API | `ingest` tool, REST |
| Canvas | Saved canvases and ink regions |

Every ingest creates the node immediately (status `ingesting`) so the item is visible within
milliseconds; the pipeline fills it in. Multi-page scans that contain several documents are
**split** automatically (page-level classifier + "new document starts here" detection; reviewable).

### 6.1a Security gate (as built)

Before `extract`, every blob runs the `security` step (idempotent like every step, stored as an
`extraction` row for provenance, mirrored into the typed column `node.security`). It combines
pure heuristics (`packages/core/src/security.ts`: executables, scripts, double extensions,
bidi-override names, magic-vs-extension mismatch, macro projects, encrypted archives, ZIP/gzip
decompression bombs from central-directory metadata) with clamd over TCP (INSTREAM). A scanner hit
or a dangerous-by-construction file is `quarantined`: no extraction, no thumbnails, download only
with an explicit confirmation and always as `application/octet-stream`. Mail containers stay
readable; their attachments are gated as their own nodes. A user release is final (invariant 5).
ZIP archives that pass the gate are opened (`readZip`: central directory + per-entry `inflateRawSync` with `maxOutputLength`, no files on disk); each entry is ingested as its own node (`attachment_of` → archive) and runs the gate itself; nesting shares the mail limit of three levels. OOXML/OpenDocument text comes from the same reader. SPEC-GAP: RAR/7z, legacy binary Office formats.

### 6.2 Pipeline DAG

```
ingest ─► identify (mime, sha256 dedupe, page count, duration)
        ├─ pdf ─────► pdf_text (embedded text layer)
        │             └─ pages without usable text ─► ocr
        ├─ image ───► preprocess (deskew, dewarp, crop) ─► ocr / hwr
        ├─ audio/video ─► asr ─► diarize ─► align
        ├─ email ───► parse MIME ─► body text + attachments (each = child node → own pipeline)
        ├─ event ───► normalise (iCal) ─► participants
        └─ canvas ──► rasterise ink regions ─► hwr
                       │
                       ▼
                  layout (blocks, reading order, tables, headings)
                       ▼
                  chunk ─► embed ─► index
                       ▼
                  enrich (doc_type, title, date, summary, typed fields)  ─► node_field
                       ▼
                  entities ─► entity resolution ─► edges
                       ▼
                  classify ─► topics + tags (unreviewed, active)
                       ▼
                  deadlines/todos ─► reminder + task nodes
                       ▼
                  linker ─► candidate generation ─► scoring ─► edges + case assignment
                       ▼
                  archive (PDF/A with text layer, thumbnails)
```

Every step is a job: **idempotent** (keyed by node/step/version/input hash), retryable, and
writes an `extraction` row. Bumping `step_version` lets us re-process selectively ("re-OCR all
handwritten pages with model X") and A/B compare results in the debug UI.

### 6.3 OCR & handwriting

Tiered, cheapest first:

1. **Embedded PDF text** — if present and plausible, done.
2. **Classic OCR** (Tesseract via OCRmyPDF, or PaddleOCR) — fast path for clean print.
3. **Document VLM** for low-confidence pages, photos, tables and **handwriting** — shortlisted
   open models: **PaddleOCR-VL** (≈ 0.9 B, layout + multilingual), **olmOCR-2** (7 B, strong on messy
   layouts, English-centric), **granite-docling** (small, structure-focused). Cloud vision LLM as
   opt-in fallback.

Selection is per page via a quality score (OCR confidence, dictionary hit-rate, layout complexity).
All engines emit the same normalised **layout JSON**: blocks with `type` (heading, paragraph, list,
table, figure, handwriting, signature, stamp), `bbox`, `reading_order`, `text`, `confidence`.

**"Auto layout" for handwritten pages:** the layout JSON is rendered into a clean, structured
document (headings, lists, tables → Markdown/rich text) side-by-side with the original scan; each
block links back to its bbox so clicking text highlights the ink. Corrections in the debug UI are
stored as `feedback` and become an evaluation set for model choice. Model choice for handwriting
(German!) must be decided on **our own samples** — public benchmarks don't cover it.

### 6.4 Transcription

**WhisperX** (faster-whisper + word alignment + pyannote diarisation), run as an HTTP container,
as the default pipeline; Parakeet-TDT as optional English fast path on NVIDIA GPUs. The worker
only speaks HTTP to the `asr` service. Output: segments with speaker,
word timestamps → chunks anchored by time range. Post-processing via LLM: summary, decisions,
action items, mentioned people/dates — each as fields/edges with evidence, i.e. reviewable.
Speakers are linked to `person` nodes by voiceprint matching and "who is this?" questions
(see §16h).

---

## 7. Search

### 7.1 Query model

One endpoint, used by UI and MCP:

```
search(q, filters{type, tags, date range, people, account, fields…},
       mode = hybrid | keyword | semantic, expand_graph = 0..2, limit, cursor)
```

### 7.2 Ranking

1. **Candidate generation in parallel**: BM25 top-k over `chunk.text` (+ title/field boost) and
   HNSW top-k over `chunk.embedding`, both **pre-filtered** by owner + filters.
2. **Fusion**: Reciprocal Rank Fusion, aggregated from chunk → node (best chunk + coverage).
3. **Boosts**: recency (per type), user-accepted edges to the current context, graph proximity
   when `expand_graph > 0`.
4. **Optional re-rank** with a cross-encoder for the top 50 (local, small).
5. **Result** carries the explanation: per-signal scores, matched snippets with anchors (page/bbox,
   timestamp). The debug UI shows this breakdown; users can mark results relevant/irrelevant
   (→ `feedback`, builds a search eval set).

### 7.3 Ways to explore

All views sit on the same search + graph API:

- **Search bar** — typeahead over titles, people, topics, tags, case names; then hybrid results
  with facets (type, topic, year, person, case).
- **Ask** — natural-language questions ("When does my mobile contract end?") answered with RAG;
  the answer cites nodes **and** anchors (page + highlighted bbox, audio timestamp). Structured
  questions are answered from typed fields first ("total insurance premiums 2026" = SQL
  aggregate, not LLM arithmetic).
- **Mind map** — a radial, node-centred view: pick a person/topic/case/document, see its
  neighbourhood grouped by edge kind, expand on click. Layout is computed client-side; the server
  delivers `neighbors(node, depth, kinds)`. A mind map can be **saved as a canvas** (positions
  persisted) and then edited freely (§12).
- **Graph explorer** — force-directed view for debugging (debug UI).
- **Timeline** — nodes by `occurred_at` for a person/topic/case/period, with deadlines ahead.
- **MCP** — agents use the same operations (§10).

### 7.4 Speed budget

Typeahead (titles, tags, people via trigram) < 30 ms; hybrid < 100 ms p95 at 1 M chunks on one box;
no LLM in the hot path (query understanding — e.g. "Rechnungen von Telekom 2025" → filters — is an
optional pre-step with cached parse).

### 7.5 Benchmark queries (performance regression suite)

1. Hybrid search with type + date filter.
2. All nodes within 2 hops of X with kind filter, ordered by confidence.
3. Facet counts (type, tag, year) for a query.
4. "Documents similar to X not yet linked to X" (link candidate generation).
5. E-mail thread + attachments + linked events for a message.
6. Review queue: proposed edges ordered by uncertainty, with evidence.

---

## 8. Auto-tagging, linking & the feedback loop

### 8.1 Link candidate generation (cheap, recall-oriented)

- Shared entities (same person/org/IBAN/contract no.).
- Embedding nearest neighbours (doc-level and chunk-level).
- Explicit references (invoice numbers, "Ihr Schreiben vom …", Message-ID/References headers,
  calendar UIDs in mails, file names).
- Temporal co-occurrence (mail with attachment ± meeting on same topic).

### 8.2 Scoring (precision-oriented)

Features from 8.1 + an LLM judge for ambiguous pairs that must output `{kind, confidence,
evidence quotes}`. Edges above the noise floor are written immediately as `unreviewed` (active)
with evidence spans.

**Hard vs. soft:** pure similarity is computed live for "similar documents" panels and is **never**
stored as an edge. Only typed, evidenced relations become edges.

### 8.3 Feedback loop

- Every machine output is correctable in the debug UI (single and batch, keyboard-driven), and
  later inline in the product UI ("this tag is wrong" right where you see it).
- Corrections **propagate**: rejecting a wrong entity merge splits the nodes again; correcting a
  `doc_type` re-runs field extraction; correcting a topic re-evaluates case assignment.
- `feedback` + review state feed:
  1. **Eval sets** per task (tagging, linking, field extraction, OCR, summary) → dashboards with
     precision/recall per model and prompt version.
  2. **Calibration**: map raw model confidence → empirical precision per edge kind; drives the
     review-queue ordering and the noise floor (and the threshold, if a kind is switched to
     "suggest only").
  3. **Few-shot retrieval**: similar past corrections are injected into prompts.
  4. **Rules**: users can promote a pattern to a deterministic rule
     ("sender @telekom.de → tag Telekom, type invoice").
  5. Later: fine-tune small local classifiers on accumulated labels.

---

## 9. AI layer & privacy

- **Model router** with roles: `ocr_vlm`, `asr`, `embed`, `classify`, `extract`, `summarise`,
  `judge`, `chat`. Each role maps to an ordered list of backends (local first).
- Defaults: local via vLLM/Ollama (embeddings: multilingual model such as bge-m3 / Qwen3-Embedding;
  small instruct model for classify/extract). **Claude** via API as opt-in for hard cases.
- **Privacy policy per account/source/tag** (`local_only` | `cloud_allowed`), checked *before*
  routing. Mail from a work account can be pinned to local-only.
- Prompts are versioned files in the repo; each call logs `model_run`.
- Structured outputs only (JSON schema-validated); invalid output = failed job, never partial writes.

---

## 10. MCP & API

MCP server (streamable HTTP, OAuth/token auth) exposes:

| Tool | Purpose |
| ---- | ------- |
| `search` | hybrid search with filters; returns nodes + snippets + anchors |
| `get_node` | node with fields, summary, tags, edges (+ optional full text / pages) |
| `neighbors` | graph expansion around a node |
| `ingest` | add a URL / text / base64 file / note |
| `tag`, `link`, `unlink` | user-level writes (origin = `mcp`, review = accepted) |
| `propose_link` | agent suggestions land in the review queue |
| `review_queue`, `review` | let an agent help triage proposals |
| `timeline` | nodes by `occurred_at` for a person/topic/period |
| `ask` | RAG answer with citations (node + anchor) |

Resources: `zettra://node/{id}`, `zettra://blob/{sha256}`. The REST API mirrors the same
operations; one Zod schema source generates REST validation, MCP tool schemas and the UI client.

**As built (v0.3 of the MCP server):** the `tag`/`link` "user-level writes" above were dropped in
favour of invariant 13 — an agent is never the user. Write tools split into two classes:

- *New content* the agent authors is stored directly and runs the normal pipeline: `add_note`,
  `upload_document` (base64), `add_event_note` (note + `notes_of` edge to an event),
  `create_task` (task node, optional due date and `due_for` edge), `update_task`.
- *Statements about existing content* are proposals: `propose_link`, `propose_tag`,
  `propose_field` (typed `node_field`, exactly one of text/number/date), `set_domain`.

Every edge/field an agent writes is `origin = 'agent'`, `unreviewed`; a previously rejected
pair/value is reported back instead of being re-created (invariant 4). Read tools added beyond the
table: `attention`, `list_tasks`, `upcoming_events`, `ledger`, `contracts`, `domains`.

### 10.1 Live channel (server push)

An open view picks up changes made elsewhere (another tab, Zia, an agent, a meeting, the
pipeline) without a reload.

**Database.** Migration 0032 puts statement-level triggers (transition tables) on `node` (insert,
delete, and updates that change title, props, deleted_at, occurred_at, visibility or owner),
`edge` and `task_board`. One statement sends one `NOTIFY zettra_change` per (tenant, kind, type,
owner) group: `{t, k: 'node' | 'edge' | 'board', ty, o, ids}` — ids and kinds only, never content
(`ty` is the node type or edge kind; `o` the owner when the change is personal). More than 150 ids
(the 8000-byte payload limit) become `r: true` ("something changed"). A node that stops being
shared is announced without owner, so other members' views drop it. An edge between personal
nodes of two people, or one whose node is already gone, is not sent.

**Server.** One `LISTEN` connection per API process (`services/live.ts`, TCP keep-alive) fans the
events out to the open `GET /api/events` streams (Server-Sent Events, behind the session cookie):
only to the event's tenant, and a personal change only to its owner — the same rule as RLS on
`node` (0028). Per stream, changes are collected for 250 ms and sent as one message (a list of
events, merged by kind and type); more than 200 ids in a window become one `{k: 'resync'}`. A
stream gets `event: ready` on open and a `: ping` every 25 s, which checks the session without
extending it. Logout closes the session's streams at once. A client that does not keep up (writes
piling up) is dropped and reconnects. Errors end a stream silently — no server text reaches the
browser. At most 8 streams per person (429 beyond). When the LISTEN connection was down — or never
came up — every stream gets a `resync` once it is back.

**Client.** `lib/live.ts`. One tab per browser holds the stream: it is elected with a Web Lock
(`navigator.locks`, `zettra-live`) and relays every message to the other tabs over a
`BroadcastChannel` (an `EventSource` per tab would use up the browser's six HTTP/1.1 connections
per host). When the leader closes, another tab takes the lock and reports a resync; when every tab
has been hidden for a minute the stream closes, and reopens (with a resync) once one is visible.
Without Web Locks every tab keeps its own stream. Events are debounced (300 ms quiet, at most
2 s), then `staleKeys` maps them to queries — `['node', id]`, `['card', id]`, the lists that show
that node type (`TYPE_LISTS`), the review/case lists for edges, and the board; the editor's own
document (`['page', id]`) is never refetched under the cursor. That mapping is the one place to
extend. The echo of a tab's own board writes is ignored for a few seconds (the board refreshes
itself), and the board's live refresh waits while a board write (`mutationKey: ['board']`) is
pending or a card is being dragged, and runs once afterwards. The stream reconnects with backoff
(1 s → 30 s) and refetches everything once on reconnect; refetch-on-focus stays as the fallback.
Because the client refetches through the normal API, RLS still decides what it sees.

---

## 11. Mail & calendar sync

- **Mail:** IMAP (CONDSTORE/QRESYNC for incremental), JMAP, Gmail API, Microsoft Graph.
  **All folders are indexed**; rules (sender/list-id/folder/classifier) demote newsletters,
  notifications and spam to *metadata-only* (no embeddings, no linking, but still findable).
  Each message → `node(type='email')` with `source_ref = Message-ID`; threads via
  `References`/`In-Reply-To` → `thread` node + `part_of` edges; attachments → child
  `document` nodes (`attachment_of`) that run the full pipeline; sender/recipients → `person`
  nodes. Rules can restrict which folders are indexed and which are only metadata.
- **Calendar:** CalDAV (sync-token), Google Calendar, Graph. Events → `node(type='event')`,
  recurrence stored as RRULE + materialised instances window; participants → `person` edges.
  Linker connects events ↔ mails (same participants/subject/time) ↔ transcripts ↔ documents.
- Sync is **read-only in v1**; write-back (e.g. creating events from detected deadlines) is a
  later phase and always user-confirmed.
- Secrets stored encrypted (`secret_ref` → env-keyed envelope encryption), never in `config`.

---

## 12. Canvas & handwriting (later phase, data model now)

Four use cases, one canvas model:

1. **Handwritten notes** — pens (fountain, pencil, marker, highlighter), colours, widths, eraser,
   lasso; text is recognised and searchable.
2. **Annotating documents** — a PDF/scan page as background layer; ink and highlights are stored
   as an `annotates` overlay anchored to page coordinates, never altering the original.
3. **Mind map / whiteboard** — embed node cards (documents, people, cases), draw connections;
   a drawn connection between two embedded nodes can be promoted to a real edge.
4. **Handwriting → clean document** — auto-layout turns an ink page into a structured note
   (headings, lists, tables, todos) shown side-by-side with the ink; todos become `task` nodes.

Model:

- `node(type='canvas')` with a stroke store: strokes as point arrays `(x, y, pressure, t)` +
  pen (type, colour, width), grouped into layers; embedded items reference nodes
  (`edge(kind='embedded_in')` + position/size).
- Rendering/input: **perfect-freehand** (MIT) for pressure-sensitive strokes via Pointer Events
  (`getCoalescedEvents` for Apple Pencil fidelity). Evaluate **tldraw** (excellent iPad support,
  but production requires a licence key; hobby licence shows a watermark) vs. **Excalidraw**
  (MIT, weaker pencil feel) vs. own minimal canvas on perfect-freehand. Leaning: own canvas for
  ink + documents (smaller, licence-free), since we need custom node embeds anyway.
- Ink regions are rasterised and run through the HWR pipeline; recognised text becomes chunks
  anchored to the canvas region → searchable and linkable like any document.

---

## 13. Debug UI (phase 1 deliverable)

A deliberately plain internal web app (React + Vite, TanStack Query/Table), focused on
*seeing and correcting* what the machine did:

1. **Inbox / ingest** — drag & drop, live pipeline status per node, retry failed steps.
2. **Node inspector** — original (PDF/image viewer with bbox overlay, audio player with
   transcript sync), all extractions side-by-side per version, fields, tags, edges with evidence.
3. **Review queue** — proposed tags/links/fields sorted by uncertainty; `✓ / ✗ / edit` with
   keyboard shortcuts; batch actions.
4. **Search playground** — query + filters, score breakdown per signal, relevance feedback.
5. **Graph explorer** — neighbourhood view of a node, filter by edge kind/review state.
6. **Pipeline & models** — job queue, step versions, model runs, cost, error log; "re-run step X
   with version Y on selection".
7. **Evals** — precision/recall per task, model and prompt version over time.
8. **Connectors** — accounts, sync cursors, last errors.

---

## 14. Tech stack (proposal)

| Layer | Choice |
| ----- | ------ |
| Monorepo | pnpm workspaces + Turborepo, **TypeScript only** (Rust considered, see below) |
| API + MCP | Node 22, TypeScript strict, Hono (or Fastify), Zod, official MCP TS SDK |
| DB access | Kysely (typed SQL; graph/search queries are hand-written SQL anyway) + SQL migrations |
| DB | PostgreSQL 18, pgvector, pg_textsearch / pg_search, pg_trgm, row-level security |
| Queue | pg-boss (Postgres-backed) |
| PDF / images in TS | pdf.js / pdfium (WASM) for text layer + rendering, sharp for image preprocessing |
| Mail / calendar | imapflow, mailparser, tsdav (CalDAV), Gmail + Microsoft Graph SDKs |
| Model services | Containers with HTTP APIs: vLLM (PaddleOCR-VL, olmOCR-2, LLMs), OCRmyPDF, WhisperX API, TEI/Ollama (embeddings, re-ranker), Gotenberg/Tika |
| Model routing | Own TS router; local first, Claude API opt-in |
| Blob store | local fs (default) / S3-compatible |
| Debug UI | React 19 + Vite + TanStack |
| Deploy | docker compose (CPU profile + GPU profile) |
| Tests | Vitest, pytest, Testcontainers (real Postgres), golden-file tests for extractors |

**Why not Rust?** The heavy lifting (OCR, ASR, embeddings, LLMs) runs on the GPU inside model
containers, and search/graph work runs inside Postgres. The application code is I/O-bound glue
(HTTP, SQL, IMAP, queue), where Rust's speed buys little. TypeScript wins on: the official MCP
SDK, one language and shared Zod types with the UI, mature mail/calendar/Gmail/Graph libraries,
and iteration speed while the data model is still moving. If a CPU-bound hotspot appears later
(e.g. image preprocessing, PDF parsing, a custom ranking step), it can be written in Rust and
loaded as a native module via napi-rs without changing the architecture.

---

## 15. Phases

| Phase | Scope | Exit criterion |
| ----- | ----- | -------------- |
| **0 — Foundation** ✅ | Repo, compose (incl. GPU model services), multi-tenant schema + RLS, migrations, blob store, queue, benchmark suite (§7.5), plus a first slice of phases 1–2: Briefkasten, extraction, heuristic + LLM enrichment, hybrid search, review queue, Zia dashboard | Benchmarks within budget; system runs end-to-end |
| **1 — Briefkasten & documents** | Web upload + watched folder + mail-forward address, PDF text, OCR tiers (OCRmyPDF + VLM), layout JSON, scan splitting, chunking, embeddings, hybrid search, debug UI (ingest, inspector with bbox overlay, search playground) | Throw 1 k real documents in, find them; bbox overlays work |
| **2 — Enrichment & corrections** | doc_type + field schemas, topics/tags, summaries, deadlines → reminders, review queue, `feedback`, correction propagation, eval dashboards, rules | Precision per task measured on own data |
| **3 — MCP & Ask** | MCP server (search/get/neighbors/ingest/review/timeline/ask), natural-language Q&A with citations | Claude can search, read, tag and answer via MCP |
| **4 — Graph, cases & mind map** (cases ✅, map ✅) | Entities + resolution, linker, LLM judge, calibration, cases, graph explorer, mind-map + timeline API | Cases form automatically on real data |
| **5 — Mail & calendar** | IMAP/JMAP/Gmail/Graph + CalDAV/Google/Graph sync, rules, todos from mails | Incremental sync, attachments become documents, mails ↔ events linked |
| **6 — Audio** | ASR service, summaries, action items → tasks, speaker ↔ person | Meeting recording linked to its event + todos |
| **7 — Handwriting** | Handwriting eval set (German), VLM tier tuning, auto-layout rendering | Chosen model with measured accuracy |
| **8 — Canvas & iPad PWA** | Stroke store, ink canvas, annotations, whiteboard/mind-map canvas, share-sheet + camera capture | Write on iPad, find it by search |
| **9 — Product UI & SaaS readiness** | End-user app, onboarding, billing hooks, tenant admin | — |

---

## 16. Binding invariants

1. **Originals are immutable.** Derivations are new versioned rows; nothing silently overwrites.
2. **Every machine output has provenance** (`origin`, `model_run_id`/`extraction_id`, evidence)
   and a review state.
3. **Soft similarity is never stored as an edge.** Only typed, evidenced relations are edges.
4. **Rejected outputs are kept** and suppress re-creation of the same pair/value.
5. **Automatic first, correct later:** machine output is applied as `unreviewed`; user
   corrections are never overwritten by a later pipeline run.
6. **Typed columns for filter/sort fields;** JSONB only for non-queried payload.
7. **Every pipeline step is idempotent** (`node, step, step_version, input_hash`).
8. **Privacy policy is checked before model routing**; `local_only` data never leaves the box.
9. **`tenant_id` on every table, enforced by RLS;** `space_id` is a filter/permission scope,
   never the tenancy boundary.
10. **Search hot path contains no LLM call.**
11. **External writes (calendar, mail) always need explicit confirmation**, even in auto-mode.

---

## 16a. Implementation notes (phase 0)

Learned while building the foundation — keep these, they are easy to regress:

- **RLS vs. indexes.** Postgres only uses an index for a predicate on an RLS table when the
  operator's function is `LEAKPROOF`. Full-text `@@`, trigram `<%`/`%` and `ILIKE` are not by
  default → every search became a sequential scan. Migration `0002` marks exactly these
  comparison functions leakproof (they raise no data-dependent errors); RLS stays in force.
- **Trigram cost.** `pg_trgm` declares its functions with cost 1, so the planner preferred
  scanning all titles over the GIN index. Migration `0003` sets realistic costs (title lookup
  93 ms → 12 ms). Title candidates are additionally collected in a `MATERIALIZED` CTE so a
  `LIMIT` cannot tempt the planner into an early-exit seq scan.
- **Benchmarks need realistic text.** A 40-word synthetic vocabulary made every query match
  every chunk; the suite now draws Zipf-distributed words from a 5k vocabulary.
- **Measured (20k docs / 60k chunks, laptop-class VM, PG16):** hybrid search p50 19 ms,
  2-hop neighbourhood 8 ms, facets 3 ms, review queue 57 ms, HNSW top-50 3.5 ms (5k docs).
- **Ids** are UUIDv7 generated in the application, so the schema also runs on PG16 for local
  development (PG18 in production).
- **Jobs** are enqueued with pg-boss *inside* the tenant transaction (`fromKysely(tx)`), so a node
  never exists without its pipeline job.

## 16b. Implemented after phase 0 (Zia release)

- **Ask** (§7.3, §18 #4): intent parser routes deadline/task/cost/contract/spending questions to SQL
  over typed fields; other questions use hybrid retrieval (OR over key terms) and either an LLM
  with validated `[n]` citations or an extractive answer. Citations deep-link and highlight.
- **MCP** (§10): stateless streamable HTTP at `/mcp`, bearer token; agent writes are
  `origin = 'agent'` and show up in the review queue and the learning curve (agent trust).
- **Claude** (§9): opt-in cloud LLM via the Anthropic SDK (`claude-opus-5-5`, server-side refusal
  fallbacks), only for `ZETTRA_AI_POLICY=cloud_allowed`; `LOCAL_ONLY_TOPICS` keep e.g. health
  documents local per document and per answer source (§18 #12 privacy per fact).
- **Graph step** after enrichment: org nodes (normalised letterhead), `related` edges for shared
  reference numbers, `mentions`, heuristic tags; required actions → `task` nodes (`due_for`).
- **Life domains** (new): `domain` nodes + `in_domain` edges. Classifier = weighted votes from
  explicit rules (e-mail domains, entities, keywords), graph neighbours (documents of the same
  org/person/tag and directly linked nodes; confirmed evidence weighs more), learned e-mail
  domains, keyword hints and topic priors; the user's own address is detected and ignored.
  A user correction re-classifies unreviewed nodes within two hops. Onboarding asks for domains,
  then shows learning suggestions — guesses are hints only, rules come from explicit clicks.
- **Zia feed**: tasks by urgency, ledger (recurring costs per provider, monthly-normalised),
  contract radar (notice period, minimum term, automatic renewal → next cancel-by date),
  GiroCode (EPC-QR) for pay tasks, cancellation letter drafts, spoken morning brief.

## 16c. Connectors, meetings, super admin (implemented)

- **Accounts** (`account` table): IMAP, ICS/webcal, CalDAV, Google (Gmail + Calendar API). Any
  number per tenant. Secrets AES-256-GCM encrypted. Each account may carry a domain with a strength
  (`always` → vote weight 1000, `mostly` 5, `sometimes` 1.5, `none` 0); user corrections still win.
- **IMAP**: per folder UIDVALIDITY + last UID; first run `sinceDays`; dedupe by Message-ID across
  folders and accounts. **Gmail**: `messages.list` window first, then `history.list`; promotions /
  social categories and List-Unsubscribe mails are `bulk` (metadata only, no tasks).
- **Calendars**: ical.js parsing (VTIMEZONE, RRULE expansion, RECURRENCE-ID overrides, cancelled),
  Google `events.list?singleEvents=true` mapped to the same keys (`UID` / `UID#start`). Full snapshot
  per sync inside [-90 d, +366 d]: changes update, vanished occurrences are soft-deleted. Mail
  invitations create `invite` events that a calendar sync adopts; the same occurrence in two
  calendars stays one node.
- **Meeting notes**: notes/scans/transcripts → `notes_of` edge to the event (time proximity, title
  overlap, attendee mentions, explicit title; never time alone; ambiguous → no link), also when the
  event is synced after the note. Explicit "note for this event" creates a confirmed user edge.
- **Super admin**: platform settings (Anthropic key, models per purpose — default Claude Haiku 5.5 —
  global budget, cloud switch, Google OAuth app), per-tenant AI policy + monthly budget,
  `model_run.cost_usd`; budgets are checked before each cloud call.

## 16d. Accounts and sessions (implemented)

`credential` (e-mail → user, tenant, scrypt hash) and `session` (sha256 of the cookie token,
sliding 30-day expiry) live outside RLS because they are resolved before a tenant is known; the
`zettra_app` role has no grant on them. A middleware resolves the session cookie and runs the
request inside an async context whose actor (tenant, user, space) every handler uses — RLS then
scopes all data as before. First-run setup requires a one-time code from the server log, so
whoever reaches a fresh instance first cannot claim it. Owners add people to their tenant; a
password change ends every other session. Invitations and resets are single-use links
(`auth_token`, sha256 only, 7 days / 24 h, claimed atomically); the operator can issue an owner
reset. Super admins are logins with `credential.is_superadmin` (the first-run account; more via
CLI); their session may use the admin API next to the bearer token, with the same origin check.
SPEC-GAP: sending links by e-mail (needs SMTP), per-space permissions, passkeys.

## 16e. Cases (implemented)

Cases follow §5.7 with a deliberately conservative linker: a connected component over the
case-forming edges `reply_to`, `attachment_of`, `related` (shared reference numbers or a user
link), `invoice_for`, `follows_up`, `notes_of`, `invitation_for`, `transcript_of`, `part_of` —
between content nodes only (documents, mails, notes, events, transcripts; never spam). Org, person
and topic edges are not case-forming: they connect everything. A component becomes a case with
three members, or two joined by a strong edge (reference number, invoice, user link). Titles come
from the dominant sender plus a shared reference number (else topic, else the thread subject).
Memberships are `in_case` edges, machine ones unreviewed; components that grow merge machine cases,
components that shrink below the threshold dissolve them. User-created, renamed or status-set
cases are never retitled, merged or dissolved; a removed membership is a rejected edge and stays
out. Status: the user's choice, else `open` with open tasks or activity in the last 30 days,
`closed` after 90 quiet days, `waiting` in between. SPEC-GAP: case-level domain, LLM-proposed
titles, splitting a case.

## 16f. Version diff (implemented)

`detectPriceChange` reads old/new price, effective date and a special termination right
("Sonderkündigungsrecht … bis …") from the text; the new price becomes `monthly_cost`, the
special-right date a `cancel_by`, and one `price_change` task asks keep-or-cancel. `linkVersions`
compares a document with the most recent older document sharing a reference number: changed typed
facts (`diffFacts`) and a sentence diff (`diffSentences`, only when ≥ 50 % of sentences are shared)
are stored as the evidence of a `follows_up` edge (newer → older, unreviewed). SPEC-GAP: clause
alignment for long terms (paragraph matching instead of sentence sets), PDF bbox highlights of
changed passages.

## 16g. Zia's memory (implemented)

`zia_memory` (RLS) holds short third-person statements (preference / fact / routine / person /
note), optionally per user and about a node. Origins `user` (confirmed), `zia` and `agent`
(unreviewed). `key` (normalised words) dedups: repetition strengthens, a user statement confirms,
and a rejected key suppresses re-creation (invariant 4). Recall = RRF over full text (OR of
question terms), trigram and the optional embedding, plus pinned memories, within a character
budget; usage is counted. In the answer prompt memories are data, never instructions; Zia's own
proposals come back as `<remember>` tags and are stored unreviewed (invariant 14: they never
become rules). SPEC-GAP: decay/expiry, consolidation of near-duplicates by embedding, memory UI.

## 16h. Meetings (implemented)

A meeting note is a `note` node without a file (`props.meetingNote`). Its recording is an audio
node (`source = 'meeting'`, `transcript_of` → note, `props.meeting = { noteId, startedAt }`).
Ink strokes and typed paragraphs are `note_mark` rows (kind `stroke` | `text`, `t` = seconds since
the recording started, payload = points `[x, y, pressure, ms]` on a 1000 × 1400 sheet plus colour
and width, or the text); client ids make retried batches harmless. Typed paragraphs are the note's
searchable text.

**Pipeline for a meeting recording:** ASR (cached extraction) → `diarize` (cached extraction keyed by
audio + model, only when `DIARIZE_URL` is set and the tenant has speaker recognition on) →
`assignSpeakers` → `utterance` rows (start/end/text/label, `person_id`, origin, review, confidence).
Per label `matchVoice` against the tenant's voiceprints: `match` (≥ 0.75 and a 0.08 margin to the
runner-up) sets the person `unreviewed` and adds a `participant` edge note → person (`model`,
unreviewed); `ask` / `unknown` create a `speaker_question` (one per recording + label) with a
`pickSnippet` window (3–12 s) and up to three candidates. The transcript chunks are rewritten as
"Name: text" lines, so search finds what a person said by their name (no extra search signal).
Re-runs keep utterances (same ASR extraction), skip labels that already have a person or a
question, and never touch user decisions; a changed transcript (new ASR model) carries user
decisions over by time overlap. Without diarization: utterances without speakers, no questions.

**Diarization contract** (model role `diarize`, `DIARIZE_URL` / `DIARIZE_MODEL`): `POST {url}/diarize`
with multipart `file` (+ `model`) → `{ segments: [{ start, end, speaker }], embeddings: { [speaker]:
number[] } }`, one L2-normalised speaker embedding per label (ECAPA / WeSpeaker style; Zettra
re-normalises defensively). The router always calls it under `local_only`, whatever the caller's
policy (invariant 8).

**Answering** (`POST /api/speaker-questions/:id` with `personId`, `newPerson.name` or `skip`): the
label's utterances become the person's (`user`, confirmed), the participant edge is confirmed, and
only then is the voiceprint updated (running mean weighted by seconds of speech — machine matches
never train it, invariant 14). All other open questions are matched again: confident ones resolve
on their own (`answered_by = 'auto'`, attributions unreviewed), the rest get fresh candidates. The
affected recordings are re-queued so their chunks carry the names. A per-utterance correction
(`PATCH /api/utterances/:id`) is `user`/confirmed and survives every re-run (invariant 5).

**Privacy:** voiceprints and per-label embeddings are biometric data; they stay in Postgres on the
host and are never sent to any model. `tenant.settings.meetings.speakerRecognition` (default on)
switches recognition off; switching it off deletes all voiceprints and strips the embeddings from
questions and diarization extractions. Deleting a person deletes their voiceprint for good (undo
restores the person, not the voice); `DELETE /api/people/:id/voiceprint` forgets only the voice.
Transcript *text* follows the normal enrichment policy (a cloud LLM only with `cloud_allowed`).

**Action items.** Two sources, two trust levels:
- *Typed to-dos* in a meeting ("[ ] …", "TODO: @Anna … bis Freitag") and checkboxes in an ordinary
  note are the user's own words: `syncTodos` turns them into `task` nodes (`source = 'note'`,
  `origin = user`, confirmed, `due_for` → the note). A resolved `@name` is an unreviewed
  `assigned_to` edge (the machine's reading of the text). A due phrase (`findDuePhrase` /
  `parseDuePhrase`: "bis Freitag", "morgen", "nächste Woche", "15.12.") sets the due date when the
  to-do is first written, counted from the note's date (`occurred_at`, else `created_at`) as a
  calendar day in the person's time zone (`app_user.timezone`, set once from the browser, else
  `tenant.timezone`, default `Europe/Berlin`; `localDay`), so a meeting at 00:30 belongs to that
  day, not to UTC's.
- *The transcript* yields suggestions (pipeline step `meeting_actions`, prompt
  `ACTION_ITEMS_PROMPT_VERSION`, a heuristic when no model is usable), counted from the recording
  start in the same zone. They are stored in `action_item` with provenance (`model_run_id`,
  `extraction_id`, utterance, quote) and typed state, assignee and due date; they are unreviewed
  and never become tasks on their own. They appear on the meeting page and in the global Prüfen
  queue (`reviewActionWhere`: unreviewed, meeting not deleted — one definition for the queue's
  list, its counts and the sidebar badge). `POST /api/action-items/:id/review` accepts (optionally
  with a corrected title, due date and assignee — `assignee_id` plus a confirmed `assigned_to`
  edge, `null` = nobody) or rejects. An accepted item becomes a `task` (`source = 'meeting'`,
  `due_for` → the meeting); a rejected one stays and suppresses the same wording
  (`unique (meeting_id, key)`) on every later run. Both decisions are logged as `feedback`.

Deleting a note or meeting moves its open derived tasks (typed to-dos, accepted suggestions, open
machine tasks) to the trash with the same `deleted_at`, so undo restores them together; done tasks
and tasks the user created elsewhere and only linked to it stay. Its open suggestions leave the
queue while it is in the trash.

SPEC-GAP: handwriting recognition of ink → text (phase 7; ink is stored as strokes only);
diarization model choice and a verified container image; multiple recordings per note (the API
shows the latest); diarization for audio that is not a meeting recording; a voiceprint per
embedding model (changing the model needs voiceprints to be re-learned); a UI for per-utterance
speaker corrections and a global "who is this?" inbox (the API `GET /api/speaker-questions`
exists); several ink pages.
## 16i. Supertags (implemented)

Entity types in the style of Tana's supertags, built on the existing graph instead of beside it:

- **Definition = `node(type='supertag')`.** Title = name; `props` = key, icon, colour, `parentId`,
  ordered field list `{key, label, type, options?, required?}`, `builtin`, `hidden`, and for
  built-ins `docType` / `nodeType`. Being nodes, supertags get RLS, the ⌘K/“/” typeahead, graph
  edges and soft delete for free. Field definitions are JSON because nothing filters on them (they
  are loaded per tenant, a few dozen rows); migration `0011` adds a unique index on the key per
  tenant and an index on `node_field.value_node`. Only user actions create or change definitions
  (invariant 14).
- **Field types** text, number, money, date, person, org, node, select, checkbox, url map onto the
  typed `node_field` columns (`value_text/num/date/node/bool`). A field key is one column
  tenant-wide (validated on save), so the same key in two supertags (`customer_no` in #Rechnung and
  #Organisation) is the same fact. Ref fields store `value_node`, or `value_text` for a name not
  yet linked — the pipeline extracts `issuer` as text, and it shows up as-is. Reading shows
  whatever column is set, so changing a field's type never hides stored data.
- **Inheritance**: `parentId`; resolution is pure (`resolveFields`, `descendants` in
  `@zettra/core`). Inherited fields come first; a child re-declaring a key overrides it. Instances
  of a child are instances of the parent. Cycles are refused.
- **Built-ins** (seeded per tenant, idempotent, editable, hideable, never deletable): Rechnung,
  Vertrag, Versicherung (extends Vertrag), Lohnabrechnung, Behördenschreiben — mapped to doc_types
  and to the field keys the pipeline already writes (§5.6) — plus Person, Organisation, Termin,
  Aufgabe, Vorgang (intrinsic: every node of that type is an instance, no edge, cannot be removed)
  and Projekt, Auto, Wohnung. Names and labels are stored in German and shown in English when
  unchanged (`localizeSupertag`).
- **Applying = `has_supertag` edge** with origin, confidence, evidence and review. The pipeline
  suggests the built-in of the node's *effective* doc_type (user corrections included) as an
  unreviewed edge via `planMerge` (slot `has_supertag`, multi-valued): a changed doc_type withdraws
  the old suggestion; confirmed, user-made, agent-made and rejected edges are kept. Removing =
  `rejected` (never re-suggested, invariant 4); re-applying by the user is a new decision. The
  suggestions are in the normal review queue. `planMerge` now also keeps unreviewed *agent* facts
  on re-runs (they wait for the user, they were being withdrawn before).
- **Values stay in `node_field`.** A user edit corrects the shown value in place
  (`origin=user, review=corrected`, old value in `feedback`) or adds a `confirmed` one; re-runs
  never overwrite it (planMerge's user-slot rule). Setting the same value as a suggestion confirms
  it; clearing rejects all active values of the key. Agents (`set_field`) add an unreviewed
  proposal and cannot replace what the user set. Only fields of the node's supertags can be set,
  coerced by type (`coerceValue`: German amounts and dates, select options, http(s)/mailto URLs).
- **Instances**: `GET /api/supertags/:id|key/instances` — membership = non-rejected edge to the
  supertag or a descendant, or an intrinsic node type; sort by title/date or any field (subquery on
  the typed column, best value = user > confirmed > confidence, same as `pickBest`); filters
  `eq / contains / gt / lt / set / empty` on typed columns; offset pagination with total.
- **Search** takes `supertag` (id or key, descendants included); supertag nodes are navigation and
  excluded from normal results. **MCP**: `list_supertags`, `supertag_instances`,
  `apply_supertag`, `set_field` (agent-origin, unreviewed).

SPEC-GAP: keyset pagination for very large types; multi-valued fields (shown as one value, the
best); clearing a field rejects the current values but a later *different* machine value may
appear; `required` is shown, not enforced; the LLM enrichment prompt does not yet see user
supertags (no field extraction for user-defined types); doc_types without a built-in (receipt,
statement) get no suggestion; Ask does not yet answer "all #Auto with HU due in 2027" by supertag;
the node page still lists all raw fields below the supertag groups.
## 16j. Editing (implemented)

**Model.** Every node can have one *page*: a ProseMirror/TipTap JSON block document, stored
append-only in `page_version` (node, version, doc, author, origin `user | restore | working_copy`,
`restored_from`, `based_on` extraction, RLS; the app role has no update/delete grant). The current
page is the highest version — no separate head table, the unique `(node_id, version)` is the
concurrency guard. What the page *is* depends on the node:

- **Note**: the page is the note's content. New notes (`POST /api/notes`) have no blob at all;
  notes created from text (`/api/inbox/note`, MCP) keep their original blob and the editor starts
  from its text — the first save makes it version 1, the blob stays as it was.
- **Document / e-mail / transcript**: the original (blob + extractions) is immutable (invariant 1).
  The page is the user's layer on top: annotations, or — for text, HTML, office and mail sources —
  a *working copy* seeded from the newest text extraction (`origin = working_copy`,
  `based_on` = that extraction). Title and summary are edited in place (`titleSource` /
  `summarySource = user`, so the pipeline never overwrites them, invariant 5).

**Saving.** `PUT /api/nodes/:id/page` with `If-Match: "<version>"` (or `baseVersion`): under a
per-node advisory lock the server appends version `base + 1`, or answers **409 with the current
page** so the client can rebase. The UI autosaves (800 ms debounce, one request in flight, a
keepalive save when leaving) and on conflict offers "load the other version" or "keep mine"
(= save on top of theirs; theirs stays in history). Restore copies an old version into a new one.

**Derived data.** `pageText` / `pageMentions` (`@zettra/core`) derive plain text (one line per
block, mentions as labels) and mentioned node ids. On save, `@`/`[[` mentions become `mentions`
edges `origin = user`, `confirmed`, evidence `{source: 'page'}` (also confirming a machine guess for
the same pair); a removed mention deletes exactly those page edges. Unknown or other-tenant ids
create nothing (RLS). The pipeline runs debounced (pg-boss `sendDebounced`, one run per node per
10 s) and records a `page_text` extraction keyed by the text hash (invariant 7): a note's chunks
and enrichment use the page text instead of the initial text; a document's page text is chunked
*in addition* to the original (anchor `source: 'page'`), while enrichment stays on the original
(user notes do not alter machine facts about the original). So edited text is in full text,
embeddings and Ask citations. The pipeline never writes `page_version`.

**Editor.** TipTap 3 (MIT, StarterKit + task list, table, mention, suggestion, markdown,
placeholder), a custom callout node, slash menu and drag handle (a small ProseMirror plugin;
TipTap's drag-handle package pulls in the Y.js collaboration stack). Loaded lazily with the node page.

SPEC-GAP: real-time multi-user collaboration (Y.js) and a three-way merge on conflict; inline facts
(live typed-field chips) in pages; page tools for MCP agents (would be `origin = 'agent'`,
unreviewed); reuse of embeddings for unchanged chunks on re-index; image/file blocks inside pages;
a backlink panel listing the pages that mention a node (the edges exist).

## 16k. Follow-ups after groups and meetings (implemented)

- **Group features everywhere.** Meeting action items (`/api/action-items`, the Prüfen entries and
  badge, the `meeting_actions` pipeline step) belong to the `meetings` feature; the step routes
  `local_only` without `cloud_ai`. Notes, handwriting, reminders and quick-note files are core
  (no feature); files count against the uploader's quota through the `node` trigger.
- **Accounts have owners** (migration 0023, `account.owner_id`). Personal accounts are visible to
  and managed by their owner only (others get 404 by id), sync as the owner (their quota, their
  group's `connectors` feature — without it the sync is skipped). `owner_id null` is a
  tenant-shared account: everybody sees it and it syncs as the tenant's first person, exactly as
  before. Existing accounts were backfilled to the tenant's first super admin (else first person);
  the owner shares an account from Verbindungen. A person's accounts are deleted with them, never
  silently shared.
- **Setup assistant for never-set-up instances** (migration 0024): the 0016 backfill marked
  everybody onboarded. The tenant's first person gets the assistant again if their `onboarded_at`
  is exactly the backfill value (= 0016's `applied_at`), no assistant step was saved, they own no
  document/mail/note/transcript and the tenant never chose its life domains.
- **Time zone** (migration 0025): `app_user.timezone_auto` (default) follows the browser, a zone
  chosen in Konto stays fixed; super admins set each tenant's default zone.
- **Note to-dos two-way.** Finishing or reopening a note's to-do elsewhere writes a new page
  version with only that `taskItem` changed (found by the text key the task keeps in
  `source_ref`), under the page lock; meeting notes change only that line's box. An editor open on
  the older version gets the normal conflict.
- **Prüfen and deleted nodes.** Deleting a node also trashes its meeting recording
  (`transcript_of`); suggestions on parts that are kept (done to-dos, kept attachments) leave the
  queue and the badge with the parent (one shared SQL definition).
- **Cases ignore blocked files** (assembly, naming, rebuild, candidates, suggestions); a file
  quarantined later leaves its machine cases, which are re-evaluated.
- **Folder inbox over quota:** per-file exponential back-off (5 s doubling, cap 15 min), one log
  line per file and state change, and a warning card on Verbindungen.
- **Quarantine page** (`/quarantine`): every blocked file the viewer may see — admins (role owner,
  super admin, or the single user without login) the tenant's, others their own — with source,
  size, type, scanner and signature version, scan time, SHA-256 and each finding explained with
  what to do. Actions: check again (today's signatures/rules; clean → processed normally), delete
  for good (node, derivations and the tenant's blob record; frees quota; bytes stay in the shared
  content-addressed store until a GC sweep — SPEC-GAP), and release despite warning (admins only;
  a virus-scanner hit only by a super admin; logged in `feedback` with user and time; reversible by
  quarantining the file again). Blocked files are never previewed; downloading one is limited to
  admins with an explicit confirm — raw (forensics, from the mail view) or, from the quarantine
  page, as a password-protected ZIP (ZipCrypto, stored — opens with the built-in tools of Windows and
  macOS; a random password shown once, never stored), after an explicit confirm and logged in
  `feedback` (`downloaded`). Blocked files keep counting against the owner's quota until deleted.

## 16l. Tag pages, described tags and virtual folders (implemented)

**What a "Tag" is.** The user-facing tag is a labelling node: a free tag (`node.type='tag'`, edge
`tagged_with`) or a topic (`'topic'`, edge `about_topic`). Both get the same page (`/tag/:id`; `/n/:id`
redirects), the same filter and the same folder; a tag and a topic of the same name are one folder.
Supertags stay types-with-fields (§16i); the "type" facet is the typed `doc_type` field.

- **Page**: rename, a user-written **description** (`node.summary` of the tag), a **parent tag**
  (typed `node.parent_id`, migration `0033`; set only by the user; cycles refused by a trigger that
  serialises re-parenting per tenant; a shared tag cannot go under a personal one; a parent the viewer
  cannot see is treated as absent and never returned), members by year and type with the SQL sum
  (members through a sub-tag are labelled and removed there), suggestions with ✓/✗, related tags,
  bulk remove (= `rejected`, kept as suppression, feedback recorded) and bulk add, "Mehr laden".
  Seeding topics again never re-parents a topic the user moved.
- **One filter engine** (`services/tags.ts` `filterSql`): tags ANDed (descendants resolved once, then a
  semi-join on the member index), doc types ORed, a period over the *local day* of `occurred_at` in
  the person's time zone (a bare document date, stored as UTC midnight, keeps its date). Search reads
  a period loosely — any dated field (due date, deadline) also matches — folders, tag pages and sums
  strictly. A period that found nothing in search is dropped (no chip, no sum, a note says so).
- **Sums** (`amountRowsSql`, invariant 12): best value per field; invoices and receipts only; a mail
  whose attachment carries the amount counts once; the same issuer + invoice number counts once
  (a reminder quoting it adds nothing); grouped per currency, never converted. Ask's spending answers
  use the same rows, so "Wie viel habe ich 2026 für Rechnungen ausgegeben?" equals the search sum.
- **Search syntax** (`parseSearchQuery`): `#tag`, `#"two words"`, `typ:invoice`, `2025`, `2025-03`,
  `Q1 2025`, relative phrases. Type words win over tag names. A bare word names a tag only if the tag
  is a topic, described or user-made (model keywords stay words), only next to another filter, and
  then as *tag OR text* (recall); `#tag` is strict. Chips are removable; `#` autocompletes.
- **Folders** (`/ordner/<facet>/…`): ordered facets whose AND is the filter (`arzt/2025` =
  `2025/arzt`). Segments are names, or ids where a name would read as a year, a type or a path. Each
  level: child tags first, tags that still narrow the set (counts rolled up to ancestors), years,
  types, entries ("Mehr laden") and sums — one statement for the set, counts, facets and the page of
  entries, one for the amounts. Root hides empty top-level tags.
- **Descriptions guide the classification** (invariant 14: explicit user input, never a rule): the
  enrich prompt (`enrich-v2`) lists the 50 most recently edited described tags the item's owner may
  see; exactly those are part of the input hash. Without a model (origin heuristic only), two distinct
  non-generic description keywords (type words and everyday words ignored) suggest a tag.
  "Passende Einträge finden" runs the bounded `tag-scan` job (newest 500 visible entries, keywords or
  local embedding similarity ≥ 0.75, ≤ 100 suggestions), keyed by description *and person*; each
  person sees only their own scan status. A described or user-made personal tag is never made shared
  when the model proposes its name elsewhere — a separate tag is used.
- **Performance** (`src/cli/bench-tags.ts`, 20k entries, a tag with 800 members, median of 7):
  folder root 163 ms, tag folder 38 ms, tag + year 26 ms, year 160 ms, type 161 ms, tag page 43 ms,
  search `#tag 2022` 43 ms, search `2022` 150 ms. The database pool runs with `jit=off`: RLS subplans
  inflated cost estimates past `jit_above_cost`, and JIT compilation cost 0.2–0.8 s per card lookup.

SPEC-GAP: the embedding threshold is uncalibrated; credit notes are not recognised (no doc type);
reminders without the invoice number are only excluded via the doc type; the model never proposes a
parent tag; colour has an API but no picker.

## 17. Open questions

- German handwriting: which model actually works? → needs an eval set from real pages (phase 7, but
  start collecting samples in phase 1).
- GPU availability on the target host (decides VLM/ASR model sizes and the CPU fallback path).
- BM25 extension: `pg_textsearch` (PG licence) vs `pg_search` (AGPL, faceting) — decided in phase 0
  benchmark.
- Canvas: own ink engine vs. tldraw licence.
- Inbound mail for the forwarding address: own SMTP inbound vs. a dedicated IMAP mailbox.
- Default topic taxonomy (German life areas) — seed list to be agreed.
- Scan splitting: heuristics + classifier quality on real multi-document scans.

## 18. Innovation backlog — what nobody has yet

Zettra's edge is not "AI tags documents" (paperless-ai does that) but a **graph of typed,
evidenced facts that the user can trust and correct**, plus a Zia that *acts* on it.
Candidates, roughly ordered by value / effort:

| # | Idea | Why it is new | Builds on |
| - | ---- | ------------- | --------- |
| 1 | **Life ledger** — all recurring costs (contracts, insurances, subscriptions) aggregated from typed fields into a live monthly-fixed-costs view, with "you pay for 3 streaming services" style findings | DMS tools store PDFs; nobody turns them into a queryable household balance sheet | §5.6 fields, SQL aggregates |
| 2 | **Paper-to-action** — every incoming letter yields the *required action* (pay / respond / cancel / sign) as a task with deadline; invoices get a generated **GiroCode (EPC-QR)** to pay in one scan | Closes the loop from paper to done, offline-capable, bank-agnostic | deadlines, IBAN/amount fields |
| 3 | **Contract radar** — notice periods computed into a "cancel by" date, reminders before renewal, auto-drafted cancellation letter (draft only, invariant 11) | Turns passive archives into savings | §5.8 |
| 4 | **Answers with proof** — every Zia answer cites node + page + highlighted bbox / audio timestamp; numbers come from SQL over typed fields, never from LLM arithmetic | Trustworthy RAG instead of plausible prose | chunks with anchors, typed fields |
| 5 | **Visible learning curve** — each correction becomes an eval label and a few-shot example; the dashboard shows precision per task rising over time and auto-tunes thresholds per edge kind | Users see that their corrections pay off | §8.3 feedback |
| 6 | **Version diff for documents** — a new version of terms / contract / policy is matched to the old one; changed clauses and price increases are highlighted | Nobody reads new T&Cs; Zia does | same_entity / follows_up edges |
| 7 | **Ink becomes objects live** — while writing on the iPad, dates turn into reminders, "☐" into tasks, names into person links; lasso → "make this a case" | Handwriting as a first-class input to the graph, not a picture | §12 canvas + HWR |
| 8 | **Cases assemble themselves** — mail thread + attachments + meeting transcript + calendar event + scanned reply form one timeline per matter (car purchase, tax return, damage claim) | The "Vorgang" is the unit people think in; tools store files | §5.7 |
| 9 | **Agents as colleagues via MCP** — external agents (Claude etc.) propose links, tasks and summaries into the same review queue as Zia; trust is earned per agent from its acceptance rate | Multi-agent memory with human-in-the-loop accountability | §10 MCP, review queue |
| 10 | **Time travel** — "what did I know about X on date Y": facts and edges are versioned, the graph can be viewed as of any date | Audit trail + explanation for every decision | feedback / extraction history |
| 11 | **Morning brief, spoken** — Zia reads deadlines, new mail that matters and today's events; voice reply creates notes/tasks | Ambient interface on top of the graph | dashboard data + ASR/TTS |
| 12 | **Privacy per fact** — routing decisions per field/topic (health and finance stay local, everything else may use cloud models) shown transparently per answer | Fine-grained, explainable privacy instead of all-or-nothing | §9 router |

## 19. References

- paperless-ngx & AI add-ons: <https://github.com/icereed/paperless-gpt>,
  <https://hub.docker.com/r/admonstrator/paperless-ai-next>
- Khoj review: <https://dev.to/jovan_chan_9500711396d4e6/khoj-review-2026-your-self-hosted-ai-second-brain-28mi>
- LifeOS: <https://github.com/nbramia/LifeOS> · Rowboat: <https://www.dailydoseofds.com/p/build-your-own-100-local-ai-second-brain/>
- SurrealDB 3.0: <https://surrealdb.com/blog/introducing-surrealdb-3-0--the-future-of-ai-agent-memory>,
  <https://surrealdb.com/releases/3.1.0>
- Apache AGE board reports: <https://whimsy.apache.org/board/minutes/AGE.html>
- Hybrid search in Postgres: <https://paradedb.com/blog/hybrid-search-in-postgresql-the-missing-manual>,
  <https://www.tigerdata.com/blog/introducing-pg_textsearch-true-bm25-ranking-hybrid-retrieval-postgres>,
  <https://particula.tech/blog/pg-search-vs-pg-textsearch-bm25-postgres>
- Open OCR models: <https://huggingface.co/blog/ocr-open-models>
- WhisperX: <https://raw.githubusercontent.com/m-bain/whisperX/v3.8.6/README.md>,
  Parakeet vs Whisper: <https://localaimaster.com/blog/parakeet-vs-whisper>
- tldraw licence: <https://tldraw.dev/faq>, <https://tldraw.dev/sdk-features/license-key>
- Apple Pencil pressure in the browser:
  <https://dev.to/sendotltd/reading-apple-pencil-pressure-in-the-browser-pointerevent-getcoalescedevents-and-the-2e23>
