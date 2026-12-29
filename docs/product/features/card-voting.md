# Voting on cards (roadmap item 16, gap C19)

Branch `feat/card-voting`. Like Trello's Voting Power-Up and Jira's votes: members give the cards they care about a
vote, and the board shows which cards have the most.

## What

- A board setting, **Voting** (Board settings, right after Card aging), off by default. Board admins switch it.
- While it is on, anyone who can **write** to the board gives a card **one vote**, and can take it back. Viewers see
  the count and the voters but can't vote.
- **Card panel**: a **Votes** section under the card's quick buttons. Writers get a **Vote** button (thumbs-up icon,
  the count beside it). Its name is always "Vote", and `aria-pressed` (and the filled look) says whether the vote is
  yours. Below it are the **voters**: avatar and name, oldest vote first, the first 50, then "and N more". Never an
  email. "No votes yet." when there are none.
- **Card face** (Board view and swimlanes): a small thumbs-up badge with the count when the card has at least one vote.
  On cards you voted on it reads in the card's full text colour. Screen readers hear "3 votes".
- **Table view**: a sortable **Votes** column. Descending puts the most voted cards first.
- **Voting off**: no vote UI anywhere, and the route refuses a vote. The votes are **kept**, and they show again when
  Voting is turned back on.

## What not

- No activity row, no notification and no email for a vote (noise).
- No vote limit per person or per board, no anonymous votes, no "who voted" filter or search operator.
- No votes on the public share page, in Calendar, Timeline, Dashboard or Workload.
- No Flows trigger for votes.

## Data

Migration `20261229150000_card_votes`, expand only:

| Column | Type | |
| --- | --- | --- |
| `card_votes.card_id` | int | FK `cards`, `ON DELETE CASCADE` |
| `card_votes.user_id` | int | FK `users`, `ON DELETE CASCADE` |
| `card_votes.workspace_id` | int | the card's workspace, written by the route (for the cleanup) |
| `card_votes.created_at` | timestamptz(3) | the voters list is ordered by it |
| `cards.vote_count` | int, default 0 | the card's votes |
| `boards.voting` | boolean, default false | the setting |

- Primary key `(card_id, user_id)`: one vote per person per card (it makes a vote idempotent), and it serves the
  voters list by card and the "did I vote" read.
- Index `(user_id, workspace_id)`: the cleanups, and the `user_id` foreign key.
- `cards.vote_count` moves **in the same transaction** as the row, by one, and only when a row was really added or
  removed (the insert's or delete's own row count). Never read-check-write.
- A deleted account: its votes cascade, and a small `BEFORE DELETE` trigger on `users`
  (`lanefold_card_votes_user_delete`) lowers the counts of the cards it voted on first.

## Route

`PUT /site-api/cards/:id/vote` with `{"voted": true | false}` answers `{"voted", "voteCount"}`, plus `card` (the card
summary) and `rev` when something changed.

- Guards: `validator → withViewer → requireAuth → withDb`, then write access to the card (`cardCtx(..., 'write')`):
  - no access, a missing card, a private board without a seat, or an archived card: 404;
  - a viewer: 403;
  - an archived board or a read-only workspace: 409.
- Then Voting must be on, else **409 `voting_off`** ("Voting is turned off on this board.").
- Signed out: 401. A body that isn't exactly a boolean `voted`: 422.
- **The read-only demo admin is refused** with 403 (ROADMAP D11), through `src/server/demo-guard.ts`. The demo check and
  the card's access run in parallel.
- **Access checked again in the transaction**: the vote's insert is one `INSERT … SELECT … WHERE` that needs Voting on
  and the person's seat or workspace membership as they stand now. It locks that row (`FOR SHARE`), so a vote racing a
  removal from the workspace or a lost seat either waits for it and writes nothing (404), or goes first and is removed by
  the removal's cleanup. It can never outlive it.
- A card deleted between the access read and the insert (a foreign key violation) answers 404, not 500.
- **Idempotent**: voting is `ON CONFLICT DO NOTHING` on the key, unvoting deletes zero or one row. A repeat changes
  nothing and doesn't bump the board's rev. A retried request (a lost connection, or the client's one retry after a
  503 `busy`) can never count twice.
- A real change bumps the board's rev and stamps the card (`finishLate`: the row first, then the board lock and the
  count), so other open boards get the new count through the existing changes sync. No new channel.

Other routes:

- `PATCH /boards/:id` (existing; board admins) takes `voting: boolean`, like `cardAging`.
- `GET /boards/:id`, the changes delta and `GET /lanes/:id/cards` carry `board.voting`, `voteCount` on every card and
  `votedByMe` (the viewer's own vote) as a card face extra. `votedByMe` is read only while Voting is on: ONE more
  statement for the whole page, in the same round trip as the labels, assignees and covers (`card-faces.ts`).
- `GET /cards/:id/detail` gains `voting`, `voted` and `voters` (`{id, name}`, up to 50). Both reads only while Voting is
  on, in the panel's existing parallel round trip; the names come with the panel's one name read.
- The account export (`/account/export`) gains a `cardVotes` list (the person's own votes only).

## Losing access

- **Removed from the workspace**: their votes in that workspace are deleted and each card's count drops by one, in one
  statement in the same transaction (`removeFromWorkspace`, `members.ts`).
- **Lost a private board** (seat removed): their votes on that board's cards go the same way, with their other traces
  (`dropBoardTraces`, `board-members.ts`). The affected cards are stamped with the board's new rev, so open boards get
  the lowered count through the delta. The route holds the board lock, so two cleanups of one board never race.
- **A card moved to another board**: the votes of people who can't see the target board (the same rule that takes them
  off the card's members and watchers) are deleted, and the count drops by as many, in one statement
  (`card-move-board.ts`). The moved card is already stamped with the target's rev.
- **Board made private without them**: the vote stays, as a board watch does. They can't see the card any more.
- Card, board or account deleted: cascade (and the account trigger above).
- Removal from the workspace and account deletion don't bump revs (they can touch many boards; assignees work the same
  way today): an open board shows the old count until its next load or the card's next change.

## UI

- `src/app/boards/voting-setting.tsx`: the switch (the pattern of `card-aging-setting.tsx`). Turning it on reads the
  board again, so your own earlier votes show on the faces.
- `src/app/cards/votes.tsx` (+ `votes.css`, logical properties): the panel's Votes section. Writes run one after
  another. The answer's count and flag go into the panel and the board at once, and the panel is read again after a
  vote so your name joins the voters where the server puts it.
- `src/app/boards/voting-context.tsx`: the board screen says whether Voting is on; each card face reads it.
- `src/app/boards/card.tsx`: the badge. `src/app/boards/views/table-view.tsx` + `view-logic.ts`: the `votes` column
  and sort key. A remembered Votes sort falls back to board order while Voting is off.
- A `thumbs-up` icon (Lucide) in `src/portal/ui/icon.tsx`.
- Strings in all 20 catalogs: `boards.voting.*`, `cd.votes`, `cd.vote`, `cd.voteCount`, `cd.voters`, `cd.votersMore`,
  `cd.noVotes` and `errors.voting_off`.

## Plan gating

All plans, Free included (D6).

## Edge cases

- **Voting switched off while someone votes**: the insert checks the setting as it stands, so the vote is refused
  (409).
- **Copying a card** (`/cards/:id/copy`, copy to another board, list copy, templates, recurring cards): the copy starts
  with no votes. Votes stay with the original.
- **Moving a card** to another board in the workspace keeps the votes of people who can see the target board; the others
  are removed and the count drops.
- **Archived cards** keep their votes. They can't be voted on until they're restored.
- **Two people at once**: each adds their own row, and the count moves by one each under the board lock, so two
  parallel votes end at 2. The same person voting twice at once counts once (the key).
- **Turned on by another admin**: your open board gets the setting and the counts through the delta. Your own earlier
  votes are highlighted on the faces after the next board load (the panel always shows them).

## Decisions (settled before the build)

1. **Board setting "Voting"**, off by default, in Board settings next to Card aging (same switch pattern). When off, no
   vote UI shows and the vote route refuses (409 `voting_off`). Existing votes are kept and reappear when it is turned
   back on.
2. **Who votes**: people who can write to the board (members; not viewers, not the read-only demo admin). One vote per
   person per card, toggled. Viewers see the count.
3. **Storage**: `card_votes (card_id, user_id, workspace_id, created_at)`, unique on (card, user), an index for the
   cleanup, cascades on card and user delete. `cards.vote_count` is kept in step in the same transaction (one
   conditional statement each way, never read-check-write).
4. **Route**: `PUT /cards/:id/vote` with `{voted: boolean}`, idempotent; write access to the card (no access 404, viewer
   403); Voting off refused; demo admin refused (D11), with a test. The answer gives the new count and whether I voted.
   The board's rev is bumped so other open boards see the new count through the changes sync. No activity row and no
   notification.
5. **UI**: the card panel's Vote button (thumbs-up, `aria-pressed`, the count) and a Voters list (names and avatars,
   never email, the first 50 and "and N more"). A card face badge when the count is above 0 ("N votes" for screen
   readers), only while Voting is on. A sortable Votes column in the Table view while Voting is on. The board read
   carries `voteCount` per card and `votedByMe` for the viewer (one bounded query, never one per card).
6. **Cleanup**: the votes of someone who leaves the workspace or loses a private-board seat are deleted and the counts
   corrected, in the same places board watch cleans up. Copies don't copy votes. The account export lists the person's
   own votes. Archived cards keep their votes.
7. Plan gating: all plans.

Made during the build:

8. The refusal for Voting off is **409** `voting_off` (a state conflict, like `board_archived`), checked after the access
   checks, so a viewer still gets 403 and an outsider 404.
9. A repeat vote (nothing changed) **doesn't bump the board's rev** and answers without a card summary.
10. The Vote button's name stays "Vote" whatever the state; `aria-pressed` carries it (the board watch pattern).
11. A deleted account corrects the counts through a small `BEFORE DELETE` trigger on `users`. The account deletion
    trigger is left as it is.
12. The voters list is part of the card detail read (while Voting is on), not a separate route.
13. (Review) The vote re-checks access inside its transaction, locking the membership or seat row; moving a card drops
    the votes of people without access to the target board; a lost seat stamps the affected cards; a card deleted
    mid-vote answers 404.

## Tests

- `tests/integration/card-voting.test.ts` (21 tests):
  - the setting: off by default, admin-only, boolean only, and in the board read and the delta;
  - Voting off refuses (409) and keeps the votes, which reappear when it's on again;
  - vote, unvote and repeats are idempotent and keep the count right;
  - a bad body gets 422;
  - two people at once end at 2, and the same person three times at once counts once;
  - a viewer gets 403; another workspace, a missing card and a private board without a seat get 404; signed out
    gets 401;
  - an archived card can't be voted on and keeps its votes;
  - the demo admin gets 403;
  - the voters have names only (no email), and a viewer sees them;
  - the board read and the lane page carry `voteCount` and `votedByMe` for the viewer only;
  - the delta carries the change, and a repeat doesn't bump the rev; no activity and no notification;
  - removal from the workspace, a removed seat and a deleted account correct the counts; a removed seat's lowered count
    reaches the delta;
  - moving a card to a board some voters can't see drops only their votes;
  - a vote racing a removal from the workspace (the membership row deleted in an open transaction) answers 404 and
    writes nothing;
  - copy and copy-to-board don't copy votes;
  - the export lists only my votes.
- `tests/integration/authz-matrix.test.ts`: the new route's row (member and up; outsiders 404).
- Unit: `tests/unit-extras.test.ts` (`votedByMe` in the face extras, read only with a voter; `isForeignKeyViolation`),
  `tests/board-views.test.ts` (the votes sort), `tests/board-access-via.test.ts` (fixture),
  `tests/rtl-contract.test.ts` (`votes.css`).
