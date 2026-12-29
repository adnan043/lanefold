# Advanced search (roadmap item 7, gaps S1 and S4)

Settled with the lead on 2026-12-29. One PR, branch `feat/advanced-search`.

## What

Search the current workspace's cards by words and by operators, from the Ctrl K palette and from a new full search
screen.

**Words.** Free words, `"a quoted phrase"`, and `-word` / `-"a phrase"` to leave cards out. Every word (or phrase)
must be found somewhere on the card:

| Where | Words of |
| --- | --- |
| card title | 2+ characters |
| description, comments, checklist items, attachment names | 3+ characters |

Shorter words are ignored. An excluded word looks at the title and description only.

**Operators.** `key:value`, the value in quotes when it has a space (`label:"needs review"`). A leading `-` excludes
(`-label:bug`, `-is:done`). Several operators all apply (AND). No OR, no parentheses. Keys and values are
case-insensitive; an unknown key (`color:red`) or a key with no value is plain words.

| Operator | Values | Matches |
| --- | --- | --- |
| `board:` | a name | cards on a board whose name contains it |
| `list:` | a name | cards in a list whose name contains it |
| `label:` | a name | cards with a label whose name contains it |
| `member:` | a name, or `me` | cards assigned to someone whose name contains it (never an email) |
| `priority:` | `urgent`, `high`, `medium`, `low`, `none` | cards with that priority |
| `due:` | `overdue`, `today`, `week`, `month`, `none` | open cards past due (as My Day: a due time that passed, or a due day before today); due today; due today through 7 days ahead; today through 28 days ahead; no due date |
| `is:` | `open`, `done`, `archived` | not done; done; archived (the card or its list) |
| `has:` | `attachments`, `checklist`, `cover`, `description`, `due` | cards with at least one of them |

Names are matched inside the workspace only. `today` is the visitor's own day (the app sends it).

**Results.** Each card shows its title, `#number · board › list`, where the longest word matched (description,
comment, checklist, attachment; nothing extra for a title match) with a short plain-text snippet, up to six labels,
priority, due date, and Done / Archived badges. Archived cards (and cards of an archived list) show only with
`is:archived`. Opening a result opens that card on its board.

**Order.** Recently updated first (default), or Due date (soonest first, no due date last). 20 cards per page, keyset
paged in either order.

## What not

- No saved searches (the board's saved filters stay as they are).
- No search across workspaces, no OR or parentheses, no date ranges, no sorting by anything else.
- No search of chat (removed) or of activity.
- The board's own Filter is unchanged.

## Data

One migration, `20261229120000_advanced_search`: trigram GIN indexes on `comments.body_md`, `checklist_items.text`
and `attachments.name`, created only when the database allows `pg_trgm` (the pattern of `search_trigram`). Without
them the migration still succeeds and the search stays correct, only slower. No new table, no new column.

No index on `cards.updated_at`: it would make every card write update one more index (and lose HOT updates). The
"recently updated" order sorts one workspace's matching cards instead; the due order uses the existing
`cards(workspace_id, due_date, id)` index.

## Routes

- `GET /workspaces/:id/search?q=&order=updated|due&before=&today=YYYY-MM-DD` (existing route, extended; one route
  keeps one rate limit and one access rule for the palette and the screen).
  - `q`: up to 200 characters after spaces collapse, at most 10 operators and 8 words; a wrong operator value, or a
    query over a limit, answers 422 `invalid_input` with `fieldCodes.q` = `bad_value`, `too_long`,
    `too_many_operators` or `too_many_words` and a message that says what is allowed.
  - `before`: the opaque cursor from `nextBefore` (now a string); a cursor of the other order, or a made-up one, is 422.
  - Answer: `{cards, boards, people, nextBefore}`. Cards gain `archived`, `labels` (`id`, `name`, `colorHex`),
    `matchedIn` and `snippet`. Boards and people (the palette's quick results) match the plain words on the first page
    of a query without operators. `#42` / `42` still finds card numbers first.
- Access as before: the visitor's workspace membership (else 404, checked before the input rules), private boards
  only for their members and workspace owners/admins, never another user's Inbox, never an email. Viewers can search.
  Signed out: 401. 90 searches a minute per user (the existing limit); a blank query counts nothing.
- No new write route, so no new demo-admin refusal (D11).

Code: `src/lib/search-query.ts` (the grammar, ONE pure module shared by server and app), `src/server/search-sql.ts`
(each condition to a fixed SQL fragment; values only as parameters of `Prisma.sql`), `src/server/routes/search.ts`.

## UI

- **Palette (Ctrl K)** keeps its quick results and accepts operators. A query the grammar refuses is not sent: the
  palette says to check the operators. A new **See all results for "…"** item opens the full screen with the query.
- **Search screen** at `/app/search?q=…&order=due` (in the URL, so Back and links work; the current workspace as
  everywhere else). A labelled search box that searches on submit, an **Operators** button with a help popover (each
  operator, what it does, an example that adds itself to the box), the parsed operators as removable chips, the order
  switch, results, Load more, and loading, start, empty and error states. A wrong value shows under the box in the
  visitor's language.
- `src/app/search/search-screen.tsx`, `src/app/search/search.css` (logical properties), `src/app/search/params.ts`.
  Text in all 20 catalogs.

## Plan gating

All plans.

## Edge cases

- A query of operators only (`is:open`) is a search; a blank query (or only one-letter words) answers no cards.
- An unclosed quote runs to the end of the query (`label:"needs review` works).
- `member:` matches names only: `member:mia@example.com` finds nothing.
- A comment, checklist item or attachment on a private board the visitor has no seat on is never found and never in
  a snippet: the card's access rule comes first; snippets are read only from the cards on the page.
- Attachments still uploading (`ready = false`) are not found.
- Snippets are a window of about 200 characters around the word, Markdown stripped, `…` where cut, shown as text.
- An old page's cursor after the order changed: 422, the screen starts again from the first page.

## Decisions

1. Grammar: free words plus `key:value`, quotes for phrases and values with spaces, `-` excludes a word, phrase or
   operator, no OR or parentheses, case-insensitive, unknown keys are words. Bounded: 200 characters, 10 operators,
   8 words, said in the error.
2. Scope: the current workspace only; private boards as now; the 90 a minute limit kept.
3. Text searched: title, description, comments, checklist items, attachment names; "matched in" and a snippet from
   content the visitor can read; trigram indexes in a conditional migration; 3+ characters outside the title;
   operators alone are valid.
4. Where: the palette keeps quick results, takes operators and gains "See all results"; a new full screen in `/app`;
   the board Filter unchanged.
5. Order: recently updated (default) or due date (soonest, none last), keyset per order; archived only with
   `is:archived`.
6. No saved searches in this PR.
7. The existing route is extended rather than a new one: the palette and the screen share one access rule, one rate
   limit and one answer shape.
8. Name operators match "contains" (`board:road` finds "Roadmap"), like Trello; fixed values must be exact.
9. `due:week` / `due:month` are due today through 7 / 28 days ahead, both ends included (the window of My Day's "Next 7
   days"); `due:overdue` leaves done cards out.
10. Excluded words read the title and description only (excluding by comment text would read every comment of the
    workspace for each card).
