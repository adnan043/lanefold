# Timeline view (roadmap item 5, V4)

The board's cards as bars on a calendar line, from their start date to their due date. It sits in the board toolbar
after Calendar.

## Decisions (owner, 2026-12-28)

- **Cards with one date** show as a one-day marker on that day (a due marker or a start marker). The creation day is
  never used as a made-up start. **Cards with no dates** wait in an "Unscheduled" tray beside the timeline; dragging
  one onto a day gives it that day as start and due.
- **Rows:** one row per card, in foldable sections by list, in board order. Lists with no dated card are left out.
- **Editing** (people who can write, board not archived): drag a bar to move both dates, drag its ends to change the
  start or the due day, drag a tray card onto a day. Every change has one Undo. Viewers only look; clicking a bar or
  a title opens the card.
- **Zoom:** Weeks (days, 9 weeks on screen), Months (weeks, 7 months), Quarters (months, 18 months), with previous,
  next and Today. The zoom is kept per person per board on this device.

Also: done cards stay, dimmed; the board filter applies to bars and tray; weekends are shaded in Weeks and Months; a
line marks today. A bar cut by the window's edge is squared off with an arrow on that side. A card whose dates are
outside the window shows "Show <date>" at that edge of its row, which pages there. Scale labels stay in view beside the
titles while scrolling.

## Saving

One request per change: `PATCH /cards/:id/details` with only the dates that changed (`startDate`, `dueDate`). That
route already checks write access and refuses a start after the due day in the same transaction, so no new route and
no migration. The screen checks the same order first and says so instead of sending.

A card with a due time keeps it: when its due day moves by N days the request also sends `dueAt` moved by N days on
the person's own clock (otherwise the `cards_due_time` trigger would clear the time and its reminder). Undo sends the
card's old `startDate`, `dueDate` and `dueAt` back.

The bar moves at once (the cached board is patched); a refused or failed save puts it back and says why.

## Keyboard

A bar is a button: Enter opens the card. Space picks it up to move; while held, Left / Right move it a day (Shift: a
week), S and E switch to changing the start or the due day, Space or Enter drops, Escape cancels. Each step is
announced. The tray's cards open with Enter; their dates are set in the card panel.

## Files

- `src/app/boards/views/timeline-logic.ts`: pure rules (spans, sections, window, scale, edits, the request).
- `src/app/boards/views/timeline.tsx`: the view (pointer and keyboard drags, the tray, the save and its undo).
- `src/app/boards/views/timeline.css`: logical properties only (in `tests/rtl-contract.test.ts`); right-to-left
  languages run the timeline from the right.
- `src/app/boards/actions.ts`: `setDates`, the save with its undo.
- `src/app/boards/views/view-logic.ts`, `view-switcher.tsx`, `board-screen.tsx`: the `timeline` view in the toolbar.
- `src/portal/ui/icon.tsx`: a `timeline` icon.
- Strings: `views.timeline`, `tl.*` in all 20 catalogs. The i18n and marketing guards no longer list the Timeline as
  removed.

## Tests

`tests/integration/timeline-dates.test.ts` (real Postgres): start and due in one request, the order refusal, a due time
kept only when it moves with its day, a viewer refused (403), another workspace not found (404).

`tests/timeline.test.ts`: spans for every kind of card, sections and tray with the filter, the window and scale per
zoom, weekends, placing and clipping, the day under a point, edits, the request, the order check, the due time shift.
