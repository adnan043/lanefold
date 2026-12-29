# Flow metrics (roadmap item 17, gaps R2 and R3)

How work moves through a board's lists over time, and how long cards take. A "Flow" section at the bottom of the board's
Dashboard view, for boards in Pro and Team workspaces (D6). No agile layer (D2): only lists, cards and dates.

## Decisions (2026-12-29)

| # | Question | Answer |
| --- | --- | --- |
| 0 | Is the history complete? | Checked every way a card changes list or is archived (below). Bulk move, archive and restore and the list's "Move all cards" and "Archive all cards" wrote one summary row and no row per card: fixed. |
| 1 | Where | A "Flow" section below the Dashboard's panels (one panel, full width). Free workspaces see a short locked state with "See plans" for owners and admins (the server computes nothing). |
| 2 | Cumulative flow | Open cards in each list at the end of each day, 14, 30 or 90 days (default 30). Stacked bands in board order: the first list on top, then the next, and a **Completed band at the bottom** (green). Completed = cards of this board completed since the window began (archived or not), so it only grows. Named "Completed", not "Done", because many boards have a list called Done. Only the board's open lists are shown. |
| 3 | Cycle and lead time | For cards completed in the window. Lead = created → completed. Cycle = first move out of the board's first list → completed; a card created straight into a later list starts at its creation; a card completed without ever leaving the first list has **no cycle time** and is counted apart ("Not counted: 3 …"). Median, 85th percentile and count, in days with one decimal, and a histogram (0–1, 1–2, 2–4, 4–7, 7–14, 14–30, 30+ days). |
| 4 | How it is computed | On read from the activity history, no snapshot table and no job. Only the rows inside the window are read (a partial index); a card's list before its first move in the window is that move's `from`. Two aggregate statements and the list read, side by side: one round trip. Cached 10 minutes in the Site Cache. |
| 5 | Route | `GET /boards/:id/metrics?window=&today=&tz=`. Read access to the board, else 404. Free → 403 `plan_feature` (the existing plan-gate code). No new write route. |
| 6 | Time zone | The viewer's browser zone (`tz`), as the Dashboard counts "today" from the browser. Day boundaries are midnight there. |
| 7 | Completion | `cards.completed_at` (the card's tick, its latest completion). A card completed, reopened and completed again counts from its last completion. |
| 8 | Plan rule | `entitlements.features.flowMetrics`: the workspace's plan row ranks at least as high as Pro's (so a new higher plan has it too), or billing is `FREE_FOR_ALL`. It follows the resolved plan row: a workspace whose plan row is missing falls back to Free limits and is locked, whatever its plan name says. |
| 9 | Reorder | A move inside one list (`{from: X, to: X}`) is not a list change: it never starts the cycle time. |

## The history it reads (precondition, checked 2026-12-29)

| Path | Row per card before | Now |
| --- | --- | --- |
| Single move (`POST /cards/:id/move`) | `card.moved` {from, to} | unchanged |
| Flow action "move" (`flows/engine.ts`) | `card.moved` {from, to, flowId} | unchanged |
| Move to another board | `card.moved` {fromBoard, toBoard, from, to} on both boards | unchanged |
| Bulk move (`POST /boards/:id/cards/bulk`) | only `cards.bulk` {cardIds} | + `card.moved` {from, to, partOf: 'cards.bulk'} per moved card |
| Bulk archive / restore | only `cards.bulk` | + `card.archived` / `card.restored` {partOf: 'cards.bulk'} per card |
| List "Move all cards" (`POST /lanes/:id/move-cards`) | only `lane.moved` {laneId, toLaneId, cards} | + `card.moved` {from, to, partOf: 'lane.moved'} per card |
| List "Archive all cards" | only `lane.updated` {archivedCards} | + `card.archived` {partOf: 'lane.updated'} per card |
| Single archive / restore | `card.archived` / `card.restored` | unchanged |
| Create, copy, recurring copy, import | `card.created` + `cards.created_at` | unchanged (the list it was created in is the first move's `from`, or its list now) |
| Complete | `card.updated` {fields: [completed]} + `cards.completed_at` | unchanged |

The per-card rows are written in the same statement as the change (set based, from its `RETURNING`), so a refused move
writes none. The board activity feed skips rows with `partOf` (the summary row already says it once); the card's own
history shows them. Older bulk and list moves (before this change) have no per-card row: those cards are counted in their
current list for that time, and an archive without a row counts at `cards.archived_at`.

## Route

`GET /boards/:id/metrics?window=14|30|90&today=YYYY-MM-DD&tz=<IANA zone>` (`src/server/routes/board-metrics.ts`):
`validator → withViewer → requireAuth → withDb → noStore`.

- `window` from the fixed set (default 30); `today` a real day within 2 days of the server's date (default the server's
  UTC day); `tz` an IANA zone the runtime knows, in its canonical spelling (`europe/berlin` → `Europe/Berlin`, so case variants share
  one cache entry; default UTC; one Postgres does not know is also a 422). Else 422.
- Access: `boardFor(..., 'read')`: another workspace, a private board without a seat, someone else's Inbox → 404 (never
  403: no oracle). Members, viewers and seated guests may read it. Signed out → 401.
- Plan, after access: `entitlements.features.flowMetrics` (decision 8). Else 403 `{error: 'plan_feature', upgradeAvailable}`
  and nothing is computed.
- Out (`FlowMetrics`, `src/lib/flow-metrics.ts`): `window, from, to, tz, days[]`, `lanes[{id, name, color}]` (open lists in
  board order), `cfd {series[{laneId, counts[]}], done[]}`, `lead` and `cycle` `{count, median, p85, histogram[]}`
  (+ `cycle.skipped`), `capped`, `computedAt`. No card titles, no people, no emails.

## Computation (`src/server/flow-metrics.ts`)

- **Per-day changes, one statement** (`flowDeltasSql`): the board's `card.moved` / `card.archived` / `card.restored` rows
  since the window began; the cards that can be open in it (on the board, not archived or completed before it, plus
  cards that left in it); for each card the moments its state changes (window start, creation, each row, completion),
  its list and archived state at each (window functions, no join back), then +1 / −1 per list and day when that changes,
  plus completions per day for the Completed band. The server only adds the running totals (`cumulativeFlow`).
- **Times, one statement** (`flowTimesSql`): the board's cards completed in the window, newest first, at most 2,000
  (`capped`); for each, its moves on this board up to completion by the index `activity (workspace_id, card_id, id DESC)`.
  Median and 85th percentile are linear between ranks (`percentile`, like `percentile_cont`).
- **Index**: `activity_board_flow_idx (workspace_id, board_id, created_at) WHERE kind IN ('card.moved', 'card.archived',
  'card.restored') AND card_id IS NOT NULL` (migration `20261229180000`, `CREATE INDEX CONCURRENTLY`).
- **Measured** (local Postgres, a board with 5,000 cards and 50,000 activity rows, 100,000 in the table): per-day changes
  21 ms (30 days) and 44 ms (90 days); times 3.5 ms and 11 ms. Without the index the activity read was a sequential scan of
  the whole table (it grows with every board); with it, 1,868 / 5,647 index rows.
- **Cache**: `flow:<board>:<window>:<today>:<tz>`, 10 minutes, nothing clears it. The answer has no viewer data, and access
  and the plan are checked from the database before the cache on every request. A move, completion or list rename shows
  within 10 minutes; the section says "Updated every few minutes".

## Screen (`src/app/boards/views/flow.tsx`, `flow.css`, `flow-logic.ts`)

- Heading "Flow" and a 14 / 30 / 90 days switch (`SegmentedControl`).
- Cumulative flow: an SVG of stacked bands (geometry in `d` attributes; a list's own colour through the CSSOM). A list
  without a colour gets a distinct hue in board order (blue, orange, magenta, teal, olive, red, violet, sky; then again),
  derived from the theme's accent with relative colours (`oklch(from var(--accent) l c <hue>)`), so it keeps the theme's
  lightness in light and dark; green is kept for Completed. Browsers without relative colours get shades of the accent.
  It shows the largest total and three dates as axis labels, a legend with today's number per list, and "Show
  numbers": a table of every day. The SVG's label also says today's numbers.
- Cycle time and lead time side by side: median, 85th percentile, cards, and the kit's `BarChart` histogram (its numbers
  are also in a hidden table).
- Loading, error (with Retry), "no lists", "no cards completed in this time range", capped and locked states.

## Approximations (known, accepted)

- Bulk actions and "Move all cards" / "Archive all cards" from before this change have no per-card rows: those cards count
  in their current list for that time, and an archive with no row counts at `cards.archived_at`.
- Archiving a list drops it from the chart, with its history: only the board's open lists are drawn.
- A card that was reopened counts as not completed (only its latest completion is known; reopened, it has none).
- A card that came from another board counts its cycle time from its creation there, not from its arrival.
- A card moved back into the first list and out again starts its cycle time at its first exit.

## Later

- An index `cards (board_id, completed_at)` (partial, completed cards) if boards grow far beyond 5,000 cards: the two
  reads of completed cards now walk the board's cards.
- The board feed reads past the `partOf` rows (up to 500 per "Move all cards") to fill a page; a partial index or a
  separate kind would avoid that if it ever shows in timings.

## Not in this version

Filters (by label or person), a scatter of completion dates, Monte Carlo forecasts, a workspace-wide view, export.

## Tests

- `tests/flow-metrics.test.ts`: query validation (canonical zones), day math, running totals, percentiles, the summary, `features.flowMetrics` and the
  chart geometry.
- `tests/integration/flow-metrics.test.ts`: the per-card rows of every path (and the feed and card history), the
  cumulative flow of a scripted history (create, single and bulk move, completion, archive), a card that left for
  another board, a reorder inside the first list, time zones, the cache, validation, the plan gate, authorization (member
  and viewer 200; private board without a seat, someone else's Inbox, another workspace, bad id 404; signed out 401).
- `tests/integration/authz-matrix.test.ts`: the route's row.
