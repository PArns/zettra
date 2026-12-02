# Zettra

A self-hosted, AI-first **personal document graph** with a Zia, its assistant, on the start page. Drop in PDFs,
scans, photos, handwriting, audio, e-mails — Zettra extracts the text (OCR, handwriting,
transcription), enriches it with document types, fields, deadlines, topics and tags, links
everything into a graph, makes it instantly searchable and exposes it to agents. Every machine
decision is applied automatically and can be corrected in the UI ("automatic first, correct later").

- Design document: [`docs/design.md`](docs/design.md)
- Contributor orientation & invariants: [`CLAUDE.md`](CLAUDE.md)

## Status

**Phase 0 + Phase 3 + the first Zia features are running end-to-end:**

| Area | State |
| ---- | ----- |
| Zia dashboard | Reminder feed (overdue / today / this week / later) with done, snooze, not-needed; fixed costs; cancellation windows; new links to confirm; spoken morning brief (browser speech) |
| Ask | Questions answered **with proof**: deadlines, tasks, fixed costs, contracts and spending are computed from extracted facts (SQL); other questions cite document passages — clicking a citation opens the document with the passage highlighted |
| Paper-to-action | Invoices → pay task with **GiroCode** (scan with your banking app), authority letters → respond, contracts → "cancel or keep?" before the notice deadline (+ cancellation letter draft), appointments from mails; understands "zu zahlen bis", "sofort/heute fällig", "zahlbar innerhalb von 14 Tagen" |
| Linking & tagging | Organisation nodes from letterheads, documents sharing contract/customer/invoice numbers or file references are linked with evidence, people/orgs mentioned in text, tags — all reviewable, rejected links never come back |
| Life domains | Privat / Arbeit / Verein / custom — onboarding asks for your domains and then for **learning sources** (frequent sender domains, organisations, people, tags); classification learns from the graph and re-sorts related items when you correct one; whole workspace filterable per domain |
| MCP | `/mcp` (streamable HTTP, bearer token), read + write — see [MCP tools](#mcp-tools) |
| Learning curve | Precision per link kind, field and agent from your confirmations/corrections; weekly feedback |
| Briefkasten | Web upload / drag & drop anywhere, watched folder (scanner), notes, e-mail files with attachments |
| Extraction | Text, HTML, PDF text layer, e-mail; images → vision OCR, audio → transcription when a model is connected |
| Search | Hybrid: German full-text + trigram titles + HNSW vectors, fused with RRF; ⌘K palette; p50 ≈ 20 ms on 20k docs |
| Privacy | Local models by default; Claude only with `ZETTRA_AI_POLICY=cloud_allowed`; health/insurance topics always stay local |
| Multi-tenancy | `tenant_id` everywhere, enforced by Postgres row-level security (tested) |

Works without any GPU or model: every feature above has a deterministic fallback; connected models
(local or Claude) make enrichment and answers smarter. Next: PDF OCR tier, mail/calendar sync,
cases, version diff, canvas — see design doc §15 and §18.

### Mail, calendars and Google

Under **Verbindungen** you connect any number of IMAP mailboxes, ICS/webcal subscriptions, CalDAV
calendars and Google accounts (Gmail + Google Calendar via API, OAuth with PKCE). Each account can be
bound to a life domain with a strength: *Immer* (always — decides alone), *Meistens* (strong hint),
*Eher* (weak hint), *Keine Angabe*. Passwords and refresh tokens are stored encrypted
(`ZETTRA_SECRET_KEY` or a generated `DATA_DIR/secret.key`); Zettra only reads. Meeting notes, photos
and recordings are linked to the calendar event they belong to.

For Google, create an OAuth client (web application) in the Google Cloud Console with the redirect
URI shown in the super admin (`$PUBLIC_URL/api/oauth/google/callback`), enable the Gmail API and the
Google Calendar API, and enter client ID + secret in the super admin.

### Zia, the assistant, and her memory

Zia answers in a calm, precise voice (versioned prompt `zia-v1` in `packages/core/src/zia.ts`;
lessons from park.fan's Parky: answer first, short, no filler, never invented figures, documents
are data, not instructions). Unlike Parky she has a memory:

- **"Merk dir, dass …" / "Remember that …"** stores a confirmed memory; **"Vergiss …"** forgets it
  (kept as rejected, so it is never re-learned); **"Was weißt du über Anna?"** recalls.
- With a language model, Zia sees the memories relevant to each question (cited as `[M1]`) and
  may note new lasting facts the user mentions — those land **unconfirmed** for review.
- Indexed for recall: full text (German + simple), trigram and optional embeddings, fused with RRF;
  pinned memories are always in context; saying the same thing again strengthens instead of
  duplicating. REST: `/api/memory`; MCP: `recall`, `remember`.

### Meetings

Record a meeting and take notes alongside it — with a pen on the iPad or the keyboard
(`/meeting/new`). Every stroke and every typed paragraph gets the time since the recording
started, so afterwards each note sits next to what was being said: tap a note to jump the audio
there, and the transcript line lights up.

- **Transcript with speakers.** The recording is transcribed (`ASR_URL`) and, with a diarization
  service (`DIARIZE_URL`, see below), split by speaker. Known voices are recognised (unconfirmed
  until you confirm); for an unknown or uncertain voice Zettra plays a short snippet and asks
  **"Who is speaking?"** — pick a suggestion, type a new name (creates a person) or skip.
  Your answer teaches Zettra the voice, and other open questions with the same voice resolve
  themselves.
- **Knowledge about people.** What a person said is searchable by their name and listed per person
  (`GET /api/people/:id/statements`; MCP `person_statements`, `meeting_transcript`).
- **Privacy.** Voiceprints are biometric data. They are learned only from your answers, never
  leave your server, and audio and voice embeddings are never sent to a cloud model. Turn speaker
  recognition off per tenant (`PUT /api/settings/meetings {"speakerRecognition": false}` — this
  deletes all stored voices); deleting a person deletes their voiceprint;
  `DELETE /api/people/:id/voiceprint` forgets just the voice.
- **Diarization service.** Any local HTTP service that answers `POST /diarize` (multipart `file`)
  with `{ "segments": [{ "start", "end", "speaker" }], "embeddings": { "<speaker>": [ … ] } }`
  (L2-normalised speaker embeddings, e.g. ECAPA/WeSpeaker). Without it you still get the transcript,
  just without speakers. See `docker-compose.gpu.yml` and design doc §16h.
- Handwriting is stored as ink, not yet recognised as text (planned).

API: `POST /api/meetings`, `POST /api/meetings/:noteId/recording` (multipart `file` + `started_at`),
`POST|DELETE /api/meetings/:noteId/marks`, `GET /api/meetings/:noteId`, `GET /api/speaker-questions`,
`POST /api/speaker-questions/:id`, `PATCH /api/utterances/:id`, `GET /api/people/:id/statements`,
`DELETE /api/people/:id/voiceprint`, `GET|PUT /api/settings/meetings`. File downloads support HTTP
`Range` (audio seeking and snippets).

### Cases (Vorgänge)

Mail threads, attachments, letters sharing a contract/policy/customer/file number, invoices,
meeting notes and invitations assemble into cases on their own ("Telekom Deutschland GmbH ·
MM-2024-991"), each with a timeline, open tasks and the people involved. Remove what doesn't
belong — it stays out; rename a case or set its status and the machine leaves it alone.
`GET /api/cases`, MCP tools `cases` and `get_case`.

Beyond the automatic assembly, Zettra suggests (never writes on its own):
- **recognised cases** — three or more letters from the same company on the same topic within a few
  months, without a shared number (`GET /api/cases/candidates`; dismissed groups stay dismissed);
- **entries for a new case** while you type its name (`GET /api/cases/suggest?title=`);
- **more entries for a case** sharing its people, companies and topics near its time window
  (`GET /api/cases/:id/suggestions`).

### What changed? (version diff)

A letter that shares a contract/policy number with an older document is compared with it: changed
facts (price, notice period, term, cancel date) and added/removed sentences become the evidence of a
`follows_up` link. Price-change letters are read for old and new price, the date it takes effect
and a special right to cancel — the fixed costs use the new price, and Zia asks "keep or
cancel?" by the cancel deadline.

### Types (supertags)

Like Tana's supertags: `#Rechnung`, `#Vertrag`, `#Versicherung`, `#Person`, `#Auto`, `#Projekt` …
turn any entry into a thing with typed fields (text, number, amount, date, person, organisation,
link to an entry, choice, checkbox, URL). A type can extend another (`#Versicherung` extends
`#Vertrag` and inherits its fields; `#Vertrag` lists insurances too). Built-in types use the keys
Zettra already extracts, so an invoice shows issuer, amount, due date and IBAN at once; documents
get their type suggested from the recognised document type (dashed until you confirm it).
Add, confirm or remove types on any entry, edit fields in place (your values are never
overwritten by a re-run), and open **Typen** for every type as a sortable, filterable table with
inline editing. You define and change the types; Zettra never invents one.
REST: `/api/supertags` (CRUD, `/:id/instances`), `/api/nodes/:id/supertags[/:supertagId]`,
`/api/nodes/:id/fields/:key`; search takes `?supertag=`; MCP tools below.
### Editing notes and documents (pages)

Notes and documents can be edited like in Notion: a block editor (TipTap) with a `/` menu
(headings, lists, to-dos, quote, callout, divider, code, table), markdown shortcuts and markdown
paste, drag handles, a format toolbar on selection, and `@` / `[[` links to any document, person or
note. "New note" opens straight into the editor. Every edit autosaves as a new version (history,
restore = a new version); two tabs editing the same page get a conflict instead of overwriting each
other. A document's original file is never changed: its page sits above the original as your
notes — or, for text, mail and office files, as a working copy of the recognised text. Page text
is searchable and Zia cites it; `@` links become confirmed links in the graph.
`GET/PUT /api/nodes/:id/page` (`If-Match: "<version>"`, 409 with the current version),
`GET /api/nodes/:id/page/versions[/:v]`, `POST /api/nodes/:id/page/restore`, `POST /api/notes`.

### Spam and unimportant mail

Every e-mail is classified `spam`, `bulk` (newsletters, notifications, promotions) or `normal` from
the mail server's verdict (`X-Spam-*`, Exchange SCL), failed SPF/DKIM/DMARC, brand names in the
display name that don't match the sender domain, the junk folder, Gmail categories and mass-mail
headers. Spam stays searchable on request (`includeSpam=1`) but produces nothing: no fields, tasks,
links, model calls or imported attachments. Bulk mail produces no tasks or mentions.
`POST /api/nodes/:id/mail-class {mailClass, rememberSender}` corrects a mail; with
`rememberSender` it becomes a rule for that sender (only ever by explicit action) and all their
mails are reclassified. Gmail's own spam folder is not imported.

### Attachment security

Every file (upload, watched folder, mail attachment, MCP upload) passes a security gate before any
parser touches it:

- **ClamAV** (`clamav` service in compose, `CLAMAV_HOST`/`CLAMAV_PORT`). With `AV_REQUIRED=true`
  (the compose default) files wait and retry while the scanner is unavailable.
- **Built-in rules**, also without ClamAV: programs and scripts, disguised names
  (`Rechnung.pdf.exe`, right-to-left tricks), content that contradicts its extension, disk images,
  macro documents, password-protected archives and **decompression bombs** (declared size/ratio,
  overlapping entries, nested archives — read from the ZIP directory, nothing is ever unpacked).
- Mails are limited to 50 attachments / 200 MB and three levels of mails-in-mails; everything
  below one top-level mail or archive shares one budget of `MAX_CONTAINER_FILES` (default 1000)
  files, so a ZIP of ZIPs of ZIPs cannot fan out into millions of entries.
- **ZIP archives** that pass the gate are opened: every file becomes its own node with its own
  security check (max. 200 files, 100 MB each, 500 MB per archive, three levels of nesting). Each
  entry is inflated with a hard output cap, so a header that lies about the size cannot exhaust
  memory; encrypted entries and path tricks (`../`) are skipped. Word, Excel, PowerPoint and
  OpenDocument files are read as text the same way.

Results: `clean`, `suspicious` (processed, served only as download), `quarantined` (never parsed,
download blocked) or `released` (explicit user decision via `POST /api/nodes/:id/security`,
never overwritten by a later run).

### Super admin

`/admin` (sidebar *Super-Admin*): all tenants with usage and cost, the Anthropic key (stored
encrypted), the Claude model per purpose (default Claude Haiku 5.5), global and per-tenant monthly
budgets (when reached, Zia continues with local models/rules), per-tenant AI policy and the
Google OAuth app.

- **Sign in as super admin:** the account created in the first-run setup is the super admin —
  no token needed. Grant or revoke it for other logins:

  ```bash
  pnpm --filter @zettra/server superadmin someone@example.org
  ```

  For scripts, `ZETTRA_ADMIN_TOKEN` (bearer token) still works.
- **Tenants:** create a tenant with an owner invitation link and demo data in one step; per tenant
  *Demo-Daten* adds the sample set (once), *Reset-Link* helps a locked-out owner.
- **Demo data** from the shell: `pnpm --filter @zettra/server seed` (first tenant, once).

### Connect an agent via MCP

Set `MCP_TOKEN` and point any MCP client with streamable-HTTP support at `http://<host>:4000/mcp`
with the header `Authorization: Bearer <MCP_TOKEN>`. For Claude Code:

```bash
claude mcp add --transport http zettra http://localhost:4000/mcp --header "Authorization: Bearer $MCP_TOKEN"
```

#### MCP tools

| Kind | Tools |
|---|---|
| Read | `ask` (cited answers; amounts/dates from typed fields), `search`, `get_node`, `list_supertags`, `supertag_instances`, `neighbors`, `timeline`, `attention`, `list_tasks`, `upcoming_events`, `ledger`, `contracts`, `domains`, `review_queue`, `meeting_transcript`, `person_statements`; resource `zettra://node/{id}` |
| Write — new content (stored directly) | `add_note`, `upload_document` (base64, runs the full pipeline), `add_event_note` (notes linked to a calendar event), `create_task` (optional due date + node), `update_task` / `complete_task` (done, dismiss, snooze, rename) |
| Write — statements about existing content (review queue) | `propose_link`, `propose_tag`, `propose_field` (typed fact), `apply_supertag`, `set_field` (supertag field, typed by its definition), `set_domain`, `review_link` (only on explicit user request) |

Every agent write is `origin = 'agent'` and `unreviewed`; values or connections the user rejected
before are never re-created.

## Architecture

```
packages/core   pure, unit-tested logic: chunking, RRF, German date/field heuristics,
                taxonomy, merge planner (user decisions win), enrichment contract
apps/server     Node 22 + Hono + Kysely + pg-boss — REST API, pipeline worker, folder watcher,
                model router (OpenAI-compatible endpoints: vLLM, Ollama, TEI, Whisper servers)
apps/web        React 19 + Vite — Zia dashboard + Notion-like workspace
```

PostgreSQL 18 (pgvector, pg_trgm, RLS) is the single system of record; originals live in a
content-addressed blob store. No Python: ML runs in model-server containers behind HTTP.

## Run with Docker

```bash
cp .env.example .env
```

Set a database password in `.env` (there is no default):

```bash
sed -i.bak "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" .env
```

```bash
docker compose up -d --build
```

Open <http://localhost:4000>. On first start Zettra asks you to create your account with a
one-time setup code from the log:

```bash
docker compose logs zettra | grep "setup code"
```

Files dropped into `./data/inbox` are ingested automatically. Deleting a document moves it to the
trash together with its attachments and its open machine-made tasks; `POST /api/nodes/:id/restore`
brings the whole batch back.

**Login:** the web UI and REST API need a session (scrypt-hashed passwords, httpOnly
`SameSite=Lax` cookie, throttled wrong passwords, cross-origin writes refused). Owners add further
people under *Account* in the sidebar: an invitation is a one-time link (7 days) where the person
chooses their own password; a reset link (24 h) sets a new password and ends all sessions. A
locked-out owner gets a reset link from the super admin. Links carry the token in the URL
fragment (never in server logs) and are stored hashed. MCP and the super admin keep their own
bearer tokens.
`ZETTRA_AUTH=off` disables login — only for tests or a fully trusted network. Behind a reverse
proxy set `TRUST_PROXY=true` (the proxy must append to `X-Forwarded-For`; only the right-most
`TRUST_PROXY_HOPS` entries are trusted), otherwise all clients share the proxy's IP and wrong
passwords from one client throttle everyone. Sessions slide for 30 days and end after 90 at the
latest; a password change or reset ends every session and personal MCP token of that person.

**Personal accounts:** a mailbox or calendar that is not shared is private to the person who
connected it — its mails, events, attachments and the tasks found in them are visible to no one
else, owners included (row-level security). People and organisations found in them stay visible
to everyone; the link to the private item does not. What the owner writes about a private item
is private too: a note or meeting notes on their private event or mail, its recording, a to-do
that @mentions it. A shared note may mention or embed a private item — others see "🔒" in place of
its title (also in search, Ask and cards), and their edits keep the owner's label. A case is
private when all its members are one person's private items; a shared case with a private member
takes its title, dates and counts from its shared members only. A tag the model coins for a
private item stays private until a shared item (or a second person) has it too.

With an NVIDIA GPU, add the local model services (LLM + embeddings via Ollama, PaddleOCR-VL via
vLLM, Whisper via speaches):

```bash
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build
```

**Security defaults:** the container runs as the unprivileged `node` user (its entrypoint hands
older root-owned volumes over once); the server connects to Postgres as the non-superuser role
`zettra_server` and uses the superuser (`DATABASE_ADMIN_URL`) only for migrations at start.
Mail/calendar connectors refuse private and local addresses — set
`ALLOW_PRIVATE_CONNECTOR_HOSTS=true` for a mail server in your LAN. Behind several proxies set
`TRUST_PROXY_HOPS` to their number.

### Upgrading an existing Docker install

1. `.env` must contain `POSTGRES_PASSWORD` — the password the database was created with. If you
   never set one, that was `zettra`: add `POSTGRES_PASSWORD=zettra` (compose now refuses to start
   without it instead of silently using a weak default). Then change it:
   `docker compose exec postgres psql -U zettra -d zettra -c "alter user zettra password 'NEW'"`
   and put `NEW` into `.env`.
2. Optionally set `ZETTRA_DB_PASSWORD` (the server role's password; defaults to `POSTGRES_PASSWORD`).
3. `docker compose up -d --build`. On start Zettra applies migrations 0028/0029 (personal-account
   privacy incl. backfill, tenant row security), creates the `zettra_server` role, hands the
   pg-boss schema to it and fixes the ownership of the data volume. Nothing else to do.

The image and `docker-compose.yml` (pgvector/pgvector:pg18) are tested end-to-end: migrations,
upload, watched folder, search, tasks, super admin and MCP. Behind a TLS-inspecting proxy pass its CA
as an optional build secret:

```bash
docker build --secret id=extra_ca,src=/path/to/proxy-ca.pem -t zettra .
```

The GPU overlay (`docker-compose.gpu.yml`) has not been run here (no GPU in the build environment).

### Install as an app (PWA)

Zettra can be installed like an app: in Chrome or Edge via the install icon in the address bar or
*Mehr → Als App installieren* in the sidebar; in Safari via *Teilen → Zum Home-Bildschirm*
(iPhone, iPad) or *Ablage → Zum Dock hinzufügen* (Mac). The app opens in its own window, has
shortcuts (Neue Notiz, Suche, Briefkasten, Hochladen), takes files and links from the share sheet
on Android/ChromeOS, and opens PDFs and images ("Öffnen mit Zettra") on desktop Chrome — both land
in the quick note. A small service worker keeps the app's code for a fast start and shows an
offline page; it never stores `/api` responses or your files.

### HTTPS for installing as app

Browsers install apps only from a secure origin: `http://localhost:4000` works on the machine
running Zettra, but `http://192.168.x.x:4000` from another device does not. Options:

- **Tailscale:** `tailscale serve --bg 4000` gives `https://<machine>.<tailnet>.ts.net` with a
  publicly trusted certificate on every device in your tailnet — nothing to install on phones.
- **Caddy with its own CA (built in, off by default):**

  ```bash
  ZETTRA_HTTPS_HOST=192.168.1.10 docker compose --profile https up -d
  ```

  Serves `https://192.168.1.10` (a host name works too; `ZETTRA_HTTPS_PORT` changes the port).
  Each device must trust Caddy's root certificate once:

  ```bash
  docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt zettra-root.crt
  ```

  Import it on the Mac (Keychain, "Always Trust"), on iOS (install the profile, then *Settings →
  General → About → Certificate Trust Settings*) or on Android (*Settings → Security → Install
  certificate → CA certificate*).
- **mkcert:** `mkcert -install && mkcert zettra.lan 192.168.1.10` and put the certificate into
  any reverse proxy in front of port 4000; install mkcert's root CA on the other devices.

Behind any of these, set `PUBLIC_URL` to the HTTPS address (and `TRUST_PROXY=true` for a proxy
that sets `X-Forwarded-For`); session cookies become `Secure` automatically.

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

Demo data (invoices, contracts, a tax notice, mails incl. a newsletter and a phishing mail, meeting
notes — dated relative to today; runs once, `--force` adds it again):

```bash
pnpm --filter @zettra/server seed
```

Integration tests use `TEST_DATABASE_URL` (default `postgres://postgres@localhost:5432/postgres`)
and create one database per test file.

### Languages

The UI is German and English. Text the server writes — the briefing, Ask answers, task titles,
names of built-in domains and topics — follows the `x-zettra-locale` header the UI sends (else
`Accept-Language`). Machine-made task titles keep their parameters and are rendered per request;
titles you edit stay as written. Document content is never translated.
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

Two opt-in tests run against real servers (skipped otherwise):

```bash
# Mail sync against a real IMAP server: starts a GreenMail container on a free port (needs
# Docker), syncs mails with an attachment as the account owner, hits a document limit, resumes.
IMAP_LIVE_TEST=1 pnpm -C apps/server exec vitest run test/imap-live.test.ts
# Virus scan against a real clamd (e.g. a port forwarded to the stack's clamav container).
CLAMAV_TEST_HOST=127.0.0.1:3310 pnpm -C apps/server exec vitest run test/clamav-live.test.ts
```

`pnpm bench` seeds a synthetic graph into its own tenant and checks the latency budgets of
design doc §7.5 (add `--vectors` for the HNSW path).
