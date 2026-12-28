# Board activity feed (roadmap item 3, gap K8)

What happened on a board, newest first, in one panel. Every change on a board already writes an `activity` row
(`prisma/schema.prisma`, model `Activity`, with `board_id`). Until now only a card's own history read them
(`GET /cards/:id/activity`). This adds the board-wide read and a panel to show it.

## Decisions (owner, 2026-12-28)

| Question | Answer |
| --- | --- |
| Where | An "Activity" item in the sidebar's Board group, under Archived cards. It opens a panel on the right, like the archive panel, with the board still beside it. |
| What | Every recorded change, each as a sentence with the card's title and the list names ("Ana moved Fix login from Doing to Done"). A comment shows as "commented on <card>", never its text. |
| Filters | None in this version. Newest first, 30 at a time, with "Load more". |
| Who | Signed-in people who can open the board: workspace members by the board's visibility, and guests seated on it. Not visitors on a public share link (the feed shows people's names). |
| Live | While the panel is open, a change on the board re-reads it (the board's existing realtime event; no new channel). |
| A row | A row about a card that is still on this board opens that card. |

Not in this version: filters, a workspace-wide feed (the Team plan's audit log is that), email digests of the feed.

## Route

`GET /boards/:id/activity?before=<id>`: guards `withViewer → requireAuth → withDb → noStore`.

- Access: `boardAccess()` (one query; the visitor's membership or seat is in its `where`). No access, a private board
  without a seat, another person's Inbox board, or a board in an archived workspace: **404**.
- One tagged `$queryRaw`: `activity` rows of the board (`workspace_id`, `board_id`, keyset `id < before`), newest first,
  31 rows to know if there is a next page. The index `activity (workspace_id, board_id, id DESC)` serves it.
  Names come in the same query by `LEFT JOIN`: the actor, the card, the lists of a move, a list, a label, a custom field,
  and the person a member change is about. Two round trips in all.
- **Nothing from another board leaks.** Every join to a card, list, label or field also matches `board_id` = this
  board. A card that moved to another board shows as "a card"; a move from another board names only this board's list.
- Out: `{items, next}`. Each item is built field by field (`shapeBoardActivity`, `src/server/board-activity.ts`):
  `id`, `kind`, `at`, `actor` (a name or null), `flow` (the Flow's name when a Flow did it), `card` (`{id, title}` or
  null), `from`, `to`, `list`, `label`, `field`, `person`, `count`, `action`, `away` (moved to another board), `here`
  (moved in from another board). Never the raw `meta`, never an email, never a comment's text.

## Panel

`src/app/boards/activity-panel.tsx`, a kit `Drawer` like the archive panel. Each row: the actor's avatar, the sentence
(`activitySentence`, `src/app/boards/activity-logic.ts`, one key per kind), and the time ("2 minutes ago", the exact
time on hover). Loading, empty ("Nothing has happened on this board yet."), error and "Load more" states. The panel
loads its code only when first opened.

## Edge cases

- A deleted person: "Someone". A Flow: "Flow ‹name›".
- A deleted card, list, label or field: "a card", "a list", "a label", "a custom field".
- A label with no name (colour only): "a label".
- Bulk actions write one row (`cards.bulk`): "Ana moved several cards (12)".

## Sample data

None added: the sample workspace in `prisma/seed.sql` has no members and only a public board, and the feed is for
signed-in people who can open a board, so sample rows would never show. No new write route, so nothing for the demo
admin to be refused.

## Tests

- `tests/board-activity.test.ts`: the row shaping (what may and may not leave the server) and the sentence for every
  kind.
- `tests/integration/board-activity.test.ts`: a member reads the feed with names and titles; a stranger, a member
  without a seat on a private board, and a signed-out visitor get 404 / 401; paging; a card moved to another board shows
  as "a card".
