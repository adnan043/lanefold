# Card links and mirror cards (roadmap item 9, gaps C11 and C16)

Branch `feat/card-links`. Like Jira's "relates to / duplicates" issue links and Trello's mirror cards: connect cards that
belong together, and show one card on another board without copying it. **Non-blocking only**: blocking dependencies
stay removed (ROADMAP D1).

## Decisions

1. **Links reuse `card_links`** (ROADMAP D10) with two kinds: `relates` (symmetric) and `duplicates` (one card duplicates
   another; the panel shows "Duplicates" on one card and "Duplicated by" on the other). Never `blocks`, and
   `cards.blocked_by_count` / `blocking_count` are not touched. One row per link: `relates` is stored lower id first, a
   pair key refuses a second link of the same two cards whatever the kind or direction. Links stay inside one workspace.
2. **Linking UI**: a "Linked cards" section in the card panel. "Link a card" opens a search (title or #number, the current
   workspace, only cards the person can read, through the workspace search route), a link type, and a Link button per
   result. Each link shows #number, title, board › list and Done / Archived, and opens that card. Remove has Undo.
   People who can write to the card's board add and remove links; they must also be able to read the other card. An
   activity row (`card.link_added` / `card.link_removed`) goes on both cards.
3. **A link to a card the viewer can't read** shows as "A card you can't open": no title, number or board name ever
   leaves the server for it. A deleted card takes its links with it (cascade); an archived one shows an Archived badge.
4. **Mirrors**: a mirror shows a card of board A on board B (same workspace), in one of B's lists. The face is the SOURCE
   card's, read live (title, labels, dates, done state, members, colour or image cover), with a mirror mark and
   "Mirrored from A" for screen readers. Opening a mirror opens the source card on its own board. The source panel
   lists "Mirrored on: B". Moving a mirror moves only the mirror; "Remove mirror" deletes only the mirror. An archived
   source (or a source in an archived list or board) hides its mirrors until it is restored; a deleted one removes them
   (cascade). A mirror is not a card, so it can't be mirrored.
5. **Who may mirror**: someone who can read A and write B. **Who sees a mirror's content**: a viewer on B who can't read A
   sees "A card you can't open", never A's data (in the board read and in the changes delta). A mirror counts toward B's
   display only: not B's card limits, card counts, WIP or card numbers. It is not in My Day, search (the source is), the
   iCal feed, the Table, Calendar, Timeline, Dashboard or Workload views, the public share page or exports: **Board view
   only**, including swimlanes (a last "Mirrored cards" row).
6. **Where**: the card panel's "Mirror to board…" (section button and the panel's ⋯ menu): pick a board and a list. Not
   in the card face's quick menu in this version.
7. **Cleanup**: deleting a board removes the mirrors on it and of its cards (cascade); a card can't move to another
   workspace; losing access never deletes links or mirrors, they hide.
8. **Plan gating**: all plans, Free included (D6).
9. **No drag and drop for mirrors** (this version): mirrors sit under their list's own cards, in their own order, and
   their ⋯ menu moves them up, down or to another list. Dragging would need mirrors inside the card drag code (board,
   swimlanes, keyboard), which is a larger change than this item.
10. **Freshness**: a mirror shows the source as it was when B was last read. Every change on B (and B's next load)
   sends B's mirrors again in full, so their faces catch up then; a change on A alone does not bump B (it would mean a
   rev bump on every board a card is mirrored on, for every card write).
11. **A source moved onto the mirror's own board** hides the mirror there (a card is never shown twice on one board); it
   comes back if the card moves away again.

## What not

- No `blocks` kind, no "is blocked" state, no dependency arrows, no ordering by links.
- No link or mirror notifications or emails, no Flows trigger.
- Links and mirrors are not copied with a card, a list, a board or a template.
- No mirrors in other workspaces; no mirror of a mirror.

## Data

Migrations (expand only):

| Migration | What |
| --- | --- |
| `20261229170000_card_links` | removes `card_links` rows that point at a missing card and duplicate pairs; adds cascade foreign keys `card_id`, `linked_card_id` → `cards` and `CHECK card_id <> linked_card_id` (all NOT VALID); creates `card_mirrors` |
| `20261229170100_card_links_pair_key` | `UNIQUE (LEAST(card_id, linked_card_id), GREATEST(card_id, linked_card_id))`, CONCURRENTLY |
| `20261229170200_card_links_linked_card_id_idx` | `card_links(linked_card_id)` (the new foreign key and a card's incoming links), CONCURRENTLY |
| `20261229170300_card_links_validate` | validates the three constraints |

`card_mirrors`: `id`, `workspace_id`, `card_id` (FK cards, cascade), `board_id` (FK boards, cascade), `lane_id` (FK lanes,
cascade), `position` (varchar 64, `COLLATE "C"`, fractional keys like cards), `created_by` (FK users, set null),
`created_at`. Unique `(card_id, board_id)`; indexes `(board_id, lane_id, position, id)` (the board read), `(lane_id)`,
`(created_by)`.

Caps: 50 links per card (both directions), 100 mirrors per board, 20 boards per card. Each is decided under a lock (two
named locks for a link, the target board's row lock for a mirror), never read-then-write.

## Routes (`src/server/routes/card-links.ts`)

| Route | Who | Answer |
| --- | --- | --- |
| `GET /cards/:id/links` | read the card | `{links: [{id, kind, card \| null}], mirrors: [{id, boardId, boardName, laneName}], canWrite}` |
| `POST /cards/:id/links {cardId, kind}` | write the card + read the other | 201 `{link, rev}`; 409 `already_linked`, `link_limit`; 422 self or bad body |
| `DELETE /cards/:id/links/:linkId` | write the card | `{ok, rev}`; 404 a link of another card |
| `POST /cards/:id/mirrors {boardId, laneId}` | read the card + write the board | 201 `{mirror, rev}`; 409 `already_mirrored`, `mirror_limit`; 422 own board or a list of another board |
| `DELETE /mirrors/:id` | write the mirror's board | `{ok, rev}` |
| `POST /mirrors/:id/move {laneId, afterId?}` | write the mirror's board | `{ok, laneId, position, rev}`; `afterId` missing = end, null = top; 409 `stale` |

- `kind` is from the caller's card: `relates`, `duplicates`, `duplicated_by`.
- No access, another workspace or a private board without a seat: 404 (never 403). A viewer: 403. An archived board or a
  read-only workspace: 409. Signed out: 401. **The read-only demo admin is refused (403) on every write** (D11).
- Writes bump the touched boards' revs (both boards for a link, in id order; the mirror's board for a mirror), so open
  boards and panels update through the existing changes sync. No new channel.
- Activity `meta` holds only the link's own id and kind (`linkId`, `kind`) or the mirror's id (`mirrorId`); the card's
  activity route returns `meta` as it is, so a reader of one card never learns the other card or board from it.
- `GET /boards/:id` and `GET /boards/:id/changes` (when something changed) carry `mirrors: [{id, laneId, position,
  source: {cardId, boardId, boardName, card} | null}]`. The mirror query runs in the board read's existing parallel
  round trip; its sources' labels, members and covers join the board's one card-face read. Round trips unchanged.
  `GET /lanes/:id/cards` carries no mirrors.

## UI

- `src/app/cards/card-links.tsx` (+ `card-links.css`): the panel's "Linked cards" and "Mirrored on" sections, the link
  picker and the mirror dialog (`useBoardTarget` for the board and list). Guests (no workspace search) can't add links
  or mirrors.
- `src/app/boards/mirrors.tsx` (+ `mirrors.css`), `mirror-logic.ts`: the mirrors under each list and in the swimlanes'
  last row, their menu (open, move up, move down, move to a list, remove).
- Strings in all 20 catalogs: `cl.*`, `cm.*`, `mirror.*`, `cd.act.link`, `cd.act.mirror`, `ba.card.links`,
  `ba.card.mirrors`, `errors.already_linked`, `errors.link_limit`, `errors.already_mirrored`, `errors.mirror_limit`.
- Sample data: one `relates` link in `prisma/seed.sql`.

## Edge cases

- **Board made private**: links to its cards show "A card you can't open" to people without a seat; its cards' mirrors
  on other boards show the same; nothing is deleted.
- **Removed from the workspace**: nothing changes in the data; they can't read anything.
- **The board filter**: mirrors whose card matches show; a card you can't open never matches a filter.
- **Two people link the same pair at once**: the pair key lets one through, the other gets 409 `already_linked`.
- **A mirror's list archived**: the mirror hides with it and comes back when the list is restored.

## Tests

`tests/card-links.test.ts` (pure rules), `tests/integration/card-links.test.ts`, `tests/integration/card-mirrors.test.ts`,
and six rows in `tests/integration/authz-matrix.test.ts`.
