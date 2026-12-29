# Colour covers and card aging (roadmap item 6, gaps C9 and C18)

Settled in the grilling session of 2026-12-28 (all recommended answers). One PR, branch `feat/card-covers-ageing`.

## What

**Colour covers.** A card can have a colour cover instead of an image cover:

- Ten fixed colours: green, yellow, orange, red, purple, blue, sky, lime, pink, grey (`src/lib/card-cover.ts`). Each has
  a light and a dark shade (`src/app/boards/covers.css`), and text on a full cover is at least 4.5:1 in both themes
  (`tests/card-covers.test.ts`).
- Two sizes, picked per card: **strip** (a coloured band across the top of the card, the default) and **full** (the
  whole card is the colour, showing only its title, like Trello's full cover).
- One cover at a time: picking a colour removes the image cover, and making an image the cover removes the colour.
  "Remove cover" clears whichever is set. Removing a cover never deletes the image attachment.
- Set from a **Cover** button in the card panel's top bar. It opens a picker with Size, Colors, the card's images and
  Remove. The card's quick menu item "Change cover" opens the same picker. Every change is one card activity row
  (`card.cover`) and a toast with **Undo** (the panel's pattern for archive and move).
- Shows on the Board view (swimlanes too), in the card panel's top bar, and as a small colour dot before the title in
  the Table view. Calendar and Timeline are unchanged.

**Card aging.** A board setting, **Card aging** (Board settings, under Stale cards), off by default, separate from
the stale-card reminders. When on, a card that has sat in the same list fades in three steps:

| Step | Time in the list | Look |
| --- | --- | --- |
| 1 | 7 days | the card's background a third of the way to the list's colour; cover and labels a little paler |
| 2 | 14 days | two thirds of the way, paler again |
| 3 | 28 days | the list's colour, with a light "worn" stripe pattern |

- The clock is `cards.lane_entered_at` (the `cards_lane_entered` trigger resets it on every move and restore, as the
  stale reminders use). Editing a card does not reset it.
- **The text never fades**: only the surface, the cover and the labels do, so the title and meta keep their contrast
  (Trello's Power-Up fades the whole card, which fails WCAG 1.4.3).
- Each aged card shows a small badge such as "2w", and screen readers hear "In this list for 15 days".
- Done cards and cards in the board's last list never age. A full-cover card keeps its colour (its text colour is
  chosen for it) and only shows the badge.
- Board view only (swimlanes included). Hover and focus do not change it.

## What not

- No custom cover colours, no gradient covers, no full image covers (an image cover stays a picture across the top).
- No change to the stale-card reminders, the public share page, Calendar or Timeline.
- No per-person aging setting.

## Data

One migration, `card_covers_aging`, expand only:

- `cards.cover_color VARCHAR(8) NULL`, CHECK in the ten names.
- `cards.cover_full BOOLEAN NOT NULL DEFAULT false`.
- `boards.card_aging BOOLEAN NOT NULL DEFAULT false`.

No index: covers are read with the card row, and aging is computed in the browser.

## Routes

- `PUT /cards/:id/cover` (existing; write access to the card, as before) takes exactly one of:
  - `{attachmentId: number}`: an image attachment, ready, on the same card. Clears the colour.
  - `{color: "<name>", full?: boolean}`: a colour cover. Clears the image cover.
  - `{attachmentId: null}` or `{color: null}`: no cover.
  Anything else answers 422. The answer has the card summary (now with `coverColor` and `coverFull`) and
  `coverAttachmentId`.
- `PATCH /boards/:id` (existing; board admins) takes `cardAging: boolean`, like `cardNumbers`.
- Card shapes from the board reads (`GET /boards/:id`, the lane page, the changes delta, moves) and the card panel's
  summary gain `coverColor`, `coverFull` and `laneEnteredAt` (ISO). The board gains `cardAging`.

No new route, so no new demo-admin refusal is needed (D11). Both writes keep their board permission checks; another
user's card or board still answers 404.

## UI

- `src/app/boards/card-aging.ts`: the pure rule (`ageStep`, the badge's weeks), tested in `tests/card-aging.test.ts`.
- `src/app/boards/aging-context.tsx`: the board screen provides "aging on", the last list's id and the current time;
  each card reads it, so no props are threaded through lists and swimlanes.
- `src/app/cards/cover-picker.tsx`: the picker (a `Popover`), used by the panel's Cover button and the quick menu.
- `src/app/boards/card-aging-setting.tsx`: the switch in Board settings (the pattern of `card-numbers-setting.tsx`).
- Text in all 20 catalogs.

## Edge cases

- A card whose image cover attachment is deleted loses that cover (existing behaviour); a colour cover is unaffected.
- Copying a card keeps its colour cover (the copy is a new card in the same or another board; the names are global).
- An old client that sends `{attachmentId}` keeps working.
- Aging uses the browser's clock; a card that entered its list in the future (clock skew) counts as 0 days.
