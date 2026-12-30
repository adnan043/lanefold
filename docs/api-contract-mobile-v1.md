# Phone app API contract: v1

What version 1 of the phone app's API takes and answers: `/site-api/mobile/v1/*`, the routes in
`src/server/mobile/v1/` (`docs/agent/mobile-api.md`). App builds in people's phones call this version for months:
never remove or rename a field or route here, and never change what one means or its type. A breaking change is
version 2 (`src/server/mobile/v2/`, `docs/api-contract-mobile-v2.md`). Keep this file up to date in the same change.

Base: `https://<this site>/site-api/mobile/v1`. Errors: `{error, message}` (and `fields` on `422 invalid_input`).
Every call sends `X-Device-Id`, `X-App-Version` (`1.4.0+12`) and `X-App-Platform` (`android`, `ios`, `web`).
Signed-in calls send `Authorization: Bearer <accessToken>`.

## Sign-in (the platform's, not versioned: `/site-api/auth/token…`)
- `POST /site-api/auth/token` `{email, password}` → `200 {ok, user: {id, name, email, emailVerified}, accessToken, refreshToken, tokenType, expiresIn}`
  or `202 {twoFactor: true, challenge}`. Errors: `401 invalid_credentials`, `403 email_unverified | account_suspended | owner_account`, `429 rate_limited`.
- `POST /site-api/auth/token/two-factor` `{challenge, code}`, `POST /site-api/auth/token/code` `{email}`,
  `POST /site-api/auth/token/code/verify` `{email, code}`, `POST /site-api/auth/register` `{email, name, password}`,
  `POST /site-api/auth/token/register/verify` `{email, code}`: as above.
- `POST /site-api/auth/token/refresh` `{refreshToken}` → new tokens; `409 refresh_race`, `401 signed_out`.
- `POST /site-api/auth/token/revoke` `{refreshToken}` → `{ok: true}`. `POST /site-api/auth/logout-all` (signed in) → `{ok: true}`.

## GET /status
Auth: none. Answer 200: `{ok: true, apiVersion: 'v1', appVersion: string | null, platform: string | null}`.
Since: 0.10.34. Used by: the app's "can I reach the server" check.

## GET /me
Auth: signed in. Answer 200: `{user: {id: number, name: string | null, email: string | null, emailVerified: boolean}}`.
Errors: `401 token_expired` (refresh once, retry once), `401 signed_out`.
Since: 0.10.34. Used by: the app's account screen.

## Cards, boards and lists (roadmap item 21: the MCP server's API, `docs/product/features/mcp-server.md`)

Every route below: Auth: signed in (bearer). Reads count against 120 a minute per person, writes against 60
(`429 rate_limited`, `Retry-After: 60`). Every write refuses the store's read-only demo admin (`403 forbidden`).
Access is the website's own (the same code, `src/server/services/`): a workspace, board or card the person can't see
is `404 not_found`; a viewer's write `403 forbidden`; an archived board or a read-only workspace `409`. Refusals carry
the website's `{error, message}` (and `fields`, `fieldCodes` on `422 invalid_input`). No answer holds an email.
A **ref** is an id (number) or a name (string, 1 to 200 characters, matched without case or outer spaces) among what
the person may name there; a name that matches nothing or several is `422 invalid_input` with
`fieldCodes: {<field>: 'unknown' | 'ambiguous'}` and `choices: [{id, name}]` (at most 50).
A **card summary** is `{id, number, title, listId, dueDate: 'YYYY-MM-DD' | null, dueAt: ISO | null, priority, done,
archived, labels?: [{id, name}], labelCount?, members?: [{id, name}], memberCount?, checklist: {done, total},
commentCount, attachmentCount, subCards?: {done, total}, parentId?}` (labels and members: the first 4 and 3).
A **card** is `{id, number, title, description, board: {id, name}, list: {id, name}, startDate, dueDate, dueAt,
priority, done, archived, createdAt, labels: [{id, name}], members: [{id, name}], checklists: [{id, title, items: [{id,
text, done, assignee?, dueDate?}]}], comments: [{id, author, text, edited, createdAt}] (the newest 20), moreComments,
attachments: [{id, name, kind: 'file' | 'link', contentType, size, url? (links only), uploadedBy, createdAt}], canWrite}`;
`GET /cards/:id` adds `parent, subCards: [{id, number, title, list, done, archived}], links: [{id, kind, card: {id,
number, title, board, list, done} | null}], mirroredOn: [{board, list}]` (a linked card the person can't open is `null`).
Since: item 21 (2026-12-30). Used by: the MCP server (`mcp/`).

## GET /workspaces
Answer 200: `{items: [{id, name, role, plan}]}`.

## GET /workspaces/:id/boards?after=&limit=
`limit` 1 to 30 (default 30). Answer 200: `{items: [{id, name, visibility, starred}], next: string | null}`, newest first.

## GET /boards/:id
Answer 200: `{board: {id, workspaceId, name, visibility, archived, role, canWrite}, lists: [{id, name, cardCount,
cards: [card summary] (the first 15), more: boolean, next: string | null}]}`. More cards: `GET /lists/:id/cards?after=<next>`
(no `after` when `more` is true and `next` is null).

## GET /lists/:id/cards?after=&limit=
Answer 200: `{items: [card summary], next: string | null}` (30 a page).

## GET /workspaces/:id/search?q=&order=&after=
`q`: words, "phrases", -exclusions and the app's operators (`board:` `list:` `label:` `member:` `due:` `is:` `has:`; `#42`
a card number); `order`: `updated` (default) or `due`. Answer 200: `{items: [{id, number, title, board: {id, name},
list, dueDate, done, priority, archived, labels: [name], matchedIn?, snippet?}], next: string | null}` (20 a page).
Errors: `422 invalid_input` (a query the parser refuses), `429 rate_limited` (also the search's own 90 a minute).

## GET /cards/:id
Answer 200: `{card: card}` (with parent, sub-cards and links).

## POST /boards/:id/cards
Body: `{list: ref, title: string (1-200), description?: string (≤ 20000), dueDate?: 'YYYY-MM-DD' | null, priority?:
'none' | 'low' | 'medium' | 'high' | 'urgent', labels?: [ref] (≤ 10), members?: [ref] (≤ 10)}`. The card goes at the
bottom of the list. Answer 201: `{card: card}`. Errors: `409 lane_card_limit`; a later step refused after the card was
made answers that refusal with `partial: {cardId}`.

## PATCH /cards/:id
Body (at least one): `{title?, description?, dueDate?, priority?, done?: boolean, addLabels?: [ref], removeLabels?:
[ref], addMembers?: [ref], removeMembers?: [ref]}` (≤ 10 refs each). Answer 200: `{card: card}`; `partial: {cardId}` as above.

## POST /cards/:id/move
Body: `{list: ref, board?: ref (another board of the card's workspace), position?: 'top' | 'bottom' (default), afterCardId?: number}`.
Answer 200: `{card: {id, board: {id, name}, list: {id, name}}}`. Errors: `409 stale` (`afterCardId` is not in that list), `409 lane_card_limit`.

## POST /cards/:id/done
Body: `{done: boolean}`. Answer 200: `{card: {id, title, done}}`.

## POST /cards/:id/archive
Answer 200: `{card: {id, archived: true}}`.

## POST /cards/:id/comments
Body: `{text: string (1-5000), clientId?: string (1-64 letters, digits, - _)}`. Answer 201: `{comment: {id, author, text,
createdAt}}`; the same `clientId` again answers 200 with `repeated: true` and adds nothing. Errors: `429 rate_limited` (20 comments a minute).

## POST /cards/:id/checklists
Body: `{title: string (1-100), items?: [string (1-300)] (≤ 20)}`. Answer 201: `{checklist: {id, title, items: [{id, text, done}]}}`.

## PATCH /checklist-items/:id
Body: `{done?: boolean, text?: string (1-300)}`. Answer 200: `{item: {id, done?, text?}, card: {id, checklist: {done, total}}}`.

## POST /cards/:id/attachments
Body: `{name, contentType, size}` (the plan's file size and the allowed types, as the card panel). Answer 201:
`{attachmentId, upload: {method: 'PUT', url, headers, expiresAt}}`: PUT the bytes to `url` with exactly `headers` (it
goes straight to the storage; send no bearer token there), then complete. Errors: `413 file_too_large`, `422`, `429`.

## POST /attachments/:id/complete
Answer 200: `{attachment: {id, name, contentType, size}}` (or `{ok: true}` when already completed). Errors: `409 file_mismatch`, `413 file_too_large`.

## POST /cards/:id/sub-cards
Body: `{title}` (a new card at the bottom of this card's list) or `{cardId}` (a card of the same board). Answer 201:
`{subCard: {id, number, title, list, done}}`. Errors: `409`/`422` with the sub-card rules' words (one level, 50 per card).

## POST /cards/:id/links
Body: `{cardId: number, kind?: 'relates' (default) | 'duplicates' | 'duplicated_by'}` (a card the person can read, same
workspace). Answer 201: `{link: {id, kind, card: {id, number, title, board, list} | null}}`. Errors: `409 already_linked`, `409 link_limit`.

<!-- One section per route: method and path, auth (none, signed in, a permission), request fields, answer fields
with types, errors, since, who uses it. Fields marked `deprecated` stay until the owner says no installed build uses them. -->
