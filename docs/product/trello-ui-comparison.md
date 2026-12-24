# Board UI: Trello compared with Lanefold (2026-12-23)

Why: the CEO finds the board screen does not look like Trello. This compares the two, part by part, from the live
pages (computed styles read in the browser), and lists what to change.

How it was measured: Trello in a signed-in account, dark mode (the account's setting, left unchanged); Trello's
light-mode values come from its own stylesheet tokens (`html[data-color-mode="light"]`). Lanefold: `localhost:4321`,
board "Sprint board", dark mode, plus a light-mode preview in the page only. Nothing in either account was changed.

Rule for the redesign: look and work LIKE Trello, never copy Trello itself: no Trello or Atlassian logo, name, font
(Atlassian Sans is theirs), icons, illustrations or photos. Layout, density, colour logic and behaviour are fair to match.

## 1. The verdict in one paragraph

The board's **geometry already matches** (272 px lists, 12 px list corners, 8 px card corners, 8 px gaps, 8 × 12 px
card padding, 2-column card panel). What makes it look "not Trello" is the **colour system and the frame around the
board**: our lists are dark glass in every theme (black at 72 % over the board colour, so on the default mint board
they turn muddy grey), the app keeps a 256 px sidebar and a 60 px page-title bar around the board, the board's name and
actions are not on the board, labels are colour bars without text, and the type is looser (22.4 px lines, 15 px body).
Trello: opaque light-grey lists with white cards (light) or near-black lists with grey cards (dark), a full-width board
under one thin global header, a translucent board header carrying the name and every board action, text labels.

## 2. Part by part

| Part | Trello (measured) | Lanefold now | Change |
|---|---|---|---|
| **Page frame** | 48 px global header (`#1F1F21`, 1 px bottom line); NO sidebar on a board; board is full width | 256 px sidebar + 60 px topbar with the page title; the board sits inside | On a board: sidebar collapsed by default (open on demand), topbar 48 px. The board fills the window |
| **Global header** | logo · wide centred search (~640 px) · blue "Create" · notifications, help, avatar | page title left; theme, bell, search icon, avatar right | Centred search field, a primary "Create" button, page title moves into the board header |
| **Board header** | 56 px bar over the background: `rgba(0,0,0,.24)` + `blur(6px)`; board name 16 px / 650 white (click to rename); view switcher; right: member faces, power-ups, automation, filter (with count + "Clear all"), star, visibility, Share (light button), ⋯ menu | no board bar: name in the app topbar; a separate solid dark card on top with Filter · Saved filters · faces · Share; star, views, select, chat, settings in a floating bottom bar | ONE translucent board header: name (inline rename) · view switcher · faces · automation · filter · star · visibility · Share · ⋯. Bottom bar keeps only the view tabs (as Trello's Inbox · Planner · Board · Switch boards) |
| **Board background** | photos (Unsplash) and gradients; colour fills the whole window | solid colours, gradients, own upload; the QA board is pastel mint `#DCFCE7` | A default gradient (blue/purple family) for new boards; a curated set of gradients and free-licence photos in the picker; pastel solids last |
| **List** | 272 px, radius 12, padding 0 0 4; **light: opaque `#F1F2F4`**, dark: `#101204`; shadow `0 1px 1px` + `0 0 1px`; height capped to the window, cards scroll inside (thin scrollbar) | 272 px, radius 12; **`black 72%` glass + 10 px blur in both themes**; coloured lists `lane 38% + black` | Opaque lists from theme tokens: light `#F1F2F4`-like, dark near-black. Glass only as an option. Coloured list = the list colour's subtle tone (light) / dark tone (dark) |
| **List header** | padding 8 8 0; title 14 px / 600; card count right, collapse ⇥⇤, ⋯ (32 px buttons, radius 8) | same parts (title 14/600, count, collapse, ⋯) | Keep; match colours to the new list tokens |
| **Card** | radius 8; light: white `#FFFFFF`, dark: `#242528`; shadow `0 1px 1px #1E1F2140, 0 0 1px #1E1F214F`; padding 8 12 4; text 14/20; min height 36; gap 8 | radius 8; dark `oklch(.31 .012 255)`, white in light; padding 8 12; text 14 / **22.4**; title starts with **`#2`** | Line height 20; hide the card number on the face (setting "Show card numbers", off by default); tokens for card bg and shadow |
| **Card hover** | 2 px ring in focus blue (`#4688EC`); a round "complete" check appears before the title; pencil button top right (28 px round) | green ring, round check, green pencil | Keep the behaviour; ring and pencil in the brand colour or neutral (see decision 3) |
| **Labels on a card** | full text pills: 24 px tall, radius 4, 12 px text, padding 2 + 0 4; light: subtle tint bg (`#BAF3DB`, `#F5E989`, `#FFD5D2`, `#CFE1FD`, `#EED7FC`…) + dark text; dark: deep tint + bright text; click toggles to 40 × 8 bars | **40 × 8 bars only, no text**, saturated `#EF4444` | Text labels by default, Trello-style subtle palette (light and dark), click to collapse to bars (remembered per person) |
| **Badges** | 12 px, 24 px tall, radius 4, icon + number: description, comments, attachments, checklist `0/6`, due chip (red when overdue), watch, custom fields | same set | Keep; match sizes (24 px, 12 px) |
| **Members on a card** | 24 px round avatars, right-aligned, stacked | 24 px avatars | Keep |
| **Cover** | image across the top, radius 8 8 0 0 | supported | Keep |
| **"Add a card"** | footer row: + Add a card (32 px, radius 8, 500) · "create from template" icon; composer = card-shaped textarea + blue "Add card" + ✕ | footer "Add a card" | Add the template icon; primary "Add card" button style |
| **"Add another list"** | 272 px, 44 px, radius 12, `rgba(255,255,255,.24)`, white text | "Add a lane", grey | Same style; wording "Add another list" |
| **List menu** | ~300 px popover, centred title "List actions" + ✕; plain text rows; 10 colour swatches; Automation; Archive | similar menu | Match the layout (title, sections, swatches) |
| **Card panel** | 1080 px, radius 12, 2 columns (content · 448 px comments panel); list pill in the list's colour; title 28 / 650; filled grey action chips (Add, Dates, Checklist, Attachment); section heads 12 / 600 subtle | ~1000 px, 2 columns, list pill in brand green, title 30 / 700, outlined chips | Close already: filled neutral chips, list pill in the list's colour, 12 px section heads, 1080 px max |
| **Filter state** | a banner "This board currently has filters applied · Clear filters" under the header; count badge on the filter button | count on the Filter button, "Clear all" | Add the banner |
| **Loading** | translucent list-shaped skeletons over the background | (check) | List-shaped skeletons |
| **Type** | Atlassian Sans, 14 / 20 everywhere | Inter, body 15 / 24, app 14 / 22.4 | Keep Inter (free, near metrics); 14 / 20 on the board, 12 / 16–20 for small text |
| **Words** | "list", "card", "board" | "lane" in 92 English strings | "list" everywhere in the UI (code names may stay `lane`) |

## 3. What to do (proposed order)

1. **One board stylesheet with tokens** (prerequisite). The list style is set in five files that override each other
   (`app.css`, `design.css`, `boards/trello.css`, `boards/polish.css`, `responsive.css`, 2,472 lines). Replace with one
   `board.css` on a small token set (`--list-bg`, `--card-bg`, `--card-shadow`, `--label-*`, light and dark), so the rest
   is a change of values, not another layer.
2. **Colours**: opaque lists and cards per theme (section 2), subtle label palette, coloured lists as tints.
3. **Frame**: full-width board (sidebar collapsed on boards), 48 px global header with centred search and "Create",
   a translucent 56 px board header holding the name and every board action; the top card goes.
4. **Card face**: text labels (click to collapse), 20 px lines, card numbers off by default, hover as Trello.
5. **Backgrounds**: a default gradient and a curated picker (gradients plus free-licence photos).
6. **Words**: "lane" → "list" in all 20 catalogs.
7. **Card panel and menus**: filled chips, list-coloured pill, list menu layout, filter banner, list skeletons.

Effort guess: 1 to 1.5 weeks for 1 to 4, then 3 to 4 days for 5 to 7. Every step keeps contrast checks
(`tests/contrast.test.ts`) green, RTL, keyboard drag and the 20 languages.

## 4. Decisions for the CEO (before building)

1. **Default theme**: light (Trello's default, and what most people picture) with dark as a choice? Recommended: yes.
2. **Sidebar on boards**: hidden by default with a button to open it (Trello), or kept? Recommended: hidden by default.
3. **Brand colour**: keep Lanefold green for buttons, focus and selection, or move to a blue like Trello's?
   Recommended: keep green (our identity; layout and density make it feel like Trello, the colour keeps it ours).
4. **Labels**: text labels by default? Recommended: yes, click to collapse.
5. **Card numbers on the face**: hidden by default? Recommended: yes, a board setting to show them.
6. **Words**: "list" instead of "lane"? Recommended: yes.
7. **Photo backgrounds**: a curated free-licence set shipped with the app? Recommended: yes, 8 to 12 photos plus gradients.
