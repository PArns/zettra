# Zettra UI design brief

Zettra is a personal assistant, **Zia**, over a graph of documents: letters, mails, notes, the people
and deadlines in them, and the links between them.

The interface is **frost**: sheets of frosted glass over a gaussian-blurred field of turquoise and
blue light. It is meant to feel clean and cool:
- **Few accents:** blue marks what you can do, and turquoise marks what is connected. The
  turquoise → blue gradient appears only on the one thing that matters most on a page.
- **Readable content:** dense text sits on near-solid sheets.

All tokens live in `apps/web/src/styles.css` as oklch values on `:root`, with dark values under
`prefers-color-scheme: dark`.

## Theme: dark by default

**Dark is the default.** The person can switch it under "Darstellung: Dunkel · Hell · System".
- **Where:** in the account dialog; without login, in the sidebar foot next to the language. The
  command palette also has "Darstellung: Dunkel / Hell / wie das System" (dunkel, hell, design).
- **What it sets:** `<html data-theme="dark|light|system">`.
- **Saved:** per browser in `localStorage['zettra.theme']`, and per person
  (`PATCH /api/account/profile {theme}`, `app_user.theme`, migration 0030). The browser's value
  paints first; the account's value takes over once signed in.
- **No flash:** `public/theme.js` is a small synchronous script in `<head>` (the CSP forbids inline
  scripts). It sets `data-theme`, `color-scheme` and the `theme-color` metas before the CSS loads.
  `index.html` ships `data-theme="dark"` as the fallback.
- **CSS is written once:** write dark overrides as plain `@media (prefers-color-scheme: dark)`
  blocks. The PostCSS plugin `src/lib/themeMedia.ts` (wired in `vite.config.ts`) turns each block
  into:
  - the same rules for `[data-theme="dark"]`, without the media condition;
  - the original media block, limited to `[data-theme="system"]`.

  The scope sits in `:where()`, so specificity and the cascade stay as written. Combined queries
  (`(min-width: 701px) and (prefers-color-scheme: dark)`) keep their other conditions, and
  `prefers-color-scheme: light` blocks map to `[data-theme="light"]`.
- **JS:** never ask `matchMedia('(prefers-color-scheme: dark)')`. Use `isDark()` or `useTheme()`
  from `src/lib/theme.ts`; they resolve "system" and re-render on a switch or an OS change.
- **Not app-themed:** the offline page (`public/offline.html`) is always dark, because it has no
  script to read the choice.

## Principles

- **One focal point per page:**
  - the greeting and the orb on Zia;
  - the table in the inbox;
  - the text on a document;
  - the timeline on a case;
  - the grid in the calendar.
- **Quiet chrome:**
  - no kicker above page titles, because the sidebar already says where you are;
  - no helper sentences under controls;
  - no outlines where a fill will do.
- **Rare actions live behind "…":** on a node page, "Neuer Vorgang", attaching a file and opening
  the map are in the `MoreMenu`. "Zia fragen" and "Verknüpfen" stay visible. On the start page,
  "Briefing vorlesen" and "Anpassen" are in its "…".
- **Plain words:** no "Supertag", "Regel · 50 %" or "automatisch · 53 %" on screen. A supertag is a
  "Vorlage" (the page) and a node's "Art"; a machine value is "Von Zia erkannt"; a guessed area reads
  "Zia hat das unter Privat einsortiert". Percentages and reasons live in the tooltip.
- **"Normal" is silent:** a "ready" status is a small green dot with muted text, not a pill.
- **Spacing scale:** 4 · 8 · 12 · 16 · 24 · 32 · 48 · 64 px (`--s-1` … `--s-8`).

## Palette

| Role | Light | Dark | Used for |
| --- | --- | --- | --- |
| Ground | icy white `oklch(0.972 0.01 235)` | deep navy `oklch(0.15 0.022 255)` | behind everything |
| Light field | turquoise 192 · blue 245 · cyan 222 | the same hues, deep | the blurred light behind the glass |
| Ink | navy `oklch(0.24 0.035 252)` | frost `oklch(0.96 0.008 230)` | text; `--ink-2` and `--ink-3` for secondary and tertiary |
| **Blue** | `oklch(0.56 0.19 256)` | `oklch(0.66 0.16 252)` | primary actions, focus, links, selection, badges, icons |
| **Turquoise** | `oklch(0.76 0.13 190)` | `oklch(0.82 0.12 188)` | connections, unreviewed suggestions, drop targets |
| **Tide** | gradient turquoise → blue | brighter stops | the orb, the greeting accent, today in the calendars, the ledger total |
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

## Frosted glass

Every glass surface (sidebar, tab bar, top bar, panels, cards, dialogs, quick search, popovers,
toasts, the "+" sheet, the ask box and the command bar) has the same layers:

1. **Fill:** milky in light mode, smoky in dark mode:
   - `--frost` and `--chrome` for chrome;
   - `--panel` for content (about 70 % opaque, so text keeps its contrast);
   - `--glass-hi` for raised controls;
   - dialogs and popovers use a near-opaque mix of `--panel-solid`.
2. **Gaussian backdrop blur:** `--blur`, i.e. `blur(36px) saturate(150%)`; `--blur-soft` is
   `blur(24px)`.
3. **Grain:** `--grain`, an inline SVG `feTurbulence` noise at about 7 % alpha. It is rasterised
   once and tiled, and it gives the frosted texture.
4. **Glow:** one radial light in a fixed corner (see "Surface glow").
5. **Edge and shadow:** a single 1 px bright inner edge (`--edge`) and a soft shadow:
   - `--shadow-1` for panels;
   - `--shadow-2` for floating chrome;
   - `--shadow-pop` for popovers.

   There are no coloured rims.

Where glass hurts reading, it steps back:
- the inbox table is 88 % solid and has no grain;
- document text, the calendar grid, the preview iframe and map slips sit on `--panel-solid`.

Fallbacks:
- Without `backdrop-filter` support, or under `prefers-reduced-transparency: reduce`, every frost
  token switches to its solid twin, and the blur and the grain are off.
- Under reduced transparency the light field is hidden as well.

## Surface glow

Boxes and dialogs are never plain white or one flat colour: each carries one soft radial light in
a fixed corner. It is one shared rule at the end of `styles.css` ("Surface glow"), a
`radial-gradient` stacked over the fill and under the grain:
- **No extra DOM, no layout, no motion:** it is a background image only, so it cannot shift
  anything and works under the backdrop blur. It is never animated.
- **Hue:** `--glow-color`, a light cyan-blue in light mode (`oklch(0.86 0.11 220)`) and a deep
  blue in dark mode (`oklch(0.34 0.12 245)`), which adds colour without lifting the luminance
  under light text. A surface with its own meaning glows in that colour: case cards in their
  status colour (`--st`), review groups in their node type colour (`--tc`).
- **Strength per tier** (alpha of the hue at the brightest spot):

  | Tier | Surfaces | Corner | Light | Dark |
  | --- | --- | --- | --- | --- |
  | Dialog | quick search, account, onboarding, setup, the sign-in card, modals, confirm dialogs, history drawer | top left (behind the title) | `--glow-dialog` 40 % | 48 % |
  | Sheet | the "+" sheet | bottom right (where it grows from) | 40 % | 48 % |
  | Card | panels, `.glass` cards, case cards and banner, summary box, security banner | top right | `--glow-card` 30 % | 20 % |
  | Chrome | sidebar | bottom left | 30 % | 20 % |
  | Pop | menus, map popovers, toasts, a note's file chips | top left, small | `--glow-pop` 16 % | 16 % |
  | None | table rows and list rows, search results, timeline items, tables in a `.table-wrap` (inbox, admin tenants and groups), document text, preview, the handwriting sheet, calendar grid, the peek panel, tooltips, fields | | | |

- **Contrast:** the strengths are capped so that `--ink-3` keeps WCAG AA (≥ 4.5:1) on the
  brightest spot. Measured with Playwright on the brightest 6 × 6 px spot (light / dark):
  dialog `--ink` 13.1 / 12.9, `--ink-3` 5.4 / 5.4; card `--ink` 11.6 / 10.7, `--ink-3` 4.8 / 4.5;
  "+" sheet `--ink-3` 5.7 / 5.6; sidebar `--ink-3` 5.9 / 6.4. Dark cards are weakest because
  their translucent fill already shows the light field.
- **Dark cards at 20 %** (was 12 %): `--ink-3` in dark mode went from `oklch(0.70 0.025 240)` to
  `oklch(0.72 0.025 240)` (relative luminance 0.345 → 0.375) so cards and the sidebar carry a
  visible glow. Measured on the dashboard at 1440 px, worst 6 × 6 px spot in the glow corner over
  nine samples across the light field's 72 s drift: cards 4.67:1 (12 %, old ink) → 4.97:1 (20 %,
  new ink); sidebar 5.98:1 → 6.33:1. At 20 % with the old ink the cards would have dropped to
  4.62:1. Light mode is unchanged.
- **Adding a surface:** put its class in the shared selector, and in the tier rule if it is not a
  card. Do not paint gradients per component.

## Light field

`<Ambient />` (`components/ui.tsx`) is a fixed layer behind the app and the sign-in screens:
- **Shapes:** three large colour fields (turquoise top-centre, blue right, cyan bottom-left), each
  under `filter: blur(120px)`, or 80 px on phones.
- **Drift:** they drift over 60–84 s, animating transform only, so the blurred result is
  rasterised once.
- **No pattern:** there is no dot grid.

## Type

- **Geist** (variable) for everything, titles included: crisp, neutral and cool, with tabular
  figures for amounts and dates. Titles are tightly tracked, from −0.03 to −0.045 em.
- **Geist Mono** for IDs, hashes and virus names.

Both are self-hosted with `@fontsource-variable/*`.

Scale:
- Body text is 14.5 px; document text is 15.5 px at 1.75 line height, in a 72-character column.
- Page titles are 32 px at weight 640 (26 px on phones). The Zia greeting is 52 px.
- h2 is 19 px; card heads are 15 px. Section labels are 11 px uppercase in `--ink-3`.

## Shape and controls

- **Radii:** 6, 9, 12, 16, 22 and 28 px, and full pills.
- **Sizes:**
  - buttons are 38 px (sm 32 px) and fields 38 px;
  - icon buttons are 36 px square, and the "+" is 56 px;
  - on coarse pointers everything grows to 40–44 px, and fields use 16 px text.
- **Buttons:**
  - secondary is frosted with a hairline;
  - primary is a vertical blue gradient;
  - ghost has no chrome until hover.
- **Fields:** a milky fill and a hairline. Focus is a blue border plus a soft ring that grows in.
- **Selects:** `appearance: none` with a chevron per theme (`--chev`) and 36 px right padding.
  `option` gets the solid panel colours.
- **Checkboxes:** a frosted square that fills blue with a white check.
- **Tabs and segmented controls:** a sunken pill track with a raised frosted thumb.
- **Icons:** lucide at 1.8–1.9 stroke. Page and card icons sit in neutral frosted tiles with a blue
  glyph.

## Quick create: the "+"

A frosted round "+" (56 px) sits bottom right on every page (`components/Fab.tsx`). On phones it is
the centre slot of the tab bar. Toasts and the page's bottom padding make room for it.

It opens a frosted sheet:
- **Neue Notiz:** creates an empty note (`POST /api/notes`) and opens it in the editor
  (`useNewNote`, also behind `n`, the command palette's empty state, the notes page and the
  dashboard's "Zuletzt bearbeitet").
- **Schnelle Notiz:** a small editor (`editor/QuickEditor.tsx`, loaded when the sheet opens, in a
  fixed 148 px box that is the same before and after it loads) with the page editor's "@" (entries,
  people, date chips like `@morgen`) and a short "/" menu: Liste, Nummerierte Liste, Überschrift,
  Aufgabe, Datum, Verweis, Dokument einbetten, Bild oder Datei (no tables or layout in a quick
  capture). Escape closes an open menu first, then the sheet. Saving sends the plain text (the
  note's file and the duplicate check, `quickText`) and the rich page, so mentions become links
  and to-dos tasks; "Im Editor öffnen" carries the rich content into the new note. ⌘/Ctrl+Enter saves via `POST /api/inbox/note`, and a toast
  offers "Öffnen"; the same text again says "Gibt es schon". "Im Editor öffnen" moves the content into
  a real note. The key hint is hidden on touch screens.
  Files come along: drop them on the sheet, paste a screenshot, use the paperclip, or (on touch
  screens) the camera button (`accept="image/*" capture`). Each file uploads right away with its
  own row (real upload progress in %, from XHR upload events, on a fixed-height row; "In Quarantäne"; error); a failed row must be removed before saving, and ⌘↵
  waits for running uploads. Saving links the files to the note as `attachment_of`; files without
  text are just uploads. The note page lists its files as thumbnail chips (open, × detaches), and
  each file shows "aus Notiz …". Files dropped or pasted into a note's text attach the same way and
  appear there as cards (see "Editor").
- **Datei hochladen:** a file picker, or drop files on the sheet (`/api/inbox`). Progress shows
  while uploading, then the live status of each file.
- **Meeting aufnehmen:** links to `/meeting/new`. The row has a slot (`.fab-item-aside`,
  `.rec-dot`) for a red recording dot and a live timer.
- **Neuer Vorgang:** the existing create-case dialog.
- **Merk dir … (Zia):** tells Zia something to remember (`POST /api/memory`); see "Zia's memory".

Keyboard: `n` starts a new note in the editor when no field or dialog has focus. Escape closes.

The dashboard's old inbox-drop and quick-note card is gone, because the "+" replaces it. The inbox
page keeps its big drop zone.

## Motion

All motion uses transform and opacity, runs 150–350 ms with ease-out, and stops under
`prefers-reduced-motion`.

- **Pages:** the content column fades and rises 6 px on every route change (Web Animations API).
- **The "+":**
  - the sheet scales and un-blurs in from the button;
  - the items stagger in by 35 ms each;
  - the "+" rotates into an "×".
- **Lists:** rows arrive with a 4 px rise. Done, snoozed or dismissed tasks and decided review items
  slide aside and collapse (`useLeaving`), and come back on error.
- **Toasts:** they rise in and fade out.
- **Hover and press:** cards lift 2 px on hover; everything pressable scales to 0.98.
- **Focus:** rings grow in.
- **Zia:** the orb breathes over 8 s and pulses while Zia is busy. The ledger total ticks up to its
  value (`CountUp`).
- **Map:** nodes fade in as they join the map.

## Stability

Nothing on screen jumps. These rules hold everywhere:
- **Controls:** segmented controls and tabs are a `Track` (`components/ui.tsx`): equal-width
  segments and one thumb that slides (transform and width) to the active segment. Text keeps one
  font weight in every state; only its colour changes, so widths never move. Navigation items keep
  one weight as well.
- **Headers:** toolbars have fixed heights; titles that change text (the calendar period) sit in
  a fixed-width slot. A view switch cross-fades the body inside a box of stable minimum height.
- **Lists:** loading shows skeletons with the final row height (pages, sidebar topics); refetches
  keep the old rows (`placeholderData`) and only dim them. Rows with trailing metadata use fixed
  grid tracks (feed rows: icon · title · due · actions), and hover actions always have their space
  reserved, even while invisible.
- **Numbers:** counters, badges, dates and amounts use tabular figures and a minimum width; filter
  counts keep their space when they are zero.
- **Overlays:** dialogs, popovers, menus and tooltips never push content. Modals render in a
  portal on `<body>` (`Portal`), so no glass or animated ancestor can clip them or their blur.
- **Media:** thumbnails and previews have fixed boxes.
- **Scrolling:** `scrollbar-gutter: stable` on the page and on scroll containers.
- **Fonts:** Geist loads with `font-display: swap` over a metric-adjusted fallback ("Geist
  Fallback", Arial with `size-adjust` and ascent/descent overrides), so the swap does not reflow.
- **Sidebar:** the domain pills reserve two rows, and the topics hold their last known count as
  skeleton rows while loading.

Checked with Playwright: every segmented control and tab on every page is switched, and the
header boxes (page head, toolbars, filters, tracks) must be identical before and after. Cumulative
layout shift on page load is measured with a `PerformanceObserver` and should be 0.

## Shared components

One source per pattern, used by every page:
- **`Track`:** segmented controls and tabs.
- **`TooltipLayer`:** one glass tooltip for every element with a `title`. It shows after 400 ms on
  hover and at once on keyboard focus, stays inside the viewport, and hides on Escape or scroll.
  Icon-only buttons always carry an `aria-label` too. Relative dates carry the full date ("in 2 T."
  → "Fällig am 03.12.2026").
- **`MoreMenu`:** rare actions behind "…", with a danger style for "Löschen".
- **`Portal`:** every modal: quick search, link picker, new case, account, onboarding, release
  confirmation, GiroCode and letter.
- **`PageSkeleton`, `.skeleton`:** loading states.
- **`useLeaving`:** optimistic removal with an exit animation.
- **`useDeleteNode`:** deletes at once and offers "Rückgängig" in the toast
  (`POST /api/nodes/:id/restore`), from the node "…" menu, the debug tab and the inbox row action.

## Modals

- **Scrim:** the overlay element carries no blur, tint or opacity animation itself, because that
  would make it a "backdrop root" and the dialog's own blur would see nothing behind it. Its
  `::before` is the scrim instead: a full-screen layer that blurs the page by 18 px and tints it
  (30 % light, 42 % dark).
- **Dialog:** frosted at 93 % fill, so the page behind it cannot be read even without blur.
  Menus, popovers, toasts and tooltips are 94 %.
- **Portal:** every modal renders in a portal on `<body>`.
- **Focus (`useDialog`):** focus moves into the dialog, Tab stays inside it, Escape closes it, and
  focus returns to the trigger. Only the topmost dialog handles keys, so a dialog opened from the
  side panel closes alone.
- **Phones:** the "+" sheet has the same scrim.

The **link picker** ("Verknüpfen …", "Eintrag hinzufügen …") follows the quick search:
- the context is the dialog title ("„X“ verknüpfen mit …");
- one bordered search field;
- the five most recent entries while the query is empty;
- rich result rows;
- a key footer: ↑↓ wählen · ↵ verknüpfen/hinzufügen · esc schließen.

## Account

The account dialog has four sections:
- **Profil:** name, language (Automatisch, Deutsch, English) and Darstellung (Dunkel, Hell,
  System). Both are saved per user (`PATCH /api/account/profile {locale}` / `{theme}`) and applied
  on sign-in from `user.locale` / `user.theme`.
- **Erinnerungen:** reminder horizon and daily summary (see "Setup assistant").
- **Sicherheit:** password.
- **Personen:** owners only. "(du)" sits inline after your name. The invite form offers the
  group when the tenant has more than one.
- **Speicher:** two meters ("4,1 MB von 4,5 MB", "9 von 10 Dokumenten") on a fixed text track, blue,
  amber from 90 %, red at the limit (`GET /api/account/me`).
- **Agenten (MCP):** personal tokens, shown once; only with the group feature `mcp`.

## Sign-in, first-run setup and invitations

`components/AuthShell.tsx` (+ `auth.css`) is the one frame for the sign-in, the first-run setup
(super admin with the setup code) and `/accept` (invitation or password reset):
- **Layout:** brand top left, language and Darstellung switches top right (fixed segment widths,
  so the font swap cannot move them). Left the constellation and the value line, right one glass
  card (dialog glow tier). Under 860 px one column: brand, the constellation as a 176 px header
  (edges faded with a mask), value line, card, switches at the bottom. No horizontal scroll at 390.
- **Constellation:** a hand-placed SVG (640 × 520, the same picture every time) of document, mail,
  note, appointment and person slips in their type colours around Zia's orb, threaded together.
  Motion is CSS only, no frame loop: the slips fade in, the threads draw in once (staggered
  `stroke-dashoffset` on `pathLength=1`), then a bead of light runs along every third thread. It
  pauses while the tab is hidden (`visibilitychange` → `.paused`) and stands drawn and still under
  reduced motion. Decorative: `aria-hidden`.
- **Value line:** "Deine Dokumente. / Verstanden." as two fixed lines (no font-dependent wrap),
  then three proof points with icons: Lokal und privat, Fristen im Blick, Zia findet alles.
- **Form:** the page's `h1` is the card title. E-mail is focused, Enter submits, autocomplete is
  `username` / `current-password` / `new-password` / `one-time-code`. The password has an eye
  toggle and an amber Caps Lock badge inside the field. New passwords show a four-step strength
  meter on a fixed line (`lib/password.ts`, only a hint; the server's minimum of 10 is the gate).
  Errors sit in a fixed two-line slot above the button (red; a 429 lockout reads amber), the
  wrong fields get `aria-invalid`, and the button keeps its label and width while a spinner shows.
  There is no self-service reset, so the card says "Passwort vergessen? Dein Admin kann dir einen
  Link zum Zurücksetzen schicken."
- **Setup:** two steps (Code · Konto) with a step bar; the form has a fixed minimum height, so the
  card does not move between them. A wrong code is only known at the end and leads back to step 1
  with the message.
- **Checked** with Playwright (de-DE) at 1440 / 1024 / 390, dark and light, reduced motion and the
  production CSP: layout shift 0, no console errors or CSP violations, every target ≥ 36 px, keyboard
  order e-mail → password → eye → button → switches.

## User groups

Every person is in one group (Super-Admin › "Gruppen & Limits"): storage and document limits
(empty = unlimited) and features (`ask`, `cloud_ai`, `meetings`, `connectors`, `mcp`, `cases`,
`memory`, `map`, `demo`). A disabled feature is hidden in the sidebar and the "+", and its page
says "Nicht freigeschaltet"; the API answers 403 `feature_disabled`. At 90 % a chip in the start
page head ("Speicher zu 91 % voll") leads to the inbox; an upload over the limit toasts the reason
with "Aufräumen". Mail syncs that hit the limit show an amber note on the account and catch up
later.

The sidebar shows a language switch only when login is off; the sign-in and setup screens keep
theirs.

## Setup assistant

After a person's first sign-in Zia opens a setup assistant (`components/onboarding/`), once per
person (`app_user.onboarded_at`). Eight screens, one question each, every one optional:
Hallo (name, language) · Bereiche · Über dich · Postfach & Kalender · Erinnerungen · KI &
Datenschutz · Erste Dokumente · Rundgang.

- **Frame:** a fixed-size frosted dialog (full screen on phones) with a progress bar of 36 px
  targets, Zia's orb and speech bubble, and a footer (Zurück · Überspringen · Weiter). Steps slide
  in from the side (transform and opacity); header, footer and frame never move.
- **Reuse, no second forms:** the domain chips (`useDomainChoice`, `DomainChips`), the Connections
  page's Google and IMAP/ICS/CalDAV flows, and the "+" sheet's `UploadDrop` with live status.
- **Über dich:** what the person types is saved as confirmed, personal memories (origin `user`).
- **KI & Datenschutz:** everyone sees where the model runs; only operators change the policy
  (`PUT /api/ai/policy`) or load example data (`POST /api/demo`).
- **Erinnerungen:** per person (`app_user.remind_days`, `daily_brief`; `GET/PUT
  /api/account/reminders`): how early payments, deadlines and appointments count as "bald fällig"
  (3 Tage · 1 Woche · 2 Wochen · 1 Monat) and whether Zia prepares the daily summary. The horizon
  drives the "Zu erledigen" buckets (Bald fällig / Später), the deadline chip, the appointments card
  and the drop dates; with the summary off, "Briefing vorlesen" disappears. The same fields sit in
  the account dialog ("Erinnerungen"), saved on every change.
- **Resume:** the current step is saved (`onboarding_step`). × or Escape puts it aside; the account
  dialog offers "Einrichtung fortsetzen" (or "erneut öffnen" once finished), and "Einstellungen →
  Einrichtungsassistent" opens it for everyone — the way back when login is off.

## Cases: recognition and suggestions

- **Vorgänge page, "Erkannte Vorgänge":** groups the server recognised
  (`GET /api/cases/candidates`). Each shows its title, entry count and period, with "Als Vorgang
  anlegen" (`POST /api/cases {title, nodeIds}`) and "Nicht vorschlagen"
  (`POST /api/cases/candidates/:key/dismiss`).
- **"Neuer Vorgang" dialog** (page button and the "+"): while you type a name, matching entries
  appear as checkable rows (`GET /api/cases/suggest?title=`). They are pre-checked when the score
  is at least 0.6 and they are not in another case, so the case starts with its members.
- **Case page, "Passt vielleicht dazu":** `GET /api/cases/:id/suggestions` shows the reasons as
  quiet chips, with "Hinzufügen" (`PUT` member) and "Ausblenden" (hidden for this visit only).
- **Case header:**
  - a stat strip with the label above the value (Einträge, Offene Aufgaben, Nächste Frist,
    Zeitraum) on one baseline;
  - "Vorschläge zu prüfen" is a chip;
  - the status control has three states, and "hand back to Zia" is a separate icon button shown
    only when you set the status yourself;
  - attaching a file and opening the map are in "…".

## Zia's memory

- **"Merk dir …" in the "+":** `POST /api/memory`. The toast says created, strengthened, confirmed
  or suppressed, with a link to the memory page.
- **`/memory`, in the Zia nav group:**
  - search;
  - grouped by kind, with pinned entries first;
  - edit inline, pin, forget;
  - unconfirmed entries (from Zia or an agent) can be confirmed.
- **Answers:** quietly show what they used from memory and what Zia noted, with "Bestätigen" and
  "Vergessen".

## Usability rules

- **Labels, never raw values:** origins ("heuristic" → "Regel"), sources ("upload" →
  "Hochgeladen"), states ("quarantined" → "In Quarantäne"), job and model names, and known English
  evidence reasons are mapped in `lib/format.ts` (`originLabel`, `sourceLabel`, `statusLabel`,
  `reasonLabel`) with catalog entries under `enums`.
- **Normal is quiet:** "Fertig" is not shown in the inbox; only other states get a badge.
  Identical relative times ("vor 34 Minuten" on every row) switch to absolute times.
- **Debug output only on request:** search ranking internals and the node "Debug" tab need
  `?debug` or an operator. Operators are superadmins, or everyone when login is off.
- **Navigation:**
  - one "Einstellungen" entry holds Konten & Kalender, Bereiche & Lernquellen, Pipeline and
    Super-Admin;
  - the sidebar scroll area fades at its edges;
  - a skip link ("Zum Inhalt springen") is the first tab stop, and `<main id="main">` takes the
    focus.
- **Breadcrumbs:** they follow the real path (`lib/trail.ts`: "Themen › Auto › Rechnung") and end
  with the current title.
- **Review queue:**
  - on notes the user wrote, only entities and money/date facts are queued; guesses about their
    tags, topic, area and kind stay unreviewed but out of the queue. The badge and the page count
    the same rows (one server definition);
  - grouped by entry, with "Alle bestätigen" per group;
  - a meeting's suggested to-dos are grouped under the meeting (the title links to the meeting
    page): ✓ takes one over as a task, ✗ discards it, the pencil opens the same edit form as on
    the meeting page (title, due date, "Wer" through the link picker limited to people) and sends
    at once;
  - a sticky progress bar ("12 / 136 geprüft");
  - every decision waits six seconds before it is sent, so "Rückgängig" in the toast simply
    cancels it.
- **Notes (`/notes`):** "Notizen" in the sidebar and the phone tab bar; notes by last edit
  (`GET /api/notes`), pinned first (`PUT /api/nodes/:id/state {pinned}`, per person), "Neue Notiz"
  in the header. A note's breadcrumb falls back to "Notizen".
- **Note page:** the editor sits right under the title. Area, date and tags fold into one line
  ("Privat · 02.12. · 2 Tags ›") that opens the properties; no tabs — "Verknüpft (n)" toggles the
  links in place. Kinds (supertags) are not offered on notes. To-dos in a note are real tasks
  (the user's own, confirmed) and show in "Zu erledigen"; ticking the box in the note finishes them.
  The editor itself is described under "Editor".
- **A fresh quick note:** it is titled from its first line at once and its page starts from the
  typed text, so opening it from the toast never shows "note.md" or an empty editor while Zia is
  still processing; the pipeline may later refine the title (it is not a user title).
- **Status:** "Fertig" is never shown; only "Wird verarbeitet …" and "Fehler".
- **Node page:**
  - documents lead with Betrag, Fällig am, Aussteller, IBAN and the GiroCode; everything else
    (kind, date, topics, tags, people, other fields) is behind "Alle Felder (n)";
  - the original (viewer or text) comes before "Seite bearbeiten" / "Text bearbeitbar machen";
  - the tabs sit right under the header and banners;
  - fields keep one 36 px rhythm, in two columns from 1200 px;
  - values that repeat one shown above fold into "Weitere Felder (n)";
  - "Alle Felder bestätigen";
  - on touch screens a field's actions appear after a tap on the row;
  - the summary card only appears when it is a real summary, not the start of the raw text.
- **Titles:** editable titles (`TitleField`) wrap like headings instead of being clipped.
- **Contrast:** `--ink-3` is `oklch(0.47 0.03 245)` in light mode. Measured contrast:
  - Fixkosten total 6.2:1;
  - domain explanation 6.3:1;
  - review meta 5.8:1;
  - dimmed inbox row 6.9:1.
- **Targets:**
  - everything pressable — sidebar items, chips, tag pills, "+ Tag", format buttons — is at least
    36 px tall; a chip's ✓ and ✕ get 28 px;
  - the feed's source links and the link rows are padded to 44 px.
- **Phones:**
  - inbox rows become cards with a meta line ("E-Mail · 30.11.2026");
  - filter tracks fade at the right edge;
  - the "+" is the centre slot of the tab bar;
  - the drawer leaves out what the tab bar already shows;
  - key hints are hidden on touch screens.
- **Domains:** one look everywhere (`DomainTag`, `.domain-btn`): a dot and the label on a tint,
  solid only when selected.

## Editor

The note editor (`components/editor/`, TipTap) aims at Notion/Craft comfort without more chrome:
everything new lives behind "/", "@", the ⋮⋮ handle or the selection bubble, and a plain note
looks exactly as before.

- **Slash menu** (`slash.tsx`): grouped — Zuletzt (the last three used, per browser), Basis,
  Aufgaben, Einbetten, Medien, Layout — each row an icon tile, the label and a one-line
  description, 44 px tall, about eight rows before it scrolls. Typing filters into one flat list,
  best match first (label start, word start, synonym), German synonyms with or without umlauts
  ("aufgabe", "aufgaben-liste", "tabelle", "einbetten", "spalten", "warnung"). Arrow keys keep the
  active row in view.
- **Cards** (`Embed`, `BlockViews.tsx`): any entry — document, PDF, image, mail, note, case,
  person — as a live card: thumbnail or type tile, title, type, sender, amount, due date (typed
  fields from `GET /api/nodes/:id/card`), a fixed 72 px row with a skeleton while loading. The
  chevron opens an inline preview (the 480 px page/image thumbnail, beside the text excerpt for
  PDFs; the mail body); the row opens the entry, ↗ opens it in a new tab. A card comes from
  `/einbetten` (a search field in place), a pasted Zettra link (`/n/…`, `/case/…` of this host), an
  entry dragged from the sidebar, search or a list (it lands as a card instead of the page-wide
  "verknüpfen" drop), a file uploaded with "Bild oder Datei", pasted or dropped (it is attached
  to the note and shown as a card), or "Als Karte einbetten" on a line of `@`-links.
- **Links in the graph:** an embed is a `mentions` edge like an `@`-mention (`origin = user`,
  confirmed, page evidence). Removing it takes back only what the page added: a page-only edge is
  deleted; an edge that also has another reason (drawn by hand, a confirmed suggestion) stays with
  its origin, review and evidence and only loses the page marker.
- **Tasks:** "Aufgabe" (`/aufgabe`) is a checkbox that is a real task (as before). `@morgen`,
  `@freitag`, `@15.12.`, `@in 3 tagen` offer a **date chip** after the matching entries, resolved
  with the server's due-phrase rules (`@zettra/core/due`); `/datum` inserts today. On a to-do the
  chip is the task's due date — moving the chip moves the date, the task keeps its identity (the
  chip is not part of its key), and a date set elsewhere stays until the chip changes. An
  `@`-mentioned person on a to-do is its assignee (`assigned_to`, user, confirmed). Chips are
  amber for today/tomorrow and red when past. No priority field (kept simple).
- **Offene Aufgaben** (`/offene`): a live list — "Diese Notiz", "Mit Verknüpften" (tasks of
  entries the note links to) or "Alle" (`GET /api/tasks?for=&scope=`), "Bald fällig" filters to
  overdue/today/this week; ✓ finishes a task at once. **Verknüpfte Dokumente** lists the note's
  links (not area, tags, topics).
- **Tables:** while the cursor is in a table, a small bar floats above its right edge (no layout
  change): Zeile, Spalte (the cursor moves into the new cells), Kopfzeile, Ausrichtung
  (links/mittig/rechts per cell) and "…" with the deletes. Columns resize by dragging their
  border; Tab/Shift-Tab walk the cells, Tab in the last cell adds a row. Long tables scroll inside
  (max 70 vh) under a sticky header row; on phones the table scrolls sideways inside itself, never
  the page. No column types or sums (kept simple).
- **More blocks:** Aufklappbar (the first line is the summary; open state saved), Zwei Spalten
  (stacked under 640 px; Tab jumps to the next column), Hinweis / Warnung / Erfolg boxes, Code
  with colours (lowlight, loaded only when a page has code), Trennlinie, Handschrift (unchanged).
- **⋮⋮ handle:** drag to move; click for the block menu — Umwandeln in (Text, Überschriften,
  Listen, Aufgabe, Zitat, Hinweis, Aufklappbar, Code), Duplizieren, Nach oben/unten, Link zum Block
  kopieren (`/n/<id>#b-<anchor>`; opening it scrolls to the block and flashes it), Löschen. Hidden
  on touch phones, where the text gets the full width.
- **Bubble** (text selections only, never on a selected card): B, I, Markieren (`==text==`,
  ⌘⇧H), Link, Umwandeln in …, and "…" for Überschrift, Durchgestrichen, Code — 36 px buttons.
- **Footer:** the word count sits beside the save state. Autosave, versions, history, conflicts
  and restore are unchanged; a 500-block page types in well under a millisecond per key.
- Every block also renders as plain HTML, so the history preview shows cards as links, chips as
  dates and toggles with a ▸.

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
  - cases and the calendar;
  - uploads from the "+".

## Logo

A drop of glass: a squircle filled turquoise → blue with a specular highlight across the top. A
white thread runs between two notes in the shape of a Z (`BrandMark` in `components/ui.tsx`; the
favicon in `index.html` is the same drawing). The wordmark is "Zettra" in Geist at weight 680.

## Shell

- **Sidebar** (`components/Shell.tsx`): a floating frosted panel inset 12 px from the window edges.
  From top to bottom:
  - the lockup;
  - a pill command bar ("Suchen oder fragen", hint `/`);
  - one area picker ("Alle Bereiche ▾"), shown only once more than one area has entries; while
    something is dragged it opens so a drop can still set the area;
  - the navigation: Start, Briefkasten, Notizen, Kalender, Prüfen (only while something waits),
    Vorgänge; the topics; "Mehr" (Vorlagen, Zusammenhänge, Gedächtnis, and Erkennungsqualität for
    operators); Einstellungen;
  - the account row and the language switch.

  The current page is a raised frosted pill with a small blue bar on its left edge.
- **Pages** sit directly on the light field, with no top bar on desktop. Each page opens with an
  icon tile and the title.
- **Phone (≤ 860 px):**
  - a slim frosted top bar (lockup, search);
  - a floating frosted tab bar (Start, Briefkasten, "+", Notizen, Kalender, Mehr); the active tab
    is a blue-tinted pill, and the review count sits on "Mehr";
  - the sidebar becomes a floating drawer.

  No page scrolls sideways at 390 px.

## Installed app (PWA)

- `public/manifest.webmanifest`: standalone window, dark theme and background colour (`#0b1424`;
  `public/theme.js` sets the `theme-color` metas in `index.html` to the chosen theme), icons from the logo (`scripts/make-icons.mjs`: any, maskable,
  monochrome, Apple touch icon), screenshots for Chrome's install sheet, shortcuts (Neue Notiz →
  `/?action=new-note`, Suche, Briefkasten, Hochladen → `/?action=upload`).
- Share sheet and "open with" files arrive in the quick note of the "+" (`/?action=share`; the
  service worker parks them in a cache, the page uploads them through the normal API).
- "Als App installieren" sits under "Mehr" only while the browser offers an install (Chrome/Edge)
  or in Safari (a hint toast); installed, it is gone.
- A new release shows the toast "Neue Version – Neu laden".
- No window-controls overlay: the pages have no top bar to host the window buttons, and on macOS
  they would sit on the sidebar's lockup. The OS title bar takes the theme colour instead.
- `viewport-fit=cover`: the shell pads by the safe-area insets (notch, home indicator).

## Zia: the start page

Answer "what needs me today and this week" at a glance, then let every row be handled in place.
At 1440 × 900 the head, the ask bar, the day bar and the first row of cards take about 250 px; on a
390 px phone the first card starts above the fold.

- **Head (one row):** a small orb, the greeting, then at most two problem chips, each a button to
  its card; zero counts are not shown: überfällig (with the € total) and Fristen in 14 T. System
  trouble is one "System" chip for operators only: "N blockiert (Sicherheitsrisiko)", "KI-Dienst
  offline – Einstellungen" or processing errors. "…" at the right holds "Briefing vorlesen" and
  "Anpassen".
- **Ask bar:** full width. Suggestions float under it while it has focus and is empty; an answer
  floats under it as a panel (Esc or × closes it). Neither pushes the page.
- **No day bar:** today and tomorrow are already the top of "Zu erledigen" and the appointments.
- **"Zuletzt bearbeitet":** notes and documents by last edit (`GET /api/recent`), with "Neue Notiz"
  and "Alle Notizen".
- **Phones:** the page opens with "Zu erledigen" and the mails; the other cards wait behind
  "Mehr anzeigen".
- **One date language:** "seit 3 T." · "heute" · "morgen" · "in 8 T." · "Do., 24.12."
  (`dash/due.tsx`), coloured by kind and days left (`lib/due.ts`): a cancellation window of 14 days
  or less and anything overdue is red; payments within 3 days and other things within 2 are amber.
- **Cards** (`DashCard`, `src/dash/layout.tsx`): icon, title, a quiet count that stays visible when
  folded, an optional link, a fold chevron. A card with nothing to list is one line that says so
  ("Neue Verknüpfungen · keine neuen"). Two columns on wide screens (reminders, cancellation
  windows | important mail, appointments, active cases, fixed costs), new links full width. The
  System card is hidden by default (the head's "Zia arbeitet" replaces it) and can be shown via
  Anpassen. Below 1100 px the columns dissolve into one list in the person's order, mail and
  appointments first.
- **Rows:** the whole title area is one button that opens the side panel. Secondary actions float
  over the end of the title on hover or focus, so the date stays visible; ✓ keeps its own column.
  On touch screens they sit in a second line, always visible. Each list is one tab stop (↑ ↓ Home
  End move inside, Enter opens); the row's actions are all in the side panel for the keyboard.
- **Reminders:** within each bucket the urgent money and deadline items lead (cancellation, payment,
  then date); long buckets show "+ N weitere".
- **Important mail:** new `normal` mail of the last 14 days (never spam, newsletters or quarantined
  files), ranked by `mailImportance()` in core: deadline (also "bis Freitag" in the text, resolved
  against the sent date), open task, amount, case, known sender, freshness. No model call. When
  nothing scores, the card is titled "Neueste Mails". Unread rows carry a blue dot; read ones stay a
  day, then leave; "Erledigt" removes them at once with "Rückgängig". Per person
  (`node_user_state`).
- **Appointments:** the two-week grid with the week's agenda under it (Heute / Morgen / weekday),
  note and meeting on each row; another day shows everything on that day.
- **Side panel (`Peek`), built for triage:** a drawer on the right (bottom sheet on phones) with a
  light scrim, so the page stays readable. Type and "2 von 7", title, meta, every action of the row,
  extracted fields with their review state (unreviewed ones marked "ungeprüft"), a real summary and
  the text (mail headers stripped) or the first page image. A task shows its document. j/k or ↑/↓
  step through the card's rows; e erledigt, s morgen, p GiroCode (inline), c Kündigung (inline
  draft). Opening an unread mail marks it read. Head and foot stay put; only the body scrolls.
- **Anpassen:** cards get a dashed outline, the icon becomes a drag handle (same size), and ↑ ↓ and
  "Ausblenden" replace the link — sorting is within a column. A floating bar at the bottom lists
  hidden cards, "Zurücksetzen" and "Fertig", so no card moves when the mode starts. Folding works any
  time, answers the click at once and animates the body's grid rows. Saved per person
  (`GET/PUT /api/dashboard/layout`).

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
| a document, mail or note | a calendar day (page or the start page's two weeks) / a "Zu erledigen" bucket | a follow-up task due then ("Wiedervorlage") |
| files | the notes page | a new note with them attached |
| files or a node | a note in the notes list, a meeting | attached / linked to that note |

Every toast of a drop that can be taken back offers "Rückgängig": a new link or case membership
is deleted again (`DELETE /api/edges/:id`, only the user's own confirmed edge — never a machine
edge or a rejection), a moved task gets its old date back, a follow-up is dismissed. A drop that only
confirmed what was there has nothing to undo. Files a target inside took (an editor, a drop zone)
never reach the global inbox drop as well.

Every drop has a click or keyboard alternative:
- on node pages: "Datei anhängen", "Verknüpfen …" (search picker), "Zu Vorgang hinzufügen …"
  (case picker, Enter takes the first match), "+ Tag", the domain switch and "Zia fragen";
- in the feed: a reschedule menu on each task;
- in the inbox: the mail-class buttons.

Sources are draggable only on fine pointers, so touch scrolling is not affected.

## Keyboard

One system for every page (`lib/keys.ts`, `lib/layers.ts`, `components/Hotkeys.tsx`):
- **Shortcuts** register with `useHotkeys` (a page's bindings win over global ones) and one window
  listener dispatches them. They never fire while typing (unless ⌘/Ctrl is held), while a dialog or
  menu is open, or for Enter, Space and arrows on a focused button, link or list row.
  `/` and ⌘K search, `n` new note, `u` upload, `?` the cheat sheet, `g` + `d i n k v p m e` go to
  Start, Briefkasten, Notizen, Kalender, Vorgänge, Prüfen, Gedächtnis, Einstellungen. Pages add their
  own (Prüfen: j/k y/n; Kalender: ← → t; the side panel: j/k e s p c).
- **"?"** opens the cheat sheet (`ShortcutsDialog`); the palette lists it as "Tastenkürzel".
- **Layers:** dialogs (`useDialog`), menus and popovers (`useDismiss`, `useLayer`) and the "+" sheet
  are one stack. Escape closes only the topmost (an editor's "/" or "@" popup first); focus returns to
  the opener (read on the dialog's first render, before any autofocus).
- **Roving focus:** a `Track` is one tab stop; ←/→ move and select. Menus (`useMenuKeys`) focus their
  first item, ↑/↓/Home/End wrap, Tab closes. Lists (dashboard cards, notes, the two weeks) are one
  tab stop with arrows inside.
- **Enter:** single fields submit on Enter (`submitOnEnter`), field groups without a form (a table
  row, a settings card) through `fieldsSubmitOnEnter`, multiline ones on ⌘/Ctrl+Enter. Pickers
  (case picker, map start) take the first match on Enter.
- **Command palette:** typed words run commands before the search results ("neue notiz",
  "hochladen", "einstellungen", "kalender" …, umlauts optional, `commandScore`); the empty palette
  offers the common creations. It is a combobox with `aria-activedescendant`.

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
- Today wears the tide-filled dot, the one gradient on the page.
- ← and → page through the calendar; t jumps to today.
- Tasks drag to other days, files drop on days, and nodes or files drop on events as notes.
- The Zia page has a two-week strip with one dot per kind; clicking a day lists its items.

## Cases (Vorgänge)

A case is a folder:
- **List (`/cases`):** glass cards without a coloured rim; the status is a pill at the start of
  the meta line. Each card shows the member count, open tasks, the next deadline, suggestions to
  review and the last activity. Reference numbers in titles ("MM-2024-991") never break. The status filter and the domain filter apply. "Neuer Vorgang" creates one.
- **Case page (`/case/:id`), a dossier:**
  - title edited in place;
  - a status control (Offen / Wartet / Erledigt / Automatisch);
  - the members as a dated timeline on a turquoise → blue thread, grouped by year, each on a solid
    dot. Machine suggestions get a turquoise ring on the dot and a dashed card, with confirm and
    remove.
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

Everyday language works without a model (core `parseSearchQuery`): filler words ("was habe ich
zum … notiert") are dropped; "heute", "gestern", "letzte Woche", "letzten Monat", "letztes Jahr" and
month names ("November", "im Mai", "Dezember 2024") become a date range checked on typed columns
(`occurred_at` or a dated field). When no entry has all terms, any term counts and more matches rank
higher. Without a model, Ask shows the top matches as cards ("Mahnung Stadtwerke · 84,00 € · fällig
29.11.") with amounts and dates from typed fields. Result rows are real links.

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
