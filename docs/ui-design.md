# Zettra UI design brief

Zettra is a personal "Jarvis" over a graph of documents: letters, mails, notes, the people and
deadlines in them, and the links between them. The interface draws on what that is made of:
**paper**, **ink** and the **thread** that ties notes together. Content pages stay calm, like a
well-kept notebook. The Jarvis start page is the one place that glows. All tokens live in
`apps/web/src/styles.css`, as oklch values on `:root`, with dark values under
`prefers-color-scheme: dark`.

## Palette

| Role | Light | Dark | Used for |
| --- | --- | --- | --- |
| Paper | warm off-white `oklch(0.982 0.007 85)` | ink night `oklch(0.172 0.018 272)` | page ground |
| Sheet | near-white | `oklch(0.205 0.021 272)` | cards, tables, inputs |
| Ink | deep indigo-black `oklch(0.235 0.035 272)` | paper white | text |
| **Indigo ink** | `oklch(0.47 0.2 274)` | `oklch(0.66 0.16 276)` | actions, focus, links, the selected state |
| **Marigold thread** | `oklch(0.78 0.155 70)` | `oklch(0.82 0.14 74)` | connections, attention, "you are here", drop targets |
| Jade · ochre · vermilion | | | success · warning · danger |

Why: indigo reads as fountain-pen ink, the colour of writing and filing. Marigold is the colour of a
highlighter and of string, so it carries everything that links, marks or draws the eye:
- the active-page ribbon in the sidebar;
- today in the calendar;
- unreviewed links;
- the drop target under the pointer;
- the search highlight.

A small `--spark` gradient (indigo → violet → warm orange) is kept for Jarvis's own voice: the Ask
button, the onboarding steps and the orb.

Node types have one hue each (`--t-*`), the same everywhere: icon plates, map slips, calendar
items and result rows.

| Type | Colour | Type | Colour |
| --- | --- | --- | --- |
| document | indigo | org | ochre |
| e-mail | teal | topic | violet |
| note | sand | tag | jade |
| event | terracotta | task | vermilion |
| person | rose | domain | slate |

Domain colours are deep enough for white text: Privat is jade, Arbeit indigo, Verein terracotta.

## Type

- **Fraunces** (variable serif, optical sizes) for page titles, card heads, the greeting, summaries
  and the document text. Documents are letters, and a serif reads like one.
- **Instrument Sans** (variable) for the interface: compact and precise, with tabular figures for
  amounts and dates.
- **JetBrains Mono** for IDs, hashes and virus names.

All three are self-hosted with `@fontsource-variable/*`.

Scale:
- Body text is 14.5 px.
- Page titles are 34 px at weight 560; the Jarvis greeting is 54 px.
- Kickers are 11.5 px uppercase in marigold ink.
- Sidebar section labels are Fraunces italic.

## Shape and depth

- **Radii:** 5, 7, 9, 12, 16 and 22 px. Chips use 5 px, so they look like paper tags rather than
  pills.
- **Sheets:** a 1 px rule and a soft shadow that falls downward. No glass on content pages.
- **Tabs:** index-card tabs. The active tab is a sheet standing up from the rule, with a marigold
  edge.

## Logo

An index slip in indigo with a folded corner. A marigold thread runs between two white "notes" in
the shape of a Z (`BrandMark` in `components/ui.tsx`; the favicon in `index.html` is the same
SVG). The wordmark is "Zettra" in Fraunces at weight 620.

## Shell

- **Sidebar, the "index"** (`components/Shell.tsx`), on a slightly darker paper, from top to bottom:
  - the lockup;
  - a command bar ("Suchen oder fragen", hint `/`);
  - the domain tabs;
  - the navigation: Jarvis, Briefkasten, Prüfen, Kalender, Karte; the topics; the Jarvis and Debug
    sections;
  - the language switch.
  The current page is a raised sheet with a marigold ribbon on its left edge, like a bookmark.
- **Pages** sit full-bleed on paper, with no top bar on desktop. Each page opens with a kicker, an
  icon plate and a serif title.
- **Phone (≤ 860 px):** a slim top bar (lockup, search) and a bottom tab bar (Jarvis, Briefkasten,
  Kalender, Karte, Mehr). The sidebar becomes a drawer. No page scrolls sideways at 390 px.

## Jarvis: "ink aurora"

The start page keeps its glassmorphism:
- **Background:** drifting light in indigo, violet, marigold and teal, under faint notebook ruling.
- **Cards:** frosted glass with a thin indigo-to-marigold thread along the top edge.
- **Orb:** an ink drop (a conic gradient of indigo, violet, orange and marigold) with a marigold
  spark orbiting it.
- **Greeting:** Fraunces.
- **Layout:** the bento holds the feed, a two-week mini calendar, appointments, fixed costs,
  cancellation windows, new links, the inbox drop and system status.

## Drag & drop

Native HTML5 drag & drop, shared through `lib/dnd.ts`:
- **Payload:** a dragged node carries `{id, type, title}` under `application/x-zettra-node`.
- **Targets:** `useDropTarget(spec)` makes an element a target. Its spec says what files and what
  nodes do there, and the label of each action.
- **Actions:** `components/drop.ts` (`useDropActions`) holds the actions and their toasts, so a
  gesture does the same thing everywhere.

Feedback while dragging:
1. Every compatible target gets a dashed indigo outline.
2. The target under the pointer turns marigold.
3. A pill at the bottom names the action, e.g. "↳ Als Notiz an Termin „…“ hängen" or
   "↳ Bereich: Arbeit".
4. A toast confirms the drop.

| Dropped | onto | does |
| --- | --- | --- |
| files | anywhere | into the Briefkasten |
| files | a node page, map node, event row, task, topic, tag pill, domain tab, calendar day | upload, then link (`notes_of` for events, `about_topic`, tag, domain) |
| a node (inbox row, search result, feed/calendar item, map, connection list, review) | another node, task or event | `related` / `notes_of` / `about_topic` edge, `origin = user` |
| a node | a domain tab | sets the domain |
| a task | a feed bucket / a calendar day | sets `due` (today, end of week, +14 days / that day) |
| a task | the "erledigt" zone | marks it done |
| a node | the Ask box | asks Jarvis about it |
| an e-mail | Wichtig / Unwichtig / Spam in the inbox | sets the mail class |

Every drop has a click or keyboard alternative:
- on node pages: "Datei anhängen", "Verknüpfen …" (search picker), "+ Tag", the domain switch and
  "Jarvis fragen";
- in the feed: a reschedule menu on each task;
- in the inbox: the mail-class buttons.

Sources are draggable only on fine pointers, so touch scrolling is not affected.

## Connection map

`components/GraphMap.tsx` is an SVG renderer of its own on top of `d3-force`.

Look:
- Nodes are index slips with a type stripe and icon.
- Edges are threads: indigo for links, rose for people, marigold for attachments and notes,
  dashed while unreviewed. Rejected edges are not drawn.

Interaction:
- Drag a slip to pin it; pins are kept per map in localStorage.
- Pull the ● handle onto another slip to link them. A small kind picker opens, and the kind it
  suggests first depends on the target.
- Click an edge to confirm or remove it.
- Double-click a node, or press Space, to expand it; click or Enter opens it.
- Wheel or the buttons zoom; fit, depth (1–3) and reset layout are in the toolbar.
- Files dropped on a slip are uploaded and linked to it.

The map is the default view of a node page's "Verbindungen" tab, and also a page of its own
(`/map`). That page starts from `?n=`, the selected domain or the largest topic.

We chose a custom renderer over React Flow because its current major release (13.x) is very new,
and an SVG of our own gives full control of the look and of the file drops.

## Calendar

`/calendar` has month, week and list views over four kinds of item, each toggled by a legend chip:
- events, coloured per source account;
- tasks, overdue ones in vermilion;
- deadlines, with a flag;
- received documents, folded into a count with dots.

More behaviour:
- Today wears the marigold dot.
- ← and → page through the calendar; t jumps to today.
- Tasks drag to other days, files drop on days, and nodes or files drop on events as notes.
- The Jarvis page has a two-week strip with one dot per kind; clicking a day lists its items.

## Cases (Vorgänge)

A case is a folder:
- **List (`/cases`):** paper cards with a tab in the status colour (indigo open, ochre waiting, grey
  done). Each card shows the member count, open tasks, the next deadline, suggestions to review and
  the last activity. The status filter and the domain filter apply. "Neuer Vorgang" creates one.
- **Case page (`/case/:id`), a dossier:**
  - title edited in place;
  - a status control (Offen / Wartet / Erledigt / Automatisch);
  - the members as a dated timeline on a marigold thread, grouped by year. Machine suggestions are
    dashed in thread colour, with confirm and remove.
  - tasks and parties beside the timeline;
  - "Auf der Karte" opens the map centred on the case.
- **Node pages:** "Teil von Vorgang …" banners.
- **Jarvis page:** an "Aktive Vorgänge" card with the top three open cases that have open tasks.
- **Drag & drop:**
  - nodes or files on a case card, banner or page join the case (files via `linkKind=in_case`);
  - a timeline item dragged onto the remove zone leaves the case and stays out.

## Versions

A newer version of a document shows "Änderungen gegenüber Vorversion":
- each changed fact as old → new, with ±% for prices (red for rises, jade for falls);
- removed and added sentences as del/ins lines;
- a link to the previous version;
- confirm/reject of the machine's link.

The older document links to its newer version. Price-change tasks have their own trending-up icon.

## Search

`/` (outside text fields) or ⌘K opens the quick search.
- **Rows** show the type plate or a thumbnail, the title, and a subline: type · sender/org · date ·
  amount · due · connections. Below that come domain, spam and quarantine chips and the
  highlighted snippet.
- **Preview pane:** thumbnail, summary, key fields, status and connections. Tab or → moves focus
  into it.
- **Search page:** uses the same rows.

## Mail class and file security

- **Inbox:** filters by class (Wichtig / Unwichtig / Spam / Quarantäne). Spam and bulk rows are
  dimmed with a chip; quarantined rows get a vermilion edge.
- **E-mail page:** shows the class with its reasons, the three corrections, and "Für alle Mails von
  … merken".
- **File page:** a security banner for files not scanned clean (state, reasons, virus name):
  - "Trotzdem freigeben" needs a confirmation that names the virus and has to be ticked;
  - such files are offered as downloads only, never previewed.

## i18n

`src/i18n/de.ts` is the source catalog. `en.ts` is typed against it, so a missing or extra key
fails `tsc`.

`t()`:
- is typed against every dotted path;
- interpolates `{name}`;
- picks plural forms with `Intl.PluralRules` from `count`.

The provider:
- persists the choice in `localStorage` (`zettra.locale`);
- defaults from `navigator.language`;
- sets `<html lang>`.

Dates, numbers, money and relative times follow the active locale.
