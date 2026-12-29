# Calendar feed (roadmap item 13, gap I8)

Branch `feat/ical-feed`. A person can see their cards' due dates in Google Calendar, Apple Calendar or Outlook, like
Trello's calendar feed: a private link a calendar app subscribes to.

## What

- **One personal feed per person**: the cards assigned to them that have a due date, across every workspace and board
  they can **still** read when the calendar app asks. The access rule runs on every read, like My Day.
- Left out: archived cards, lists, boards and workspaces; another person's Inbox; a private board without a seat (unless
  they own or run the workspace); a workspace they left.
- **Window**: due dates from 30 days ago to 365 days ahead, at most 500 events, soonest first.
- **Done cards** stay in the feed, with a ✓ before the title, until 14 days after their due date. Then they drop out.
- **One event per card**:
  - no due time: an all-day event on the due date;
  - a due time: a 30-minute event at that instant, written in UTC (`due_at` is an instant, so every calendar shows it
    in its own zone).
  - Title: the card's title. Description: "Board › List" and the card's link. `URL`: the card's link
    (`<SITE_URL>/app/b/<boardId>/c/<cardId>`). `UID`: `card-<id>@<host>`, stable, so moving a date moves the event.
    `DTSTAMP` and `LAST-MODIFIED`: the card's last change. `TRANSP:TRANSPARENT`: a due date never makes you look busy.
- **Nothing else from the card**: no description, comment, checklist, label, person or email.

## What not

- No per-board or per-workspace feed, and no feed of cards you only watch. One feed of your own assignments.
- No checklist item due dates.
- No two-way sync. A calendar app can't change a card.
- No Site Cache for the feed's content: it is per person and changes often (only the rate-limit counters use it). Calendar apps poll on their own (from minutes to a day; the
  feed asks for an hour with `REFRESH-INTERVAL` and `X-PUBLISHED-TTL`).
- No plan gating.

## Data

Migration `20261229160000_calendar_feed` adds one table and nothing else:

| Column | Type | |
| --- | --- | --- |
| `user_id` | int | primary key, FK `users`, `ON DELETE CASCADE` |
| `token_hash` | varchar(64) | SHA-256 hex of the link's token; unique index |
| `session_version` | int | the owner's `users.session_version` when the link was made (see "Ended by security events") |
| `created_at` | timestamptz(3) | when the current link was made (reset moves it) |
| `last_used_at` | timestamptz(3), null | when a calendar app last read it; written at most once an hour |

- One row per person (the primary key). The link itself is never stored.
- Turn off deletes the row; reset replaces the hash. Either way the old link stops at once.
- **Ended by security events.** Every security event bumps the account's `session_version`: password reset or change,
  new email, sign out everywhere, suspension, an inbox proven for the first time (`src/platform/auth/end-access.ts`). A
  link made under an older version gets the same 404, `GET /calendar-feed` and the export report the feed as off, and
  turning it on again makes a link under the new version. So a session stolen once can't keep a feed alive after the
  owner secures the account. The platform code is not touched: the feed reads `users.session_version` in its own lookup.
- Delete account removes it (cascade). The account export lists `calendarFeed: {on, createdAt, lastUsedAt}`, never the
  hash.

## Routes

`src/server/routes/calendar-feed.ts`. Each person's own row only; no id in any path or body.

| Route | Who | Answer |
| --- | --- | --- |
| `GET /site-api/calendar-feed` | signed in | `{on, createdAt, lastUsedAt}` (never the link) |
| `POST /site-api/calendar-feed` | signed in, not the demo admin | turn on (201) or reset (200): `{on, createdAt, lastUsedAt, reset, url}`, the link ONCE |
| `DELETE /site-api/calendar-feed` | signed in, not the demo admin | turn off, idempotent: `{on: false, …}` |
| `GET /site-api/calendar/<token>.ics` | anyone with the link | `text/calendar; charset=utf-8` |

- Management guards: `withViewer → requireAuth → withDb`; signed out is 401. The writes refuse the read-only demo admin
  with 403 (`src/server/demo-guard.ts`, D11). Turn on and reset are limited to 10 an hour per person (`dbLimited`).
  Turn off has no limit: it only takes access away. Each change is audited (`calendar_feed.create`, `.reset`,
  `.revoke`).
- The feed (`calendarFileRoutes`): `withDb` only, no viewer.
  - A malformed, unknown, reset or turned-off token, a link from before the owner's latest security event, and the
    link of a suspended or deleted account, all get the same 404 (`not_found`, "This calendar feed is not available.").
  - Misses: 20 per address per 10 minutes (malformed and unknown tokens alike), then 429 with `Retry-After: 600`
    before any lookup, the public board's pattern. Reads: 60 a minute per feed, whatever the address, then 429 with
    `Retry-After: 60`. Both are Site Cache counters keyed by a 16-hex-digit hash of the address or of the token hash,
    salted with the site secret (never the raw value). Approximate under a burst: a cost guard, as on the public board.
  - Headers: `Cache-Control: private, max-age=300` (404s `private, no-store`), `X-Robots-Tag: noindex, nofollow,
    noarchive`, `Referrer-Policy: no-referrer`, no `Set-Cookie`.
  - It is mounted in `app.ts` before `csrf`, as a separate GET-only app. On a GET, `csrf` guards nothing and only hands
    out its cookie, and the feed must set none. Every write route stays behind `csrf`.
  - The request log redacts it: `redactPath` turns the segment after `/calendar/` into `:token`.
- Per feed read: one parallel pair of cache reads (the two counters), then 2 database round trips (the link check by
  hash, ONE query for the cards). After the answer: the read counter's cache write, and at most once an hour a small
  write (`last_used_at`). No row per read in the database.
- The card query is one Prisma `findMany` on `card_members` (index `(user_id, workspace_id, card_id)`). It uses
  `boardReadable` (`src/server/board-access-via.ts`), the access filter the account export uses and that
  `tests/board-access-via.test.ts` checks against `boardAccess()`. The card, its list and its board must not be
  archived; `take: 500`.

## Why this is not "token code"

AGENTS.md forbids writing auth, session, token, cookie or password code. This feed is none of those. It is a read-only
**capability link**, the pattern the app already uses for a board's public link (`docs/product/public-board-design.md`,
`docs/product/review-public-board.md`), and the one `docs/agent/security.md` › A04 prescribes for "a secret token of
your own (invite, share link, API token you issue)":

- **No new crypto.** The token is made by the board link's own `newShareToken()` (`src/server/routes/board-share.ts`:
  32 bytes from `crypto.getRandomValues`, 43 base64url characters). It is hashed by the public board's own `sha256Hex()`
  (`src/server/routes/public-board.ts`). Both are imported as they are; this feature adds no random, hash or compare code.
- **Only the hash is stored**, and the lookup is an equality on its unique index, as `boards.share_token_hash` is. The
  link is shown once, in the answer to turn on or reset. It is never stored, logged or returned again.
- **It signs no one in.** The feed route reads no viewer and no cookie, sets no cookie and touches no session, refresh
  token or `login_attempts` auth kind. Holding the link gives nothing but this one read-only calendar. It can't open the
  app, call another route or act as the person.
- **It can't widen access.** Every read applies the person's current access, so a link never shows a card its owner
  could not open in the app right now.
- **Turned off at once**: reset replaces the hash, turn off deletes the row, a suspended or deleted account gets 404,
  and every security event (password reset or change, new email, sign out everywhere, suspension) ends the link
  through `session_version`.
- What it can leak, if someone forwards the link: card titles, due dates, board and list names, card links (the links
  still need a sign-in). The Settings copy says so and says how to replace the link.

## UI

- Settings › Notifications gets a **Calendar feed** section after the morning digest (`src/app/settings/calendar-feed.tsx`).
- **Off** (the default): "Off. Turn it on to get a link only for you…", with a **Turn on** button (pending while it runs).
- **Just turned on or reset**:
  - the link in a read-only field, with **Copy link**;
  - a warning that it is shown only once, that anyone with it sees the titles and due dates, and that resetting gets a
    new one;
  - the steps for Google Calendar, Apple Calendar (Mac and iPhone) and Outlook;
  - a line saying calendar apps refresh on their own schedule.

  The link lives only in the component's state. Leaving the screen forgets it.
- **On** (later visits): "On since {date}", and when a calendar app last read it (or "No calendar app has read it yet").
  - **Reset link** (confirm dialog: the old link stops working at once).
  - **Turn off** (danger confirm). A toast confirms.
  - A foot line explains that the link can't be shown again and that a reset gives a new one.
- Errors: turning on shows its error under the row. Reset and turn off show theirs in the confirm dialog.
- Strings: `calFeed.*` (24 keys) in all 20 catalogs, after the `digest.*` keys. Copy reuses `share.copy` and
  `share.copied`.

## Plan gating

All plans, Free included (D6).

## Edge cases

- **A card assigned in a workspace I later leave**, or on a private board whose seat I lose: gone on the next read. The
  assignment row may still exist; the access filter decides.
- **A guest** (a seat on a board, no workspace membership) sees their assigned cards on that board, the same as in the
  app (`boardReadable` includes seats).
- **Time zones**: date-only cards are all-day on their calendar day everywhere; timed cards are UTC instants. The window
  is counted in UTC days.
- **Over 500 cards in the window**: the 500 soonest by due date (then card id). The rest appear as earlier ones pass.
- **An empty title** shows as "Untitled card". Titles are one line (newlines become spaces).
- **Text** is escaped per RFC 5545 (backslash, semicolon, comma, newlines; other control characters dropped). Lines are
  folded at 75 octets without cutting a multi-byte character, and end with CRLF.
- **HEAD** requests run the GET (Hono's default) and count toward the limit.
- **Done marking**: RFC 5545 has no "completed" status for an event (`STATUS:COMPLETED` is for to-dos), so done is
  shown only by the ✓ prefix.

## Decisions (settled before the build)

1. **One personal feed per person**: the cards assigned to them with a due date, across every workspace and board they
   can still read when it is read (the access rule on every read), excluding archived cards, lists, boards and
   workspaces. Done cards are included, marked, for 14 days after their due date.
2. **Window and size**: due dates from 30 days ago to 365 days ahead, at most 500 events, by due date. One bounded
   query; 2 database round trips per read.
3. **Events**: one VEVENT per card, all-day without a due time, 30 minutes at the due time with one. Title, "Board ›
   List" plus the link, `URL`, a stable `UID`, stamps from the card's last change, a ✓ for done cards. Nothing private
   beyond that. Proper escaping, folding, CRLF and `text/calendar; charset=utf-8`. The builder is a pure module
   (`src/server/ical.ts`) with unit tests.
4. **Link**: `GET /site-api/calendar/<token>.ics`, public. Every miss is the same 404. `private, max-age=300`,
   `noindex`, no cookies. Limited per token (60 a minute). No Site Cache for the content. A suspended or deleted
   account gets 404.
5. **Managing it**: Settings › Notifications, off by default. Turn on shows the link once with Copy and the steps;
   Reset (confirm) makes a new one and stops the old one; Turn off (confirm) deletes it. The UI says the link can't be
   shown again. Routes are the person's own row; the writes refuse the demo admin (D11), with a test.
6. **Storage**: `calendar_feeds` (`user_id` primary key, unique `token_hash`, `created_at`, `last_used_at`), cascade on
   user delete, in the account export without the hash. Migration `20261229160000_calendar_feed`.
7. **Plan gating**: all plans.

Decided while building (the brief was silent):

8. The routes are `/calendar-feed` (no `/me` prefix), next to the other per-person settings routes
   (`/notification-email`, `/morning-digest`).
9. The section lives on Settings › Notifications, beside the morning digest (the other "tell me about my due dates"
   setting).
10. The feed is mounted before `csrf` so it sets no cookie (see Routes).
11. `TRANSP:TRANSPARENT` on every event; no `STATUS` (see Edge cases).
12. Turn on and reset are limited to 10 an hour per person, and audited.
13. The calendar's name is "Lanefold: my cards", in English. The feed has no session, so no language to choose.

Changed after review:

14. The link is tied to the owner's `session_version`, so every security event ends it, not only suspension.
15. A per-address miss limit (20 per 10 minutes) before the lookup, like the public board.
16. The per-feed read limit is a Site Cache counter keyed on the token's hash, read beside the miss counter before
    the lookup, instead of `dbLimited` after it: one database round trip less per read, and no row per read.

## Tests

- `tests/ical.test.ts` (unit): escaping; folding at 75 octets with 2-, 3- and 4-byte characters; all-day vs timed,
  month, year and leap-day rollover; CRLF everywhere; the ✓; an empty title; the link pattern; log redaction.
- `tests/integration/calendar-feed.test.ts`:
  - turn on, reset (the old link is 404 at once) and turn off (404); only the hash is stored; the state route never
    returns the link or the hash; audit rows;
  - the feed lists only my assigned, dated cards I can read. Never in it: another person's card, an archived card,
    list, board or workspace, a private board without a seat, a workspace I left. Losing a seat drops the card on the
    next read;
  - no description, comment, label, name or email in the body;
  - the window, the done rule, the 500 cap (soonest first);
  - headers (content type, private cache, noindex, no-referrer, no `Set-Cookie`) and CRLF;
  - bad, unknown, wrong-case and one-character-off tokens: the same 404, no cookie;
  - a suspended account gets 404; account deletion removes the row;
  - sign out everywhere (the real route) ends the link: 404, Settings and the export show off, turning on again works;
    a direct session-version bump does the same;
  - the read limit per feed (from many addresses; no `login_attempts` rows), the miss limit per address (malformed and
    unknown tokens; another address still reads), and the turn-on limit per person;
  - signed out: 401 on all three management routes;
  - another person can't see, reset or turn off my feed;
  - the demo admin is refused on turn on and turn off;
  - the account export shows on/off and dates, never the hash.
- `tests/integration/authz-matrix.test.ts`: four new rows. `tests/guard-server-rules.test.ts`: the feed in the public
  route allowlist, with its reason.
