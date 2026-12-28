# Trello-like board UI (CEO request, 2026-12-23)

Why: the CEO wants the board to look and work like Trello. The measured comparison is
`docs/product/trello-ui-comparison.md`. This file is what we build.

Rule: look and work LIKE Trello, never copy Trello itself: no Trello or Atlassian logo, name, font (Atlassian Sans),
icons, illustrations or photos. Layout, density, colour logic and behaviour are matched.

## Decisions (CEO, 2026-12-23)

| # | Question | Answer |
|---|---|---|
| 1 | Default theme | **Light** by default; dark (and system, high contrast) stay as choices in Settings |
| 2 | Sidebar on a board | **Hidden** by default, a button opens it. *Replaced on 2026-12-28: the sidebar is fixed on every page, board pages included ([fixed-sidebar.md](fixed-sidebar.md))* |
| 3 | Brand colour | **Blue, like Trello's** (light `#1868DB`, dark `#669DF1`), replacing the green |
| 4 | Labels on cards | **Text** labels by default; a click collapses them to bars (remembered per person) |
| 5 | Card numbers on the card face | **Hidden** by default; a board setting shows them |
| 6 | Wording | **"list"** instead of "lane" in every language (code names may stay `lane`) |
| 7 | Photo backgrounds | **Yes**: a curated free-licence set plus gradients |

Assumed (say if wrong):
- **A. Blue everywhere.** One brand: the app, the dashboard and the public site all turn blue (`--accent` in
  `src/styles/global.css` is shared). The logo mark follows the accent. The "green" accent stays in Settings for anyone
  who wants it.
- **B. Light for everyone now.** The site is not live yet, so every saved "system" theme becomes "light" (a migration on
  `user_profiles.theme_mode`, default `light`); people who picked dark keep dark.

## Build: two PRs (owner, 2026-12-23: "the look and the frame in the same PR, the polish in a different PR")

### PR 1, `feat/trello-board-ui`: the look and the frame (built 2026-12-23)
**Look**
1. **Board tokens** (`src/app/boards/trello.css`, the board's last-loaded sheet, rewritten): `--list-bg`, `--list-ink`,
   `--list-muted`, `--list-hover`, `--card-bg`, `--card-bg-hover`, `--card-ink`, `--card-muted`, `--card-danger`,
   `--card-shadow`, `--card-ring`, `--board-head-*`, `--add-list-*`, `--label-mix-*`; light on `.app-shell .lf-board`,
   dark under `data-theme='dark'` and the device-dark rule (kept equal by `tests/contrast.test.ts`).
   Light: lists `#F1F2F4`, cards white with the two-layer shadow, text `#292A2E`. Dark: lists `#101204`, cards
   `#242528`, text `#CECFD2`. Coloured lists: a 24% tint of the list colour over the list grey.
   The other four sheets are NOT cleaned up yet (their board rules are now overridden or dead): PR 2.
2. **Brand blue** (decision 3, assumption A): `--accent` family in `global.css` (light `#1868DB`, dark `#669DF1` with
   `#1F1F21` ink). The dark surfaces moved from green-greys to neutral greys (`#18191B` / `#1F1F21` / `#242528` /
   `#27282B`) to sit with the blue. The light field border mix went 78% → 82% so the blue keeps 3:1. Logo, favicon and
   app icons are blue (PNGs regenerated from the SVGs). `lib/brand.ts` follows. The "green" preset stays in Settings.
3. **Light by default** (decision 1, assumption B): `storedTheme()` falls back to `light`; "system" is now stored as
   `system` (so it is not taken for "never chose"); the pre-paint script in `layouts/App.astro` and the dashboard's
   `useTheme` draw light when nothing is stored; `user_profiles.theme_mode` defaults to `light` and migration
   `20261223090000_light_default_theme` turns every saved `system` into `light`.
4. **Card face.** 14/20 px titles; labels are 24 px text pills (a tint of the label colour with a dark shade of it as
   text, the reverse in dark); a click on any label shrinks all labels to 8 px bars and back, remembered in this browser
   (`lf:labels`, `boards/label-mode.ts`). The labels are out of the Tab order (their names are in the list's name).
   Card numbers are hidden unless the board's **Show card numbers** is on (`boards.card_numbers`, migration
   `20261223090100_board_card_numbers`, set with `PATCH /boards/:id {cardNumbers}` by a board admin, carried by the board
   answer and the change feed; switch in Board settings). The hover pencil is one 28 px white circle for mouse and touch.
5. **Default background**: a board with no chosen background (or the old near-white default) shows a blue gradient (CSS,
   no data change).

**Frame**
6. **Top bar** 48 px: the search field in the middle (opens the palette, Ctrl K), a blue **Create** (the New board
   dialog, workspace members and up), theme, notifications, avatar.
7. **Board pages**: the screen title is for screen readers only (the board header shows the name). *Until 2026-12-28 the
   sidebar was hidden on a board and opened as a drawer; it is now fixed there too ([fixed-sidebar.md](fixed-sidebar.md)).*
8. **Board header** (56 px, `black 56%`; 24% failed 4.5:1 for white text over pale backgrounds): name (rename in place
   for board admins), star, Private, Board / Table / Calendar | Filter (count, Clear all), Saved filters, Select, member
   faces, Share (the one light button), settings (Chat was there until it was removed on 2026-12-25). The top card and the floating bottom bar are gone.
9. **"This board has filters applied · Clear filters"** banner under the header while a filter is on.

Tests: `tests/contrast.test.ts` (blue in light and dark, neutral dark surfaces, every preset, the board tokens),
`tests/brand.test.ts`, `tests/soft-limit-prefs.test.ts` (light default, "system" kept), `tests/board-skeleton-cls.test.ts`
(the skeleton draws the header), `tests/rtl-contract.test.ts` (the pencil strip), `tests/integration/card-numbers.test.ts`
(admin on/off, change feed, 422, member and viewer 403, other workspace 404, signed out 401),
`tests/integration/workspace-settings.test.ts` (preference default `light`).

### PR 1, also on `feat/trello-board-ui`: Lanefold's own card mark, upright collapsed lists (built 2026-12-25)
The owner, after a design round (canvas "Lanefold board: design directions", round 2): "card fold is okay without
others change", and a collapsed list must stand upright as in Trello, not lie flat.
- **Card fold.** Every card's top inline-end corner is folded over, the fold in its list's colour (`--fold-neutral`
  grey for a list with no colour). The cut-away corner is painted in the list's own surface (`--lane-surface`), so the
  card keeps its shadow, hover ring and selected outline. Mirrors in right-to-left (`:dir(rtl)`); not on a held card
  (the drag overlay floats over other lists). Nothing else of that design round changed: lists, labels, font as PR 1.
- **Collapsed list.** A 40 px upright strip: expand button on top, the name running top to bottom (one line, cut with
  an ellipsis, full name in its tooltip), the card count under it. A click anywhere on the strip opens it; its expand
  button stays the keyboard way; a drag still moves it. While collapsed the name is not renamed in place and the list
  menu, flags and limit meter are hidden; all come back when it opens. Collapsing is still kept per browser.
- Test: `tests/card-fold-collapsed-list.test.ts`.

### PR 1, also on `feat/trello-board-ui`: the card panel follows changes live; a picture sits inside its comment (2026-12-25)
The owner, comparing a Trello card with ours: activity only showed after a refresh, and a comment with a picture came
out as two separate things.
- **Live.** Every write of the panel re-reads its activity (`cardActivityKey`, now one paged query, so a new row lands
  on top even after "Show more"). When the board sync (realtime event or poll) sees a change to a card whose panel is
  open, by anyone, it re-reads that panel and its activity (`refreshOpenCards` in `use-board-sync.ts`); a card whose
  rev the panel already holds (our own write) is left alone. A comment, custom field, move or attachment by someone
  else shows without reopening the card.
- **A picture in its comment.** The comment box's picture and paperclip buttons, and pasting into it, attach the file
  to the card and put it in the comment's text: `![name](attachment:12)` (shown in the comment) or `[name](attachment:12)`
  for any other file. The comment waits for its uploads. The Markdown renderer shows only the app's own attachments as
  pictures, through `/site-api/attachments/:id/view` (which checks the viewer's access); a picture from anywhere else
  stays a plain link (no tracking pixels).
- **Attachments** moved to the details column (left), as in Trello: a heading with "Upload files" once the card has
  files, compact rows with a thumbnail; nothing on screen while it has none.
- Test: `tests/card-comment-images-live.test.ts`.

### PR 2, `feat/trello-board-polish`: words, backgrounds, panel, menus, clean-up
Built so far (2026-12-25):
- "lane" → "list" in all 20 catalogs (decision 6), in the server's error messages and in two blog posts. Placeholders
  stay `{lane}` (a list's name, not a word). Each language uses its own word for a Trello list (ja リスト, ko 목록,
  hi सूची, sw orodha, vi danh sách…).
- Card panel: 1080 px wide (set in `design.css`'s `:root .cd-dialog .cd-panel`, the rule that wins; two weaker width
  rules in `trello-card.css` that never applied are gone). The list pill wears the list's colour, with black or white
  text from `readableOn()`; an uncoloured list keeps the grey button look. Quick actions stay outlined: Trello's current
  card back uses outlined buttons, not the filled chips of its older one.
- List menu: "Add card" first, opening that list's composer (the rest already matched Trello's layout). "Add a list"
  stays open after a save, ready for the next name, like Trello.
- Settings > Appearance: "Card labels", names or colour bars, by keyboard (radio cards); saved in this browser like the
  click on a card's label. Reset now goes back to light (decision 1), names and shortcuts on.
- Right to left: the double chevrons (collapse a list, the sidebar toggle, move all cards) mirror like single ones.
- Dead CSS deleted: the floating toolbar (`.lf-board-head`), the old filter row (`.lf-board-top`) and the drag grip
  (`.lf-grip`, no element has it any more) in `app.css`, `design.css`, `responsive.css`, `polish.css`, `a11y.css`,
  `trello.css` and `views.css`. The coarse-pointer 44 px rule now targets the new header (`.lf-bh`).
- Test: `tests/trello-board-polish.test.ts`.

Still to do:
- Background picker: gradients first, 8 to 12 free-licence photos (decision 7; each photo's licence and source recorded
  in `public/backgrounds/LICENSES.md`; downloading them needs the owner's OK).
- The remaining dark-glass lane rules in `design.css`, now overridden by `trello.css`; list-shaped skeletons.
- The public site's hero board picture in the new look.

## Not in scope
Trello's Inbox and Planner, power-ups, Atlassian account features.
