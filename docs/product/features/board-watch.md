# Board watch (roadmap item 15, gap K4)

Branch `feat/board-watch`. Lanefold already lets people watch a card and a list. This adds watching a whole board, like
Trello's board watch.

## What

- Anyone who can read a board can **watch** it, viewers included. The flag is theirs alone: watching never changes
  what anyone else sees or hears about.
- A board watcher gets the **same in-app notifications a card watcher gets, for every card on the board**. That
  includes cards made after they started watching:
  - `comment`: someone else commented on a card on the board.
  - `card_moved`: someone else moved a card to another list, or moved a card here from another board.
  - `card_due`: the due date changed. `card_done`: a card was completed.
  - `card_member`: someone was assigned to a card.
  - `card_created` (new): someone else added a card to the board. A multi-line paste of up to 20 cards sends one
    notification, linked to its first card. Cards added one by one are merged too: no second `card_created` while
    the watcher still has an unread one from the same person on the same board from the last hour.
- **Never your own actions.** Each person is told once per event, even when they also watch the card. (Watching a list
  sends no notifications today, so it can't double one.)
- The toggle is an eye button in the board header, right after the star. Its name and tooltip are always "Watch board";
  `aria-pressed` (and the pressed look) carries the state. A short toast confirms each change. There's no Undo: pressing
  it again undoes it.

## What not

- No new email. Notification emails still cover only mentions and assignments (`EMAIL_KINDS`,
  `src/server/jobs/notification-email.ts`), so board-watch notifications show only in the bell, as card-watch ones do.
  No new job or schedule.
- Scheduled reminders stay with the people on the card: due soon, stale cards and the morning digest. Watching a
  board doesn't add them for every card.
- Settings › Notifications doesn't list the boards you watch. You can't set per-kind choices for a watch.
- Watching a list still sends nothing (existing gap, unchanged).
- No watch toggle in the sidebar's board menu or on the boards page.

## Data

Migration `20261229130000_board_watch` adds one table and nothing else:

| Column | Type | |
| --- | --- | --- |
| `board_id` | int | FK `boards`, `ON DELETE CASCADE` |
| `user_id` | int | FK `users`, `ON DELETE CASCADE` |
| `workspace_id` | int | the board's workspace, written by the route (for the cleanup) |
| `created_at` | timestamptz(3) | |

- Primary key `(board_id, user_id)`. It keeps one row per person and board, and it is the fan-out's index ("the
  watchers of this board").
- Index `(user_id, workspace_id)` serves the cleanup when someone leaves a workspace. It also covers the `user_id`
  foreign key.

## Route

`PUT /site-api/boards/:id/watch` with `{"watching": true | false}` answers `{"watching": <the value>}`.

- Guards: `validator → withViewer → requireAuth → withDb`, then read access to the board (`boardFor(..., 'read')`, so
  archived boards and read-only workspaces are allowed). No access, or a missing board: 404. Signed out: 401. A body
  that isn't exactly a boolean `watching`: 422.
- Idempotent: watching uses `ON CONFLICT DO NOTHING`, and unwatching deletes zero or one row.
- **The read-only demo admin is refused** with 403 (ROADMAP D11). This is a new write that needs only "signed in"
  plus board access, so it checks the demo role itself, as `docs/agent/store-apps.md` says (`src/server/demo-guard.ts`).
- `GET /boards/:id` gains `board.watching` (the viewer's own flag). It is read in the same round trip as the star.
- The account export (`/account/export`) gains a `boardWatches` list.

## Notifications (how the fan-out works)

`watchersToTell()` in `src/server/card-watch.ts` already decided who hears about a change to a card. It now reads the
card's watchers **UNION** the board's watchers in one statement. The UNION removes duplicates, and the same statement
re-checks every person's current access:

- an active user;
- a seat on the board, or a workspace member on a board they can see without one (private boards: owners and admins
  only);
- only the owner, on a personal Inbox board;
- not the actor and not anyone excluded;
- at most 100 people.

A board watcher counts only while the board **is not archived**. Past 100 people, the card's own watchers come first,
then the board's (each person is ranked by why they are told, then by id). `notify()` then applies its usual checks:
the workspace must not be archived, and the per-hour caps.

**Separate hourly budgets.** The per-hour caps (20 from one person, 200 in all) now count two groups apart: mentions
and assignments (`PRIORITY_KINDS` in `notifications.ts`, the kinds that ask you to act and are emailed), and every
other kind. A flood of watch notices (new cards, moves, comments, due dates) can never use up the budget of a mention
or an assignment, and watch notices stay capped among themselves as before.

- Every existing caller of `notifyWatchers()` covers board watchers with no change: card move, move to another board,
  due date, done (panel and quick edit) and assign.
- The comment route reads `watchersToTell()` in place of the raw `card_watchers` rows, so board watchers hear about
  comments too.
- The add-card route calls `notifyWatchers(..., 'card_created')` after the answer, in the same step as Flows and
  before them, so a flow that moves the new card to another board can't lose the notice. A new card's only card
  watcher is its maker, so only board watchers are told. The fan-out leaves out anyone who still has an unread
  `card_created` from the same person on that board from the last hour (one `NOT EXISTS` over their newest 200 unread
  notifications, index `(user_id, read_at, id)`).
- Still one query for the recipients and two for the insert, however many people watch.

## Losing access

- **Removed from the workspace**: their `board_watchers` rows in that workspace are deleted in the same transaction
  (`removeFromWorkspace`, `members.ts`).
- **Lost a private board** (seat removed): the row is deleted with their other traces on that board (`dropBoardTraces`,
  `board-members.ts`).
- **Board made private without them**: the row stays, but the fan-out's access check skips them. They hear again only
  if they get a seat, or if the board goes back to workspace visibility. That is the same rule card watchers follow.
- Board or account deleted: cascade.

## UI

- `src/app/boards/board-screen.tsx`: the eye `IconButton` in the header, hidden on an archived board.
- `src/app/boards/actions.ts` `setWatching()`: optimistic. Writes run one after another, like the star, and only the
  latest toggle's answer (or failure) touches the button, so a quick double click never flips it back. A failure puts
  the old flag back and shows the error in a toast.
- `src/app/notifications/panel.tsx`: the `card_created` line, "{name} added a card to a board you watch".
- Strings in all 20 catalogs: `boards.watch`, `boards.watchOn`, `boards.watchOff` and `notif.kind.card_created`.

## Plan gating

All plans, Free included (D6).

## Edge cases

- **Watching an archived board** is allowed (the route reads with `allowArchived`) but tells no one. The header hides
  the toggle there.
- **A guest** seated on the board can watch it and hears about it while the seat lasts.
- **Many watchers**: the fan-out stops at 100 recipients per event, the cap `notify()` already has.
- **A card moved to another board** tells the target board's watchers (the card now lives there), not the source's.
- **Flows, recurring cards, imports and copies** make cards without the add-card route, so they send no
  `card_created`. Later changes to those cards notify as usual.

## Decisions (settled before the build)

1. **Who**: anyone who can read the board, viewers included, may watch it, for themselves only.
2. **Where**: a Watch / Watching toggle (eye icon, `aria-pressed`) in the board header's actions. Its state comes with
   the board read (`watching`, the viewer's only). No Undo; a short toast confirms.
3. **What notifies**: the events a card watcher gets today, for every card on the board, including new cards (a new
   `card_created` kind). Never your own actions. One notification per person per event, even when they also watch the
   card or the list. Archived boards notify no one.
4. **Delivery**: in-app notifications and emails exactly as the person's settings and the existing email batch
   already do. No new email type, no new job.
5. **Access**: losing access stops notifications (the fan-out checks current access in its query). Board-watch rows
   are deleted where card watching is cleaned up when someone is removed.
6. **Storage**: a new table `board_watchers` (`board_id`, `user_id`, `workspace_id`, `created_at`), unique on (board,
   user). The primary key is the fan-out's index; `(user_id, workspace_id)` serves the cleanup. Cascades on board and
   user delete.
7. **Route**: `PUT /boards/:id/watch` with `{watching: boolean}`, idempotent: signed in, read access (else 404). The
   demo admin is refused (D11), with a test.
8. Settings › Notifications gets no list of watched boards in this PR.

## Tests

- `tests/integration/board-watch.test.ts`:
  - watch, unwatch and repeating either; the board read shows `watching` for the viewer only;
  - a bad body gets 422;
  - a viewer can watch;
  - another workspace, a missing board and a private board without a seat get 404; signed out gets 401;
  - the demo admin gets 403;
  - a comment, a move, new cards and a completion each notify a board watcher once, even when they also watch the card;
  - cards added one by one leave one unread `card_created` per watcher, board and person; reading it lets the next
    one through;
  - 20 adds and 20 moves don't stop a mention or an assignment from arriving;
  - past 100 people, the card's own follower comes first;
  - the actor is never told;
  - after removal from the workspace, after the board goes private, and after a seat is removed, nothing more arrives;
  - an archived board tells no one;
  - watching another board doesn't leak.
- `tests/integration/authz-matrix.test.ts`: the new route's row.
