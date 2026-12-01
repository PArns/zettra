# UI design: Zettra in the park.fan family

Zettra's web UI (`apps/web`) uses the same visual language as park.fan, the owner's other
product. This brief lists what we took from park.fan, where it came from, and what we changed for
Zettra. All tokens live in `apps/web/src/styles.css`, on `:root`, with dark values under
`prefers-color-scheme: dark`. Pages use the tokens, not raw colours.

## Sources in park.fan

| Topic | park.fan file |
| --- | --- |
| Colour tokens, radius, status and semantic colours | `app/globals.css`, `docs/design/tokens.md` |
| Brand colours, logo rules, typeface | `docs/design/ci.md`, `BRAND.md` |
| Admin frame: sidebar, inset surface, topbar | `app/admin/_app/admin-shell.tsx`, `app/admin/layout.tsx` |
| Panels, chips, Kbd, empty and error states | `app/admin/_ui/primitives.tsx` |
| Lockup with a label | `app/admin/_ui/admin-brand.tsx` |
| Glass recipes | `components/common/glass-card.tsx` (`HEAVY_GLASS`, `TILE_GLASS`) |
| Buttons and fields | `components/ui/button.tsx`, `components/ui/input.tsx` |

## Tokens

- **Colour.** We use park.fan's oklch values: the shadcn neutral base for background, card, muted,
  border and input, and the brand blue `#2191D3` (`oklch(0.628 0.137 241.275)`) as `--primary`.
  Small text in the brand colour uses `--primary-ink` (lightness 0.47 in light, 0.74 in dark), as
  park.fan does, so it passes AA on glass. The brand green `#51CC64` appears with the blue only, in
  the brand gradient (blue to green). We use that gradient for the Jarvis call to action, the
  onboarding's primary buttons, citations and the step bar. Navy `#293B47` tints the Jarvis glass
  in dark mode (`oklch(0.13 0.02 241)`, park.fan's `HEAVY_GLASS` dark fill).
- **Semantic tones.** Success, warning and danger come from park.fan's status tokens. Each has a
  matching `-ink` text colour taken from the admin `Chip` (emerald-700/400, amber-700/400). Tags
  use `--violet` (park.fan `--signal-storm`). People use `--teal` (`--wait-quiet`).
- **Domain colours** (`components/domain.tsx`) use park.fan's badge tones. These dark fills keep
  white text above 4.5 : 1. Privat is the brand green and Arbeit the brand blue.
- **Type.** We use Geist, park.fan's typeface, self-hosted with `@fontsource-variable/geist`.
  Geist Mono is used for IDs and hashes. Body text is 14 px. Page titles are 28 px, weight 700,
  with tracking −0.025em. The Jarvis greeting is 48 px, weight 800, in the spirit of park.fan's 900
  headline weight. Section headings are 16 px, weight 600, as in the admin `SectionHeading`.
  Numbers are tabular.
- **Radius.** We use park.fan's `--radius` of 10 px and its scale: 6, 8, 10, 14 and 18 px.
  Buttons and fields use 8 px, panels 14 px, the inset surface and glass cards 18 px. Pills are
  fully round.
- **Shadow.** Cards use the admin panel shadow (`0 12px 32px -20px`). In dark mode a 1 px top
  highlight takes the place of a heavier shadow. Popovers and the palette use a deeper lift.

## Patterns

- **Shell** (`components/Shell.tsx`). This is park.fan's admin frame. The sidebar sits on the page
  ground and holds the lockup, a search icon, the domain switch, grouped navigation and the
  language switch at its foot. The page sits on an inset, rounded surface with a hairline border.
  Its sticky 56 px topbar shows *Group / Page* and a search button with a `⌘K` hint. In dark mode a
  faint brand wash comes down from the top, as in park.fan's admin layout. Active navigation items
  get a soft fill, an inset highlight and a `--primary-ink` icon. Counts are round pills; the
  review count uses park.fan's amber "waits for you" emphasis. Below 860 px the sidebar becomes a
  drawer, and the topbar shows a menu button, the lockup and a search icon.
- **Lockup** (`Brand` in `components/ui.tsx`). This is a new mark drawn in park.fan's colours: the
  blue ring of park.fan's pin around three green bars (filed papers, and a nod to the pin's bar
  chart). Next to it is a two-tone wordmark, *zett* in ink and *ra* in brand blue, which mirrors
  park.fan's two-tone wordmark. The favicon in `index.html` uses the same mark.
- **Page header** (`PageHeader`). It has an icon plate (brand blue at 10 % with a ring, as in the
  admin `PanelHeader`), the title, and a muted lead line.
- **Panels** (`.panel`) follow park.fan's `Panel`: a card fill (75 % in dark), a hairline border,
  a soft drop shadow and a top highlight. Tables sit in a panel and have a tinted header row,
  hairline rows, a hover fill and horizontal scrolling inside the panel on phones.
- **Chips** (`.pill`, `.status`, `.chip-tone`) follow park.fan's admin `Chip`: a round pill with a
  1 px tinted border, a 10 % fill, 12 px text at weight 500, and one tone per meaning. Statuses get
  a leading dot. Unreviewed machine output uses a dashed amber border.
- **Buttons and fields** follow the shadcn scale that park.fan uses. They are 34–36 px tall,
  outlined by default, filled `primary`, `brand` with the gradient, or `danger` and `ghost`.
  Focus shows a 3 px ring in the brand blue at 50 %. Tabs are park.fan's segmented tabs: a muted
  track with a raised active segment.
- **Keyboard hints** (`.kbd`) are drawn wherever a shortcut exists, as in the admin.
- **Jarvis start page** (`pages/Dashboard.tsx`). It keeps the glassmorphism concept: the drifting
  gradient mesh, the frosted cards and the orb. All of it is now in brand colours. The mesh is
  blue, green, teal and a little warm light. The orb is a blue-to-green conic gradient, and the ask
  pill and citations use the brand gradient. Cards use `HEAVY_GLASS`: background at 62 % (white
  in light, navy-tinted in dark) with a 24 px blur, park.fan's light rim and an 18 px radius. Card
  heads are the admin `PanelHeader` (icon plate and title) rather than uppercase labels. The
  topbar turns transparent over the mesh. On phones the ask hints become one row that scrolls
  sideways, and the placeholder gets shorter.
- **Motion.** We use short colour and background transitions (120 ms), a 2 px lift on glass
  cards, the drawer slide (220 ms), and the mesh drift and orb spin. Under
  `prefers-reduced-motion` the mesh and orb do not animate.

## Differences from park.fan

- park.fan's site is dark by default and its admin is always dark. Zettra follows the OS setting,
  so both themes are first-class.
- park.fan is built on Tailwind and shadcn. Zettra keeps plain CSS with tokens, because the app is
  small and the class vocabulary maps one-to-one.

## i18n

`src/i18n/` holds `de.ts` (the source catalog) and `en.ts`, which is typed as `Messages` (that is,
`typeof de`), so a missing or extra key fails `tsc`. `t(key, vars)` is typed against every dotted
path. It interpolates `{name}` and picks a plural form with `Intl.PluralRules` from `vars.count`.
`I18nProvider` holds the locale. It persists the choice in `localStorage` under `zettra.locale`,
starts from `navigator.language` (de → German, otherwise English) and sets `<html lang>`.
`lib/format.ts` formats dates, numbers, currency, percentages and relative times for the active
locale: de-DE, or en-GB unless the browser asks for en-US. The language switch sits at the foot of
the sidebar and in the onboarding header. Server-written text (briefings, answers, task titles,
reasons, domain and topic names) is shown as received.
