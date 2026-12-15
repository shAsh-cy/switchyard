# Design foundation

The web app is a flight recorder: dark by default, dense, quiet chrome, and
colour reserved for lanes and status. Build every view from the tokens and
components below. Views use Tailwind for layout only (flex, grid, gap,
padding, width); they never style controls. `src/ui/controls.test.ts` fails
if a view renders a raw button, select, input, or textarea, or uses a retired
class.

## Files

| File | What |
|---|---|
| `src/ui/tokens.css` | All tokens for both themes, the fonts, and the motion rules. |
| `src/ui/components/components.css` | Styles of the shared components. |
| `src/ui/components/*.tsx` | The components; import them from `src/ui/components/index.ts`. |
| `src/ui/contrast.test.ts` | WCAG AA checks for every colour pair in use, both themes. |
| `src/assets/fonts/` | Inter and JetBrains Mono, subset WOFF2, with their OFL licences. |

## Colour tokens

Dark is the default (`:root`), light is `[data-theme="light"]`. Tailwind
colour utilities map to tokens only (the default palette is removed):
`bg-bg`, `bg-surface`, `bg-surface-2`, `bg-surface-3`, `border-border`,
`text-text`, `text-muted`, `text-accent`, `bg-accent-bg`, `text-ok`,
`text-warning`, `text-violation`.

| Token | Use |
|---|---|
| `--bg` | Page, and the inside of text fields. Elevation 0. |
| `--surface` | Cards. Elevation 1. |
| `--surface-2` | Cards inside cards, secondary buttons, the engine banner. Elevation 2. |
| `--surface-3` | Tooltips, hovered secondary buttons. Elevation 3. |
| `--border` | Separators between panels and rows. Decorative, low contrast. |
| `--control-border` | Outline of fields, secondary buttons, keys. 3:1 on every surface. |
| `--text`, `--text-muted` | Body text and secondary text. 4.5:1 on every surface. |
| `--accent`, `--accent-text`, `--accent-bg` | Primary button, links, current tab, pressed buttons. |
| `--focus` | Focus ring, 2 px, offset 2 px, and the ring around a chosen part of a drawing (the Guide's yard legend). Magenta (pink in dark, deep magenta in light): no signal colour, so a ring never reads as an outcome. 3:1 on every surface and on the yard's panel. Never remove it. |
| `--ok`, `--warning`, `--violation`, `--muted` | Status. Each has a `-bg` for chips. |
| `--lane-*` | Lane accents (below). |
| `--tl-*` | Timeline canvas only, read by `readPalette()` in `src/ui/theme.ts`. |

Status never relies on colour alone: `Status` and `Chip` add a shape (circle
ok, triangle warning, diamond violation, square muted) and a word.

### Lane colours

One accent per lane, by node, so a bank keeps its colour wherever its lane
sits (`laneColor()` in the timeline renderer):

| Lane | Token | Dark | Light |
|---|---|---|---|
| psp | `--lane-psp` | violet | violet |
| switch | `--lane-switch` | purple | purple |
| bank1 | `--lane-bank1` | cyan | dark cyan |
| bank2 | `--lane-bank2` | olive | olive |
| bank3 and later | `--lane-bank-extra` | stone | stone |

Lane accents never mean status; red, amber, green, and the reversed blue
belong to the signal and semantic colours, and `contrast.test.ts` keeps every
lane hue, and the focus hue, at least 30 degrees from theirs. Use a lane accent for a lane's marker, its events, and anything that
names that node (for example a legend swatch).

## Type

Inter (UI) and JetBrains Mono (numbers, ids, events, code), both variable,
weights 400 to 700, `font-display: swap`. `.num` (or `code`, `pre`, `kbd`)
switches to mono with tabular, slashed-zero figures; use it for every number
that changes or aligns in a column.

| Class | Size / line height | Use |
|---|---|---|
| `text-xs` | 12 / 16 | Labels (`ui-label`), chips, captions, legend, footer. |
| `text-sm` | 13 / 20 | Dense data: tables, inspector lists. |
| `text-base` | 14 / 20 | Body text (the default). |
| `text-md` | 16 / 24 | Card and section headings. |
| `text-lg` | 20 / 28 | Page titles (one `h1` per view). |
| `text-xl` | 24 / 32 | Stat values. |
| `text-2xl` | 32 / 40 | Reserved for a single hero number. |

Weights: 400 body, 600 headings, labels, and buttons, 700 only for the brand.

## Spacing and shape

An 8 px grid with a 4 px half step. Tailwind's `--spacing` is 4 px, so use
even steps (`2`, `4`, `6`, `8` = 8, 16, 24, 32 px) for layout and `1` or `3`
(4, 12 px) only inside dense controls. Cards pad 16 px (`pad="md"`), 12 px
inside cards (`pad="sm"`), 24 px for reading pages (`pad="lg"`). Views stack
cards with `space-y-4` and grids with `gap-4`.

Controls are 32 px high (28 px for `size="sm"`). Radii: `--r-sm` 4 px for
controls, `--r-md` 6 px for cards, `--r-lg` 10 px for sheets. Elevation:
`--elev-1` cards, `--elev-2` tooltips and the bottom tab bar, `--elev-3`
sheets.

## Components

| Component | Notes |
|---|---|
| `Button` | `variant` primary (one main action per card), secondary (default), ghost (low emphasis); `size` sm or md; optional `icon`; `aria-pressed` styles a toggle with the accent background and a 2 px accent outline. |
| `Segmented` | Joined buttons, exactly one pressed, for a choice between a few modes that names every side ("Only txn 4" / "All traffic"). |
| `IconButton` | Icon only. `label` is the accessible name and the tooltip; `shortcut` shows in the tooltip and sets `aria-keyshortcuts`. |
| `TextButton` | Inline button that reads as text, for "go to event #n" in lists and tables. |
| `Icon` | 16 px inline SVG in `currentColor`, `aria-hidden`. Names in `ICON_NAMES`. Add icons there, on the 16 px grid, 1.5 px strokes. |
| `Select`, `TextInput`, `Checkbox` | Native controls with the field style. `label` with `layout` stacked (forms) or inline (toolbars). |
| `Tabs` | WAI-ARIA tabs with automatic activation; the panel is a render function. |
| `Card` | `as`, `pad`, `elevation` 1 or 2, `edge` violation or warning. |
| `Stat` | Label, value, unit. Renders dt and dd: put stats in a `<dl>`. |
| `Chip` | Tone ok, warning, violation, muted, or accent; `shape` adds the status shape. |
| `Status` | Inline shape and coloured text for a status inside a sentence. |
| `Tooltip` | Hover (400 ms) or keyboard focus; Escape dismisses; describes its trigger. Never put essential information only in a tooltip. |
| `ScrollFade` | A scrolling box with a "More below" strip under it (never over it) while content continues, so a cut-off line never reads as the end and no control is covered. Set `--fade-bg` when it sits on a surface other than `--surface`. |

| `BottomSheet` | Modal `<dialog>`: from the bottom edge below 640 px, centred above. Escape, the close button, or the scrim close it. |
| `ViolationMarker` | Diamond button on a track (the scrubber). |
| `Kbd` | A key. |
| `Board` | The yard's panel as a surface (`--yard-panel`, edged with unlit track) for indicators, lamps, and flaps: the evidence figures, the hunt's seed board, the How it works legend. |
| `Nameplate` | A name on a plate, as on the yard's panel: the product's name, page titles (`as="h1" size="lg"`), card headings, worker rows (`size="sm"`). Capitals by CSS only. |
| `Lamp` | A colour-light signal in its housing, then its word: `aspect` clear (completed, detected), caution (in progress, partly), danger (failed, violation, not detected), reversed (money put back), lit (happening now, white as a lit track), dark (not run). Never without a word nearby. |
| `Flap` | A figure on a split-flap board, one flap per character; reads as plain text. For the evidence figures. |
| `Hotspot` | A control over one part of a canvas drawing, clear until pointed at, focused, or chosen: `onShow` on focus and on a choice (tap, click, Enter, Space), `onPoint` on pointer hover where given, `onChoose` after a choice. The Guide's legend lays one over each element of the yard; on a phone it leaves out `onPoint`, so scrolling a part under a still pointer does not change the explanation, and a chosen part's words show in a sheet above the tab bar with the ringed part kept in view above it. |
| `Loading` | A view's code on its way: its nameplate and lamps lighting in turn; `role="status"`. The fallback of every view loaded on demand. |

The plates, lamps, and flaps use the yard's tokens (`--yard-*`), so they
read as the same objects as on the yard's panel; a lamp's aspect is drawn
on a housing of `--yard-panel`, the pair the contrast test checks.

## Navigation

From 768 px the views are links in the top bar. Below 768 px the same
`<nav>` becomes a bottom tab bar of five equal columns, icon over the same
label (one name per view: Bugs, Guide), which fits one line at 360 px
(`e2e/recorder.spec.ts` checks 360 and 390 px). The top bar keeps the brand,
the shortcuts button, and the theme button.

## Motion

Rules are in the comment at the top of `tokens.css`. In short: 150 to 250 ms
(`--dur-fast`, `--dur-base`, `--dur-slow`), opacity and transform only, used
to show cause and effect (a press, a sheet arriving, a tab indicator moving,
a tooltip tied to its trigger). Under `prefers-reduced-motion: reduce` the
durations are 0 and CSS animations stop; JavaScript checks
`useReducedMotion()` and must not animate either.
