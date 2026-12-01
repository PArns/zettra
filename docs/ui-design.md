# Zettra UI design brief

Zettra is a personal assistant, **Zia**, over a graph of documents: letters, mails, notes, the people
and deadlines in them, and the links between them. The interface is **tide glass**: sheets of
liquid glass floating over slow turquoise and blue light. Blue carries what you can do, turquoise
carries what is connected. Content stays calm and legible: glass frames the chrome and the panels,
dense text sits on near-opaque sheets. All tokens live in `apps/web/src/styles.css` as oklch values
on `:root`, with dark values under `prefers-color-scheme: dark`.

## Palette

| Role | Light | Dark | Used for |
| --- | --- | --- | --- |
| Ground | icy white `oklch(0.979 0.008 235)` | deep navy `oklch(0.155 0.03 255)` | behind everything |
| Ambient light | turquoise 190 · cyan 215 · blue 252 · periwinkle 285 | the same hues, deep | the moving light behind the glass |
| Ink | navy `oklch(0.24 0.035 252)` | frost `oklch(0.96 0.008 230)` | text; `--ink-2` and `--ink-3` for secondary and tertiary |
| **Blue** | `oklch(0.56 0.19 256)` | `oklch(0.66 0.16 252)` | primary actions, focus, links, the selected state |
| **Turquoise** | `oklch(0.76 0.13 190)` | `oklch(0.82 0.12 188)` | connections, unreviewed suggestions, drop targets, highlights |
| **Tide** | gradient turquoise → azure → blue (135°) | brighter stops | page icons, today, badges, the orb, the active nav bead |
| Green · amber · red | | | success · warning · danger and overdue |

Text colours meet WCAG AA on their surfaces. `--ink-3` is the lightest text colour and is used for
metadata only. Coloured text uses the `-ink` variants (`--blue-ink`, `--aqua-ink`, `--red-ink` …).

Node types have one hue each (`--t-*`), the same everywhere: icon plates, map slips, calendar
items and result rows.

| Type | Colour | Type | Colour |
| --- | --- | --- | --- |
| document | blue | org | amber |
| e-mail | cyan | topic | violet |
| note | sand | tag | green |
| event | coral | task | red |
| person | rose | domain | slate |

Domain colours are deep enough for white text: Privat is green, Arbeit blue, Verein coral.

## Glass recipe

Every glass surface has the same four layers:

1. **Fill:** a translucent tint:
   - `--glass` for chrome (64 % white, or 50 % navy in dark mode);
   - `--glass-hi` for raised controls;
   - `--panel` for content panels (74 % or 68 %, so text keeps its contrast);
   - `--chrome` for the sidebar.
2. **Backdrop:** `backdrop-filter: var(--blur)`, i.e. `blur(22px) saturate(180%)`. The saturation
   makes the colour behind the glass glow through instead of turning grey.
3. **Highlight:** an inner top line, `inset 0 1px 0 var(--rim-top)`, plus a soft drop shadow:
   `--shadow-1` for panels, `--shadow-2` for floating chrome, `--shadow-pop` for popovers.
4. **Specular rim:** a 1 px gradient border drawn by a masked `::after`. It is bright at the top
   left, fades along the sides and has a faint bounce light at the bottom right (`--rim-a/b/c`).

Where glass hurts reading, it steps back:
- the calendar grid, document text, the preview iframe, map slips and the search sheet preview sit
  on `--panel-solid`;
- dialogs and the quick search use a near-opaque mix of `--panel-solid`.

Fallbacks:
- Without `backdrop-filter` support, or under `prefers-reduced-transparency: reduce`, every glass
  token switches to its solid twin and the blur is off.
- Under reduced transparency the ambient light is hidden as well.
- Under `prefers-reduced-motion` the light stands still, and the arrival animations, the orb and the
  skeleton shimmer stop.

## Ambient light

`<Ambient />` (`components/ui.tsx`) is a fixed layer behind the app and the sign-in screens:
- four large radial blobs (turquoise, blue, cyan, periwinkle) drifting over 48–70 s, transform only;
- a fine dot grid that fades out from the top, like a halftone under glass.

It uses no filters, so it costs almost nothing to animate.

## Type

- **Fraunces** (variable, `SOFT` 100, weights 650–700) for page titles, card heads, the greeting
  and stats: a heavy, soft serif that adds warmth against the cool glass.
- **Geist** (variable) for the interface and for document text: crisp and neutral, with tabular
  figures for amounts and dates.
- **Geist Mono** for IDs, hashes and virus names.

All three are self-hosted with `@fontsource-variable/*`.

Scale:
- Body text is 14.5 px; document text is 15 px at 1.72 line height.
- Page titles are 38 px at weight 680 (29 px on phones). The Zia greeting is 60 px (40 px).
- Kickers and section labels are 11–11.5 px uppercase with wide tracking, in turquoise ink.

## Shape, controls and motion

- **Radii:** 6, 9, 12, 16, 22 and 28 px, and full pills. Buttons, chips, tabs, segmented controls
  and the search field are pills. Panels are 22 px; floating chrome is 28 px.
- **Sizes:** buttons are 38 px (sm 32 px), fields 38 px, icon buttons 36 px square. On coarse
  pointers everything grows to 40–44 px, and fields use 16 px text so iOS does not zoom.
- **Buttons:**
  - secondary is raised glass;
  - primary is a vertical blue gradient with an inner highlight;
  - `brand` uses the full tide gradient;
  - danger-solid is a red gradient.
- **Fields:** glass fill, hairline border and inner shadow. Focus is a blue border plus a 4 px soft
  ring.
- **Selects:** `appearance: none` with a chevron per theme (`--chev`, an SVG data URI), 36 px right
  padding, and hover and focus like fields. `option` gets the solid panel colours.
- **Checkboxes:** a glass square that fills with the blue gradient and a white check.
- **Tabs and segmented controls:** a sunken pill track with a raised glass thumb.
- **Motion:**
  - rows, cards and timeline items arrive with a 4 px rise;
  - menus, dialogs and the quick search pop in;
  - loading pages show shimmering skeletons (`PageSkeleton`) instead of a "Loading" line.

## Live data

Nothing needs a reload:
- Every finished mutation invalidates the active queries (`MutationCache` in `main.tsx`), and
  queries refetch on window focus.
- Quick toggles are optimistic and roll back on error:
  - feed tasks (done, snooze, dismiss) and review decisions leave the list at once;
  - the domain switch and the mail class light up at once.
- Lists that change in the background poll:
  - the inbox while files are processing;
  - the review queue;
  - the dashboard and the feed;
  - connections while a sync is running;
  - cases and the calendar.

## Logo

A drop of glass: a squircle filled turquoise → blue with a specular highlight across the top. A
white thread runs between two notes in the shape of a Z (`BrandMark` in `components/ui.tsx`; the
favicon in `index.html` is the same drawing). The wordmark is "Zettra" in Fraunces at weight 700.

## Shell

- **Sidebar** (`components/Shell.tsx`): a floating glass panel inset 12 px from the window edges.
  From top to bottom:
  - the lockup;
  - a pill command bar ("Suchen oder fragen", hint `/`);
  - the domain pills;
  - the navigation: Zia, Briefkasten, Prüfen, Kalender, Vorgänge, Karte; the topics; the Zia and
    Debug sections;
  - the account row and the language switch.

  The current page is a raised glass pill with a glowing tide bead on its left edge.
- **Pages** sit directly on the ambient light, with no top bar on desktop. Each page opens with a
  kicker, a tide-filled icon tile and a serif title.
- **Phone (≤ 860 px):**
  - a slim glass top bar (lockup, search);
  - a floating glass tab bar inset 12 px from the bottom (Zia, Briefkasten, Kalender, Prüfen,
    Mehr); the active tab is a blue-tinted pill;
  - the sidebar becomes a floating drawer.

  No page scrolls sideways at 390 px.

## Zia: the start page

- **Background:** the shared ambient light. It is strongest here because nothing covers it.
- **Cards:** glass bento cards with the specular rim. Card heads carry a small tide icon tile.
- **Orb:** a drop of liquid glass, turquoise into blue, with a specular highlight, an inner shadow
  and a bead of light orbiting it (faster while Zia is busy).
- **Greeting:** Fraunces at 60 px.
- **Ask box:** a glass pill with a blue "Fragen" button. Suggestions are glass pills below it.
- **Feed row actions** (reschedule, pay, draft, snooze, dismiss, done): 36 px round buttons (42 px
  on touch) on a faint fill, coloured on hover.
- **Layout:** the bento holds the feed, a two-week mini calendar, active cases, appointments, fixed
  costs, cancellation windows, new links, the inbox drop and system status.

## Drag & drop

Native HTML5 drag & drop, shared through `lib/dnd.ts`:
- **Payload:** a dragged node carries `{id, type, title}` under `application/x-zettra-node`.
- **Targets:** `useDropTarget(spec)` makes an element a target. Its spec says what files and what
  nodes do there, and the label of each action.
- **Actions:** `components/drop.ts` (`useDropActions`) holds the actions and their toasts, so a
  gesture does the same thing everywhere.

Feedback while dragging:
1. Every compatible target gets a dashed blue outline.
2. The target under the pointer turns turquoise.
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
| a node | the Ask box | asks Zia about it |
| an e-mail | Wichtig / Unwichtig / Spam in the inbox | sets the mail class |

Every drop has a click or keyboard alternative:
- on node pages: "Datei anhängen", "Verknüpfen …" (search picker), "+ Tag", the domain switch and
  "Zia fragen";
- in the feed: a reschedule menu on each task;
- in the inbox: the mail-class buttons.

Sources are draggable only on fine pointers, so touch scrolling is not affected.

## Connection map

`components/GraphMap.tsx` is an SVG renderer of its own on top of `d3-force`.

Look:
- Nodes are index slips with a type stripe and icon.
- Edges are threads: blue for links, rose for people, turquoise for attachments and notes,
  dashed while unreviewed. Rejected edges are not drawn.
- Slips get a plain offset shadow rect, not an SVG filter, and strokes use
  `vector-effect: non-scaling-stroke`, so zooming neither flickers nor rescales lines.

Interaction:
- Drag a slip to pin it; pins are kept per map in localStorage.
- Pull the ● handle onto another slip to link them. A small kind picker opens, and the kind it
  suggests first depends on the target.
- Click an edge to confirm or remove it.
- Double-click a node, or press Space, to expand it; click or Enter opens it.
- Wheel or the buttons zoom; wheel steps are coalesced to one per frame. Fit, depth (1–3) and
  reset layout are in the toolbar.
- A new map settles off-screen (the force layout runs to rest synchronously) and is fitted
  before its first paint. Expansions only nudge the layout, starting next to their anchor.
- Files dropped on a slip are uploaded and linked to it.

The map is the default view of a node page's "Verbindungen" tab, and also a page of its own
(`/map`). That page starts from `?n=`, the selected domain or the largest topic.

We chose a custom renderer over React Flow because its current major release (13.x) is very new,
and an SVG of our own gives full control of the look and of the file drops.

## Calendar

`/calendar` has month, week and list views over four kinds of item, each toggled by a legend chip:
- events, coloured per source account;
- tasks, overdue ones in red;
- deadlines, with a flag;
- received documents, folded into a count with dots.

More behaviour:
- Today wears the tide-filled dot.
- ← and → page through the calendar; t jumps to today.
- Tasks drag to other days, files drop on days, and nodes or files drop on events as notes.
- The Zia page has a two-week strip with one dot per kind; clicking a day lists its items.

## Cases (Vorgänge)

A case is a folder:
- **List (`/cases`):** glass cards with a glow along the top edge in the status colour (tide
  gradient for open, amber for waiting, grey for done). Each card shows the member count, open tasks, the next deadline, suggestions to review and
  the last activity. The status filter and the domain filter apply. "Neuer Vorgang" creates one.
- **Case page (`/case/:id`), a dossier:**
  - title edited in place;
  - a status control (Offen / Wartet / Erledigt / Automatisch);
  - the members as a dated timeline on a turquoise → blue thread, grouped by year. Machine
    suggestions are dashed in turquoise, with confirm and remove.
  - tasks and parties beside the timeline;
  - "Auf der Karte" opens the map centred on the case.
- **Node pages:** "Teil von Vorgang …" banners.
- **Zia page:** an "Aktive Vorgänge" card with the top three open cases that have open tasks.
- **Drag & drop:**
  - nodes or files on a case card, banner or page join the case (files via `linkKind=in_case`);
  - a timeline item dragged onto the remove zone leaves the case and stays out.

## Versions

A newer version of a document shows "Änderungen gegenüber Vorversion":
- each changed fact as old → new, with ±% for prices (red for rises, green for falls);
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
- **Text preview:** without an image thumbnail, the preview shows a mini paper sheet with the first
  lines of the text (e-mails: sender and subject first). The type icon appears only when there is
  no text at all.
- **No flicker:**
  - results, suggestions and the preview keep their previous data while the next query runs
    (`keepPreviousData`), and the list dims slightly meanwhile;
  - the focused row follows its id across refreshes.
- **Search page:** uses the same rows.

## Mail class and file security

- **Inbox:** filters by class (Wichtig / Unwichtig / Spam / Quarantäne). Spam and bulk rows are
  dimmed with a chip; quarantined rows get a red edge.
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
