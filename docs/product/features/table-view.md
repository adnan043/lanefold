# Table view (roadmap item 2, gap V2)

Branch `feat/table-view`. Decisions settled in the grilling of 2026-12-22 (Q1 to Q6, all answered "yes").
**Built 2026-12-22.** Code: `src/app/boards/views/table-view.tsx` (UI), `view-logic.ts` (rows, sort, cap, loading),
`GET /boards/:id/field-values` in `src/server/routes/card-fields.ts`. Where the build differs from the first draft,
this file says what was built (marked "Built:").
Reference only (D8): the Table view deleted in commit `1ff35c1` (`git show 1ff35c1^:src/app/boards/views/table-view.tsx`).

## What
A third board view, **Table**, in the board's bottom toolbar next to Board and Calendar: every card of the board as a
sortable row, with quick edits, filters and bulk actions.

## What not
- No workspace-wide table across boards (Q1): a later item.
- No column picker, no column resize, no saved column sets (Q6).
- No inline editing of title, labels, assignees or custom fields (Q3): those open the card panel.
- No grouping (swimlanes are item 4) and no totals row.

## Columns (Q2)
`#` · Title · List · Due · Start · Labels · Assignees · Priority · Checklist (`3/5`) · Comments · one column per
custom field, in the board's field order. Phones show Title, List and Due only (`hideOnMobile`) (Q6).
- Built: on a phone the List and Due cells carry their own small label (the kit's phone card labels only plain-text
  headers, and these headers are sort buttons). A tick column comes first for people who can write.
- Built: the table sits on the card surface (`var(--card)`), so it stays readable on a dark or photo board background.
- Archived cards never show; completed cards show with a "Done" mark on the title.
- Sorting: every column but Labels and Assignees sorts by its value; Labels and Assignees sort by their first name.
  Empty values (no due, no field value) always sort last, both directions. Ties keep board order (list, then position).
  The default sort is List (board order).

## Editing (Q3)
- **List**: a select; changing it moves the card to the END of that list (`moveCardAfter`, the board's own move with
  its undo toast and rollback). WIP limits are checked as on the board.
- **Due**: a date field; **Priority**: a select. Both through the board's `updateCard` (`PATCH /cards/:id`).
  Built: `updateCard` now settles with `true`/`false`, so the cell shows "Saving…" then nothing, or "Not saved"; the
  board's failure bar says why with "Try again". The date picker refuses a due day before the card's start day.
- Each edit shows its pending state on the cell, then the result; an error shows in words on the cell and rolls back.
- Title (a button) opens the card panel, as everywhere else. A viewer (read-only role) sees plain text, no controls.

## Loading (Q4)
- Opening the table loads every remaining page of every list (the board's own lane paging, `use-lanes-loaded.tsx`),
  up to **1,000 cards**. Past that: "Showing the first 1,000 cards of this board. Open the Board view to see the rest."
  (Built: the filter works on the cards loaded, so it cannot reach past the cap; the notice says so.)
  A next page that failed is not asked again on every sync: "Some lists could not be loaded." with "Try again".
- While pages load: a quiet "Loading more cards…" line; the sort covers what has loaded.
- Rows are windowed (`DataTable` `virtualize`), so 1,000 rows stay smooth.

## Custom field values (Q2): the one new route
`GET /site-api/boards/:id/field-values` → `{fields: [{id, name, type, options}], values: {[cardId]: {[fieldId]: value}}, partial, rev}`
(Built: values keyed by card, then field, the smallest answer; a card with no values has no key.)
- Guards: `withViewer → requireAuth → withDb`, then the board read's own access rule: the visitor's workspace
  membership or board seat is IN the query (another workspace's board, a private board without a seat, someone
  else's inbox → 404). No site permission: like every board read, access is the workspace role or board seat.
- Two round trips: (1) the board, its access columns and its fields with their options in ONE query; (2) ONE values
  query (`field_id IN` the board's fields, the card open and on this board; index `card_field_values(field_id, card_id)`),
  bounded to 1,000 cards × the board's fields (at most 20); `partial: true` when the bound was hit, and the last card,
  possibly cut, is left out so every card comes whole. `Cache-Control: private, no-store`; keyed to `board.rev` on the
  client (refetched when the board changes; the old answer stays on screen meanwhile).
- Read only: no write route is added, so the demo admin rule has nothing new to refuse (D11).

## Filters and bulk actions (Q5)
- The table shows the board's filtered cards. Built: it takes the board data and the filter's `matchFn` (as the
  Board view does), not `filteredData`, so it loads pages by the real lane sizes; an empty result offers "Clear filters".
- A checkbox per row (and "select all shown") feeds the board's existing selection and bulk bar (`selection.ts`,
  `bulk-bar.tsx`): move, label, assign, archive, exactly as on the board. Built: "select all shown" ticks up to the
  bulk cap (50, with the usual message past it); a second click clears; switching views clears the ticks.

## Remembered (Q6)
The sort, per person per board, in `localStorage` next to the chosen view (`viewStorageKey`).

## Plan gating
Every plan, Free included (D6).

## Languages
Column names, the sort labels for screen readers, the empty state, the 1,000-card notice and "Loading more cards…" in
all 20 catalogs (non-English are drafts, like the rest).

## Edge cases
- A card moved or edited by someone else: the board's sync updates the cached board, and the table re-renders from it.
- A custom field deleted while the table is open: its column goes at the next `field-values` read (keyed to `rev`).
- An empty board, or a filter that matches nothing: the kit's empty state, with "Clear filters" when a filter is on.
- Keyboard: the sort buttons, the title buttons and the cell controls are reachable in order; sort state is announced.

## Tests
- Pure (`tests/board-views.test.ts`): rows from lanes (archived out), each column's sort with empties last both ways,
  stable ties, the 1,000 cap.
- Integration: `GET /boards/:id/field-values` answers the board's values; another user gets 404; a private board
  without a seat gets 404; a guest seated on the board gets it; the `partial` flag.
- Browser: switch to Table, sort, change a list, a due date and a priority, select rows and use the bulk bar.
