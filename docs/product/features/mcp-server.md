# MCP server: AI tools read and change cards (roadmap item 21)

Branch `feat/mcp-server`. On Trello the owner used an API key and an MCP server so Claude, Cursor or any AI workspace
could read boards, make and move cards, comment and attach files. Lanefold now does the same with its own pieces: a
small, versioned API for programs that are not a browser, on the platform's bearer-token sign-in, and an MCP server
package that calls it.

## Decisions (settled by the owner, 2026-12-30)

1. **Two parts.**
   - **(a) A versioned API for token clients**: `/site-api/mobile/v1/*`, code in `src/server/mobile/v1/`, contract
     `docs/api-contract-mobile-v1.md`, exactly as `docs/agent/mobile-api.md` says (the platform calls it "the phone app's
     API"; any program that signs in with a bearer token uses it: the MCP server today, a phone app later). Mobile code
     imports only `src/platform/`, `src/lib/`, `src/server/services/` and the Prisma client (`tests/mobile-boundary.test.ts`).
   - **(b) An MCP server package** in `mcp/` (`@lanefold/mcp`, bin `lanefold-mcp`): its own `package.json`, lockfile and
     `tsconfig`, Node 20+, stdio, dependencies `@modelcontextprotocol/sdk` and `zod` only. Excluded from the site's
     build, typecheck and tests (`tsconfig.json` excludes `mcp`; vitest only reads `tests/`).
2. **One implementation.** The card logic the API needs lived inside the website's route files, which mobile code may not
   import. It was MOVED, as it was, into `src/server/services/` (`boards.ts`, `card-detail.ts`, `search.ts`,
   `card-move-board.ts`, `sub-cards.ts`, `card-links.ts`); the website's routes now validate their input and call the
   same functions (the existing route tests pass unchanged). A service takes the request (`SiteReq`: the signed-in
   viewer, the request's database, `waitUntil` for after-answer work) and explicit inputs, decides access itself, and
   answers what the website's route answered. So every API write writes the same activity rows, realtime bumps,
   notifications, webhooks and Flow triggers as the website.
3. **Sign-in, no password stored.** `lanefold-mcp login --site https://<site>` asks for the email, calls the platform's
   `/site-api/auth/token/code`, asks for the 6-digit code, calls `/code/verify` (and `/two-factor` when a challenge comes
   back) and stores `{site, deviceId, refreshToken}` in `~/.config/lanefold-mcp/credentials.json` (mode 0600, folder
   0700). `logout` revokes and deletes the file; `whoami` shows the name. A random `X-Device-Id` per install, plus
   `X-App-Version` and `X-App-Platform: mcp`. The server refreshes once on `401 token_expired`, takes the newest
   tokens on `409 refresh_race`, and asks for `login` again on `signed_out`. Tokens are never logged and never sent
   anywhere but the configured site (an upload's bytes go to the storage URL with only that URL's own headers).
4. **Tools (v1)**: reads `list_workspaces`, `list_boards`, `get_board`, `search_cards`, `get_card`; writes `create_card`,
   `update_card`, `move_card`, `set_card_done`, `archive_card`, `add_comment`, `add_checklist`, `set_checklist_item`,
   `attach_file`, `add_sub_card`, `link_cards`. Reads carry `readOnlyHint`, `archive_card` `destructiveHint`. Answers are
   compact JSON with ids and names, never an email.
5. **Names are resolved on the server.** A list, label, person or board may be given by id or by name (no case, outer
   spaces ignored), among the things the caller may name: the board's open lists and labels, the people the card may be
   assigned to (the website's rule), the workspace's boards they can see. No match or more than one: `422 invalid_input`
   with `choices: [{id, name}]`, never a name they could not see.
6. **Server rules.** Every v1 route acts as the signed-in person with exactly the website's access (it IS the website's
   code): workspace and board in every `where`, private boards need a seat, viewers 403 on writes, outsiders 404.
   Every write refuses the store's read-only demo admin (403, D11). Rate limits per person: 120 reads and 60 writes a
   minute (`429 rate_limited`, `Retry-After: 60`; counted in the database, `soft-limit.ts dbLimited`: one small extra
   transaction per call, the price of a limit a parallel burst cannot pass). Bounded, keyset-paged reads.
7. **No migration.** No CORS (a browser page can't use these routes).

## Routes (contract: `docs/api-contract-mobile-v1.md`)

| Route | What | Service |
| --- | --- | --- |
| `GET /workspaces` | my workspaces | `listWorkspaces` |
| `GET /workspaces/:id/boards?after=&limit=` | boards I can see | `listBoards` |
| `GET /boards/:id` | lists with their first cards (15 each) | `getBoard` |
| `GET /lists/:id/cards?after=` | a list's next cards | `laneCards` |
| `GET /workspaces/:id/search?q=&order=&after=` | search with the app's operators | `searchCards` |
| `GET /cards/:id` | the whole card | `cardDetail`, `cardSubCards`, `cardLinks` |
| `POST /boards/:id/cards` | new card in a list (by name or id), with optional fields | `createCards`, `patchDetails`, `cardLabel`, `assign` |
| `PATCH /cards/:id` | title, description, due, priority, done, labels and members | `patchDetails`, `cardLabel`, `assign` |
| `POST /cards/:id/move` | to a list (top, bottom, after a card) or another board's list | `moveCard`, `moveCardToOtherBoard` |
| `POST /cards/:id/done` | done / not done | `patchDetails` |
| `POST /cards/:id/archive` | archive | `archiveCard` |
| `POST /cards/:id/comments` | comment | `addComment` |
| `POST /cards/:id/checklists` | checklist with items | `addChecklist`, `addChecklistItems` |
| `PATCH /checklist-items/:id` | tick / untick, new text | `patchChecklistItem` |
| `POST /cards/:id/attachments`, `POST /attachments/:id/complete` | the normal upload (grant, PUT to storage, complete) | `startAttachmentUpload`, `completeAttachment` |
| `POST /cards/:id/sub-cards` | sub-card | `addSubCard` |
| `POST /cards/:id/links` | link two cards | `addCardLink` |

## Not in v1
Deleting anything (cards are archived), boards and lists admin, custom fields, mentions in comments, an API key per
workspace (the person signs in; their own rights apply), webhooks management (item 12 has its own screen).

## Edge cases
- A multi-step write (create with labels, update with labels and members) resolves every name first, then writes step
  by step, each step its own transaction as on the website. If a later step is refused (a race), the answer is that
  refusal with `partial: {cardId}` so the client knows what was already done.
- Moving to another board at the top: moved to the end of the target list, then to the top (two steps, both recorded).
- `attach_file` checks the plan's file size and the allowed types twice (before the grant and when completing), as the
  card panel does; the bytes never pass through the Worker.
