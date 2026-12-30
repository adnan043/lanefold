# Sub-cards: parent and child cards (roadmap item 10, gap C12)

Branch `feat/sub-cards` (in `feat/wave-4`). Like Trello's "convert to card" and Jira's sub-tasks, kept Trello-like: a
card can hold a short list of **sub-cards**, other cards of the same board, and shows how many of them are done. Sub-cards
are plain cards (they move, get members, dates, checklists, everything); the link only adds the progress and the
"Sub-card of" line. Not a dependency: nothing blocks, nothing is ordered (blocking dependencies stay removed, ROADMAP D1),
and not an agile hierarchy (no epics, D2).

## Decisions

1. **A sub-card is a card with a parent**: a nullable `cards.parent_card_id` (foreign key to `cards`, `ON DELETE SET
   NULL`). Parent and sub-card are on the **same board** (so the same workspace). **One level only**: a card that has a
   parent can't get sub-cards, and a card with sub-cards can't become a sub-card. A card is never its own parent (a CHECK).
2. **At most 50 sub-cards per parent** (archived ones count: they are still linked). Every sub-card write takes the
   board's row lock first (`bumpRev`); parent and sub-card are on that board, so every write that can change one parent's
   sub-cards, its one-level state or its board queues there, and the checks after it (cap, one level, same board) read
   committed rows. No read-then-write: two parallel adds to a parent at 49 can't both pass.
3. **Progress is computed when read, never stored**: done / total over the parent's sub-cards that are not archived and
   are on the parent's board (done = completed). No counter columns, so no other write path (bulk, Flows, recurring,
   import, copy) needs to change. Every read only counts or shows a link whose two cards are on the same board and in the
   same workspace, so a path that forgets to unlink can't leak a card or miscount.
4. **Card face**: the parent gets a small progress badge ("2/5", screen readers: "2 of 5 sub-cards done"); a sub-card gets
   a subtle parent mark (screen readers and tooltip: "Sub-card of <parent title>", or "Sub-card" when the parent is not
   loaded). Board view and swimlanes. The Table view gets a sortable **Sub-cards** column (share done, empty last, as
   the Checklist column).
5. **Card panel**: a **Sub-cards** section on every card that is not itself a sub-card. Each row: a done toggle, the
   title, the list's name (and Archived), opens that card; **Add sub-card** makes a new card at the bottom of the
   parent's list with just a title; **Add existing card** picks a card of the same board (the workspace search, by title
   or #number, filtered to this board); **Remove from parent** has Undo (the card stays where it is; Undo links it back
   even when it is archived, since an archived sub-card stays linked). A sub-card's panel shows "Sub-card of <parent
   title>" linking to the parent, with its own Remove. Viewers see it all read-only. While it loads it shows the kit's
   loading state. Focus: after a remove, on the next row (else the first add button); after picking an existing card,
   back in the search; closing the picker returns it to the button that opened it.
   A new or converted sub-card goes in the parent's list, so a parent in an **archived list** refuses both with 409
   `lane_archived` (restore the list first); the checklist item is kept.
6. **Convert a checklist item to a sub-card** (the item's ⋯ menu): one transaction removes the item and makes a card
   with the item's text (cut to 200 characters) at the bottom of the parent's list, completed when the item was ticked.
   **No Undo**: cards are never deleted, only archived, so an Undo would leave an archived card behind and could only
   put the item back at the end of its checklist. The toast offers **Open** instead. The item's person and due date
   are not carried over (the person may not have a seat on the card; the card's dates have their own reminders).
7. **Moving a card to another board** (`POST /cards/:id/move-to-board`, the only path that changes a card's board; bulk
   moves stay on the board) unlinks it from its parent and unlinks its own sub-cards (they stay where they are), in the
   move's transaction, with activity on every card that changed and the parent stamped so open boards see its progress
   drop. The unlink is `unlinkSubCardsOnBoardChange(tx, …)` in `src/server/sub-cards.ts`, for any later path that moves
   a card across boards (a Flow action "move to another board" must call it too). Archiving keeps the links (an
   archived sub-card is just not counted; restored, it counts again). Copying a card (card, list, board, template)
   copies no parent and no sub-cards: the copies list their columns and never name `parent_card_id`.
8. **Live updates through the board delta**: `GET /boards/:id/changes` also returns the parents (on this board) of every
   changed card, read in its existing parallel round trip, so a sub-card completed, archived, restored or renamed by any
   path (card panel, bulk, Flows, recurring) moves its parent's badge on every open board without stamping the parent.
   A sub-card that leaves the parent (Remove, a move to another board) stamps the parent itself, because the delta can no
   longer find it from the child. The open panel's Sub-cards section re-reads only when what it shows changes on the
   board (this card's parent, progress or title; a listed card's title, list or done state), not on every rev.
   The delta's 300-card cap counts only changed cards; the parents it adds never truncate it.
   A **mirror** of a parent shows the progress badge too: `bumpMirrorBoards` also stamps the mirror boards of a changed
   card's parent (same board and workspace). Mirror faces never carry a `parentId` (the parent isn't on the mirror's
   board).
9. **Routes** (below): read, add (new or existing), remove, convert. Write access on the parent's board, else the
   existing card refusals (no access 404, a viewer 403, an archived board or read-only workspace 409, an archived parent
   404); workspace and board in every WHERE; the read-only demo admin refused on every write (D11); a validator on every
   input.
10. **Activity** on both cards, ids only in `meta`: `card.subcard_added` / `card.subcard_removed` on the parent
    (`{subCardId}`), `card.subcard_parent_set` / `card.subcard_parent_unset` on the sub-card (`{parentId}`), plus
    `reason: 'moved_board'` when a move unlinked them. The card history says "changed the sub-cards", the board feed
    "changed the sub-cards of <card>". **No new notifications, webhook events or search operators**: making a sub-card
    is a `card.created` like any other card (its watchers, Flows `card_created` and the `card.created` webhook run as
    for the list composer); the link itself sends nothing.
11. **Sample data** (`prisma/seed.sql`): "Homepage layout" holds three sub-cards, one done.
12. **Plans**: every plan, Free included (D6).

## What not

- No grandchildren, no sub-cards on another board or in another workspace, no re-parenting in one step (remove first).
- No dependency, ordering, roll-up of dates, points or time; a parent's own done state is never changed by its sub-cards.
- No drag to make a sub-card, no sub-card list on the card face, no filter or search operator for sub-cards.
- Not on the public share page, the iCal feed, exports or imports (the link isn't exported; a re-import makes plain
  cards). Mirrors show their source's progress badge like any face (no parent mark); a mirror can't be a parent or a
  sub-card.
- No Undo for converting a checklist item (decision 6).

## Data

| Migration | What |
| --- | --- |
| `20261230120000_sub_cards` | `cards.parent_card_id INTEGER NULL` only (a nullable column with no default is instant) |
| `20261230120100_cards_parent_card_id_idx` | `cards(parent_card_id) WHERE parent_card_id IS NOT NULL`, CONCURRENTLY, alone: a parent's sub-cards (panel, progress, the foreign key's SET NULL); built before the foreign key so its SET NULL never scans `cards` |
| `20261230120200_sub_cards_constraints` | foreign key to `cards(id)` `ON DELETE SET NULL` and `CHECK (parent_card_id <> id)`, both NOT VALID (skips the scan of a big `cards`) |
| `20261230120300_sub_cards_validate` | validates the two constraints (SHARE UPDATE EXCLUSIVE: reads and writes go on) |

Schema: `Card.parentCardId`, relations `parent` / `subCards` (`"subCards"`). The partial index lives in SQL only (the
model says so).

## Routes (`src/server/routes/sub-cards.ts`)

| Route | Who | Answer |
| --- | --- | --- |
| `GET /cards/:id/sub-cards` | read the card | `{parent: {id, number, title, completed, archived} \| null, subCards: [{id, number, title, laneId, laneName, completed, archived}], done, total, max, canWrite}` |
| `POST /cards/:id/sub-cards {title}` | write the card | 201 `{subCard, rev}`: a new card at the bottom of the parent's list |
| `POST /cards/:id/sub-cards {cardId}` | write the card | 201 `{subCard, rev}`: an existing card of the same board becomes a sub-card |
| `DELETE /cards/:id/sub-cards/:subCardId` | write the card | `{ok, rev}`; 404 a card that isn't its sub-card |
| `POST /checklist-items/:id/to-sub-card` | write the item's card | 201 `{subCard, rev, checklistId, itemId}` |

- Exactly one of `title` (1 to 200 characters) and `cardId` (a positive id). 422 `invalid_input` with the field for a bad
  body, the card itself, or a card that isn't a card of this board (one answer for "not there", "on another board"
  and "in another workspace": no oracle).
- 409 `sub_card_limit` (50), `is_sub_card` (the parent has a parent), `has_sub_cards` (the picked card has sub-cards),
  `has_parent` (the picked card is already a sub-card, of this card or another), `lane_card_limit` (the parent's list
  is full, new cards only), `lane_archived` (the parent's list is archived, new and converted cards).
- No access, another workspace or a private board without a seat: 404 (never 403). A viewer: 403. An archived board or a
  read-only workspace: 409. Signed out: 401. **The read-only demo admin is refused (403) on every write** (D11).
- Each write is one transaction: the board lock (`bumpRev`) first, then the checks, the link, activity on both cards and
  both cards stamped with the new rev; open boards see it through the changes delta, no new channel.
- Board read `GET /boards/:id`, lane pages and the delta: every card face carries `parentId` (only when the parent is on
  the same board), `subTotal` and `subDone`, from ONE more statement inside the card face read (`faceExtras`, in its
  existing parallel round trip). Round trips: board read 4 (access; star, watch, lanes, prefs, mirrors; cards; faces),
  delta 3 (access; lanes, cards, parents of changed cards, exits, mirrors; faces), both unchanged. The parents read takes
  the changed cards off the `(board_id, updated_rev)` index (bounded by the cap first, then filtered to those with a
  parent), then their parents by primary key
  (`sub-cards.ts` `parentsOfChanged`; Prisma's relation filter planned it as a correlated EXISTS ordered by id, which
  can walk the table, so it is raw SQL).
- Writes: the access read (with the demo check beside it) and one transaction. A new sub-card is BEGIN, the board lock,
  the parent's state, the list's room with the number and last key (one statement), the card, then the parent's stamp
  with the activity and the follower (one statement), COMMIT; linking, removing and converting are shorter or the same.
- Converting an item of a card the person can't reach answers exactly like an item that does not exist (404, the same
  body): no oracle on item ids.

## UI

- `src/app/cards/sub-cards.tsx` (+ `sub-cards.css`): the panel section, the add form, the existing-card picker, the
  "Sub-card of" line. One line in `card-panel.tsx`.
- `src/app/boards/sub-card-meta.tsx`: the face badge and parent mark. Two lines in `card.tsx`.
- `checklists.tsx`: "Convert to sub-card" in the item's menu (hidden on a sub-card's checklist).
- Table view: the Sub-cards column (`view-logic.ts` sort key `subcards`).
- Strings in all 20 catalogs under `subcards.*`, plus `cd.act.subcard`, `ba.card.subcards`, `views.table.subcards*` and
  the new `errors.*` codes; non-English marked `needsReview`.

## Edge cases

- **Parent archived**: its sub-cards keep the link; their panel shows "Sub-card of …" with Archived and no Remove; no
  new sub-cards and no removing until it is restored (404, as for any write to an archived card).
- **Sub-card archived**: not counted, still listed in the panel with Archived; restored, it counts again.
- **A card in an archived list**: counted like any card that is not archived (lists don't archive their cards' rows).
- **Moved to another board**: unlinked both ways (decision 7). A move back doesn't re-link.
- **Two people link the same card to two parents at once**: the board lock orders them; the second gets 409 `has_parent`.
- **A card picked as a sub-card while it gets its own sub-card**: same lock; whichever is second gets `has_sub_cards` or
  `is_sub_card`.
- **Board deleted**: the cards go with it (cascade). A card is never deleted alone, but if one were, its sub-cards'
  `parent_card_id` becomes NULL (the foreign key).

## Tests

`tests/sub-cards.test.ts` (pure rules: body parsing, the one-level and cap rules, progress label),
`tests/integration/sub-cards.test.ts` (read, add new and existing, the cap under parallel adds, one level, same board,
remove, convert, unlink on a move to another board, progress and parents in the board read and the delta, another
workspace 404, a viewer 403, signed out 401, the demo admin 403 on every write), and rows in
`tests/integration/authz-matrix.test.ts`.
