# Board views redesign: Dashboard, Workload and the archive panel (2026-12-28)

Why: the owner found the board's Dashboard, Workload and Archived cards screens plain and odd-looking. They asked to see
a prototype first. A design canvas showed two designs for each screen
(https://claude.ai/artifact/3v4eAs9MKgWE5EYcGG61EW), and the owner chose "B" for all three: the Dashboard with what needs
attention first, the Workload as a heat map, and the improved archive side panel.

Nothing about the data changes. "Done" still means a card whose done tick is checked, not a card in a list called Done.
The only server change is two more fields on the archived-cards read (below).

## Dashboard: needs attention first

- **Header**: "Dashboard" and a Back to board button.
- **Summary** (side column): the number of open cards, large, then Done (with its percent), Overdue, Due in 7 days,
  Unassigned and Lists over their limit. Each row with cards has a › button that opens the Board view with the matching
  filter (`showFiltered` in `board-screen.tsx`).
- **Needs attention**: open cards that are late or due within 7 days. Late cards come first (most late first), then by
  due day. Each card shows a date chip (the date, Today, Tomorrow or the weekday), its list and its first member, and
  opens the card. It shows 5, then "Show all N on the board" (the filter overdue + due this week, open only).
- **Cards per list**: one column per list in the list's own colour (`--bar`, set through the CSSOM, never `style=""`),
  with the count above. Lists over their limit are named in a note under the chart.
- **People**: open, overdue and done per person, busiest first (8 shown). A card with several members counts for each
  of them. A name shows that person's cards on the board. Unassigned is the last row.
- **Due dates**: Overdue, Due in 7 days, Later and No due date as bars. When most open cards have no date, a hint says
  to add dates.
- Lists or cards still loading: the same "load more" bar as before.

Logic: `dashboardStats(lanes, now)` in `src/app/boards/views/dashboard-logic.ts` (tests:
`tests/dashboard-logic.test.ts`). The day is the viewer's own calendar, from `now`. Overdue is the app's one rule
(`isOverdue`). The due-week chart and the "per assignee" bar list are gone.

## Workload: a heat map

- Rows are people. The columns are the lists that have open cards, then Open, Overdue, Due in 7 days and Estimate. The
  person column sticks while the table scrolls sideways.
- Each cell is shaded in 4 steps of the accent (`data-level`, `heatLevel` = the count / the busiest cell, rounded up to
  a quarter). The darkest step still has 4.5:1 text contrast. A legend runs from Fewer to More.
- A list header shows its colour dot, and `cards/limit` when the list is over its limit.
- Selecting a person shows their cards on the board, as before. The Unassigned row shows the cards with no member.
- Notes under the table: lists over their limit, the number of unassigned cards (with a Show button), and the person
  with the fewest open cards (when 2 or more people are shown and none are left out).
- Dropped from the prototype: a Cards/Estimate switch, because there is no estimate per list. Also a totals row,
  because people's numbers overlap when a card has several members.

Logic: `heatMax`, `heatLevel`, `shownLanes`, `splitEstimate` and `filterToPerson` in `workload-logic.ts` (tests:
`tests/workload-logic.test.ts`).

## Archive side panel

- A Drawer called **Archive**, with a one-line hint: hidden from this board, and Restore puts things back.
- A **Cards / Lists** switch with counts (`50+` while older pages are still on the server), and a search box. The search
  only covers the pages already loaded: every word must match, and case and accents are ignored.
- Items are grouped by when they were archived: **Today**, **This week** (the last 7 days) and **Earlier**. Each row
  shows its list's colour dot, the list's name and how long ago it was archived.
- **Restore** puts a card back. The row stays, greyed, with an **Undo** button that archives the card again. If the
  card's list is archived too, the row says so and offers **Restore list** instead.
- Archived lists get the same layout under the Lists switch. Archived boards (board settings) are unchanged.

Server: `GET /site-api/boards/:id/archived-cards` now also returns `laneId` and `laneColor`. It uses the same guards,
the same single query with an explicit `select` and the same keyset page. A colour that isn't a 6-digit hex is never
drawn.

Logic: `whenGroup`, `groupByWhen`, `matchesSearch` and `countLabel` in `src/app/boards/archive-logic.ts` (tests:
`tests/archive-logic.test.ts`).

## Shared

- `views.css`: the view sheet (`.lf-sheet` on the board's background) and the header (`.lf-vhead`) with its Back
  button, used by both views.
- Logical properties only: `views.css`, `dashboard.css` and `workload.css` are now in the guard in
  `tests/rtl-contract.test.ts`. Directional icons mirror through `icon-flip`.
- New catalog strings: `views.db.*` (17), `views.wl.*` (7) and `bx.archive.*` (15), in all 20 languages. The strings
  the old screens used and nothing reads any more are removed (`views.db.weeks`, `views.wl.barLabel`,
  `bx.archive.cardsHint` and others).
