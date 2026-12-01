# Security review (OWASP Top 10 + ASVS basics): Lanefold @ ba62768

Tested on the ATTACK server (`http://localhost:4398`, DB `audit_attack`), with users `sec-*`, `sec2-*` and `sec3-*`. Evidence is in `docs/audit/evidence/sec/`:
- `authz/`: world, matrix, cross-links, invites, lost access and access requests.
- `authn/`: sessions, reset, 2FA, enumeration, redirects, CSRF, deliveries, headers and admin escalation.
- `inject/`: SQL, XSS, mail, uploads, share tokens and import.

The authorization model held under every attack I ran. In the matrix, 1,079 requests went to 169 object-scoped endpoints across 10 wrong-actor scenarios. Every real breach candidate came back 404 or 403. The only exceptions are by design (personal actions such as star, watch and saved filters) or the cross-tenant access request reported as SEC-1. Nothing above **Low** was found.

## 1. Findings

| id | severity | title | location | evidence + label | failure scenario | impact | recommended fix | regression test to add | effort |
|---|---|---|---|---|---|---|---|---|---|
| SEC-1 | Low | Any signed-in account can file access requests on any board id in any tenant, notifying (and emailing) that tenant's admins | `POST /site-api/boards/:id/access-request`: `src/server/routes/board-access-requests.ts:78-119` | **Confirmed** live. `evidence/sec/authz/access-requests.mjs` → `out/access-requests.txt`; matrix rows S1–S5 (`out/matrix.jsonl`). | 1. `sec-out`, who belongs to no workspace, renames itself `Lanefold billing: pay at evil.example`.<br>2. It posts to `/boards/182`, `/183` (private) and `/185` (another tenant). Each returns `202 pending`.<br>3. Rows are stored, and a `notifications` row of kind `access_request` is created for each owner/admin.<br>4. The owner's bell and the request list show the attacker's name. Board ids are sequential, and no share link or token is needed. | Phishing text and nuisance delivered into other tenants' bells and access-request emails, under the owner's sender. A careless "Approve" seats a stranger as a guest on a private board. Bounded to 10 new requests per account per hour, and account sign-up is limited to 5 per IP per hour. Existence is not leaked: a missing board gets the same answer. | Store and notify only when the requester already has a legitimate path to the board: a workspace member of that board's workspace, an existing or former seat, or a request through a board link or invite token. For anyone else, keep the same `202` answer but store nothing. Alternatively, never put the requester's free-text name in emails. | Integration: a user with no membership or seat in workspace A POSTs `/boards/<A board>/access-request` → 202 and zero `board_access_requests` / `notifications` rows. | S |
| SEC-2 | Low | Invite and access-request emails carry attacker-written names, so the owner's sender can be used for phishing | `src/server/routes/members.ts:855-960`, `src/server/routes/board-members.ts:442-560`, `src/server/mail/templates.ts:319-347` | **Likely**: code trace. Mail cannot be relayed locally (no `RESEND_API_KEY`). HTML escaping is proved by `evidence/sec/inject/07-mail-templates.test.ts` (passes). | A verified user names their account or workspace `Lanefold billing: pay at evil.example` (60 characters fit). They then invite outside addresses. The subject and opening line repeat that text from the owner's sender domain, and mail clients turn the domain into a link. Limits: 10 per inviter per hour and 30 per workspace per hour. | Phishing under the owner's sender reputation; the owner's domain risks being blocked. | Use a fixed subject with no user-supplied names. In the body, quote names and neutralise URL- or domain-looking text (break the dots, or show the text outside a link context). | Unit: `renderInviteEmail` with a name containing `evil.example` → the subject equals the fixed text and does not contain the name. | S |
| SEC-3 | Low | File bytes are never checked against the declared type and size at completion | `src/server/routes/card-detail.ts:469-479,1241-1325`, `src/server/routes/chat-files.ts:41-50,70-110`, `src/server/routes/board-background.ts:37-41` | **Suspected.** In `evidence/sec/inject/06-upload-abuse.mjs`, HTML bytes declared as `image/png` are accepted, completed and served back as `image/png` with `nosniff`, so nothing executes locally. Production storage behaviour cannot be tested without a Site Key. | The client chooses `contentType` and `size`. `storage_used_bytes` and the plan's file-size check use the DECLARED size. Only the local dev stand-in rejects a size mismatch. If platform storage does not enforce the granted size, a user can understate the size to bypass storage or plan limits. | Plan or storage limits bypassed; content served under a type it isn't. Both depend on platform storage behaviour. | Use the `StoredFile` returned by `completeUpload()` (its real size and type) for the counter and the plan check. Refuse completion when it differs from the row. | Integration test with a stubbed `completeUpload` that returns a larger size → 409 or 422, counter unchanged. | S |

## 2. Checked and OK

**Authorization: matrix.** Run with `authz/world.mjs`, `world2.mjs` and `matrix.mjs`. Results are in `out/matrix.jsonl`, and the full table is in §5.
- **S1–S3** (an unrelated user, workspace B's owner, a removed ex-member) against every object of workspace A: 167 of 169 routes answered 404. The two exceptions were the access-request GET/POST (by design; see SEC-1).
- **S4**: a member against a private board with no seat: every board, lane, card, label, checklist, comment, attachment, field, option, flow, recurrence, filter, share, invite, export, workload, people and import route answered 404.
- **S5**: a board guest against another board and the workspace routes: all 404.
- **S6**: a member against another member's Inbox board (made via SQL, because no route creates Inbox boards at ba62768): all 404. The rows flagged in S6 used ids from the shared public board, so they were fixture mixing, not leaks.
- **S7 and S8**: a member against a DM between two others and a group chat they are not in. All 20 conversation, message, reaction, pin, read, mute, archive, members and attachment routes per chat answered 404, including message→card.
- **S9**: a viewer:
  - Every content write on fresh ids answered 403: checklist, item, field, option, card details, comment, new card, share, seat.
  - The 200s were personal actions: star, watch, lane prefs, saved filter, board chat open, viewer seat via join, leave.
  - The earlier "404 instead of 403" rows were ids another scenario had already deleted.
- **S10**: a member against admin-only workspace routes: join links, invites, member role, audit log and billing checkout answered 403. Board, template and channel creation, import and leave are member rights.

**Authorization: cross-links** (`authz/crosslink.mjs` → `out/crosslink.txt`).
- These were all refused with 404 or 422:
  - a label from a private board or another workspace applied to a card;
  - a custom field from another board or workspace;
  - a dropdown option from another field or board;
  - a cover attachment from another board or workspace;
  - a template from another workspace;
  - assigning an outsider, a guest of another board or a removed ex-member.
- Moves and copies:
  - `move-to-board` and `copy-to-board` into another workspace (actor a member of both), a private board with no seat, someone else's Inbox, or a board/lane mismatch: 404.
  - Plain move to a foreign lane: 404. `afterId` from another board: 409 stale.
  - `lanes/:id/move-cards` to a private or foreign lane: 404.
  - `lanes/:id/copy` with a foreign `boardId` and `cards/:id/copy` with a foreign `laneId`: the foreign id was ignored and the copy stayed on the source board (DB checked).
- Bulk with mixed ids (pub, private, workspace B) was refused as a whole (404), and nothing was archived (DB checked). Bulk label, move or assign with foreign ids: 422 or 404.
- message→card into a private or foreign lane, and from a DM the actor is not in: 404.
- A Trello chunk into another tenant's board, or under an import id that does not own the board: 404.
- Mentions of an outsider, workspace B's owner, a guest or an ex-member: no notifications were created (DB count 0→0). A mention of a member on a private card they cannot see produced no notification.
- `/cards/refs` with private, Inbox and foreign ids returned only the visible card. An outsider got an empty list. Chat `#N` ref ids outside the sender's view are dropped.
- Search for private card titles, comments, DMs, group messages or Inbox: nothing leaked. A guest or ex-member searching got 404.

**Authorization: losing access** (`authz/lost-access.mjs`). After a private-board seat was removed, these were cleaned:
- notifications (rows deleted);
- the unread count;
- My Day;
- card detail (404);
- `/cards/refs`.

**Privilege escalation** (`crosslink.mjs`, `invites.mjs`, `authn/admin-escalation.mjs`):
- **Workspace roles:**
  - A member promoting themselves: 403.
  - An admin making themselves or someone else owner: 422.
  - An admin demoting or removing the owner: 403.
  - An admin transferring ownership: 403.
  - A join link with role `owner`: 422. A member creating a join link: 403.
- **Board seats and links:**
  - A board invite link with role `admin`: 422 (only member or viewer are allowed).
  - A member taking an admin seat for themselves: 403. A viewer taking a member seat: 403.
- **Guests:**
  - Changing their own seat, inviting, making a link, sharing: 403.
  - Opening a workspace channel or DM, self-joining another board, reading workspace chat-people: 404.
- **Invites and join links:**
  - An email-bound invite used by another account: 404. A single-use invite reused: 404.
  - A join link with `maxUses` 1 under a parallel accept: exactly one 201.
  - A revoked link: 404. An ex-member re-using an old board link: 404.
- **Access requests:** approve or decline by the requester, a viewer, an outsider or another tenant's owner: 404. Approve with role `admin`: 422.
- **Site admin APIs** (`/admin/*`, `/user-search`, `/billing/settings`, `/billing/plans`, `/billing/workspaces`) as a plain user: 403. A limited admin cannot grant `admin` or `owner`, or permissions it does not hold (`canDelegate`).

**Privacy:**
- Workspace members, member search, chat-people, card people and board members return names only.
- Admins see masked emails (`s•••@•••.com`), plus their own address.
- Exports contain no emails.
- Account preflight returns only the caller's own data.

**Authentication and sessions** (`authn/*`, managed core):
- **Cookies:** HttpOnly and SameSite=Lax. Production names are `__Host-` (`src/platform/auth/cookies.ts`); local http drops Secure.
- **Refresh tokens:** rotate. Reuse inside the race window gives 409; reuse after 11.5 s revokes the whole family, including the legitimate session.
- **Sign-out:** logout and logout-all revoke the access and refresh tokens of other devices.
- **Tokens:** a tampered `sub` or `alg:none` is rejected.
- **Password reset:** single use; older links die after a reset; expired links are rejected; existing sessions are killed.
- **Two-step sign-in:**
  - The password step alone gives no session, and the challenge cookie is not accepted as an access token.
  - An emailed code cannot bypass two-step.
  - A TOTP code is not replayable, and a recovery code is single use.
  - Brute force on the code is stopped with 429 after 10 tries across 15 IPs.
- **Account enumeration:** login, register, forgot, resend and code all give identical bodies with no timing gap (register medians 418 vs 419 ms).
- **Email change:** needs the password, the link goes to the new address only, it is single use, and other sessions are revoked.
- **Special routes:** `/auth/demo-login` is 404. `/auth/owner` with a fake ticket gives 401, and its `next=//evil` is ignored. `/dev-files` gives 404 for a guessed id and 403 for a cross-site PUT.
- **`next` redirects:** `//evil`, `/\evil`, `%2F%2F`, `javascript:`, `https://evil`, tab and control characters all fall back to `/app`. Values such as `/app/../..//evil.com` pass `safeNext`, but resolve to the same origin (`https://site//evil.com`; `location.assign`). `/portal//evil.com` → `/dashboard/evil.com`.

**CSRF** (`authn/csrf.mjs`):
- No token, a wrong token, a cross-site Origin, `Origin: null`, `Sec-Fetch-Site: cross-site` or `same-site`, and text/plain or urlencoded forms: all 403.
- `/checkout` (mounted before `csrf`): a cross-site form gives 403; a form with no Origin and no token gives 403; a JSON post without a token gives 403.
- No `Access-Control-Allow-Origin` is sent for a foreign Origin, including the preflight.

**Webhooks and jobs** (`authn/deliveries.mjs`):
- `/_platform/jobs` and `/_platform/payments` answer 503 `no_secret` locally.
- The signature verifier was exercised offline with the real function: a wrong secret, a changed body, a stale or future timestamp, an empty or missing `v1`, upper-case hex and a float `t` were all rejected.
- The provider webhook paths without the platform prefix are refused by `csrf`.

**Injection, XSS and SSRF** (`inject/*`):
- **SQL:** about 260 raw queries are all tagged templates, with no `Unsafe` and no `Prisma.raw`. ILIKE input goes through `likeEscape`. Live payloads did nothing.
- **Stored XSS:** payloads in every text field were rendered in headless Chrome (`/app` boards, cards, chat, My Day, `/b/<token>/`). Nothing executed.
- **Markdown and URLs:** markdown renders to React text only. `safeUrl` allows http, https and mailto. Link attachments must be `https:` with no credentials. Trello links get the same check. CSV cells get a formula-injection prefix.
- **SSRF:** the only server-side `fetch` is the fixed Resend endpoint.
- **Mail:** every template escapes HTML. CR/LF in subjects and recipients is refused.

**Uploads:**
- SVG, HTML, JS and octet-stream are refused. Bad sizes are refused.
- CR/LF and quotes are stripped from file names.
- Only images and PDF are shown inline; `/view` checks access, then redirects to a short-lived link.

**Public share links:**
- The 256-bit token is stored as SHA-256.
- Rotating or revoking kills the old link (404).
- `noindex`, `X-Robots-Tag` and `Referrer-Policy: no-referrer` are sent.
- No emails, comments or files are exposed.

**Secrets and client bundle:**
- The `node:crypto` warning comes from `src/lib/rules.ts` and `src/lib/password-checks.ts`, which import `PASSWORD_LIMITS` from `src/platform/auth/password.ts`. The client chunk `dist/client/_astro/rules.*.js` (3 KB) contains only `{min:10,max:128}`, the common-password list and DOM helpers: no scrypt or hashing code, and no `node:crypto`.
- `dist/client` has no hits for `JWT_SECRET`, `DATABASE_URL`, `RESEND`, `SITE_KEY`, `postgres://`, `sk_`, `whsec_`, `prisma` or `$queryRaw`.

**Headers:**
- `public/_headers` matches `src/platform/headers.ts`: nosniff, Referrer-Policy, Permissions-Policy, COOP, `X-Frame-Options: DENY` and HSTS.
- Prerendered pages carry a meta CSP with no `unsafe-inline` or `unsafe-eval` (script and style are hashes only, `object-src 'none'`, `connect-src 'self'`).
- SSR routes get the CSP as a header (`cspDestination` is `header` for non-prerendered routes in `dist/server`).
- SSR pages that read the visitor send `private, no-store`.

**Logs:**
- `dev.log` holds no invite, join or board-link tokens (`lj_`, `bl_`, `iv_`).
- Sign-up codes and reset or verify links appear only because no Site Key is set locally (documented dev behaviour, `auth.md`).
- Public share tokens appear in URL paths of the dev access log, as any path-token link would.

## 3. Not checked

- **Workspace billing checkout as admin returns 500 locally.** The cause is `createCheckout` / `listGateways` with no Site Key (the `dev.log` error message is empty). Paid upgrade paths and the payment webhook end to end need a staging site with a Site Key and a sandbox gateway; that belongs to the billing area.
- **CSP enforcement live:** the dev server sends no CSP. Proving that a CSP header actually blocks an injected script on SSR pages (`/app/*`, `/b/<token>/`) needs the built Worker running in `wrangler dev`, which this brief does not allow.
- **Production cookie flags (`__Host-`, Secure) and HSTS over HTTPS:** checked by code only; this needs an HTTPS deployment.
- **Production trailing-slash redirects for `//evil.com/` paths** (Cloudflare and the built Worker): the dev server answers 200 with no redirect.
- **Platform storage:** whether it enforces the granted size and type, and its `Content-Disposition` and `nosniff` headers (SEC-3). This needs a Site Key and storage.
- **Real email rendering of invite and access-request emails** (SEC-2): needs a Resend key and an inbox, which the brief forbids.
- **The site owner ("View as admin") paths:** cannot be reproduced locally.

## 4. System map covered

- **Workspace and members:** `/workspaces/:id` (PATCH, transfer, archive, restore, leave), members (GET, PATCH, DELETE), `members/search`, `join-links` (list, create, revoke), `invites` (list, create, revoke, email), `/invites/accept` (workspace link, email-bound invite, board link `bl_`), `audit`, `billing`, `billing/checkout`, `card-templates`, `conversations`, `chat-people`, `search`, `import/trello/{dry-run,start}`, `boards/archived`.
- **Boards:** GET, PATCH, star, `rev`, `changes`, lanes, labels, fields (and `fields/order`), `field-values`, `saved-filters`, `flows`, `share`, `stale-days`, `members` (and `candidates`, `/:userId`), `join`, `sharing`, `invites`, `invite-link`, `access-request(s)`, `background`, `duplicate`, `archived-cards`, `archived-lanes`, `workload`, `people`, `conversation`, `export.json`, `export.csv`, `import/trello/cards`, `cards/bulk`.
- **Lanes:** PATCH, `move`, `archive`, `restore`, `cards` (GET and POST), `copy`, `move-cards`, `archive-cards`, `sort`, `prefs`.
- **Cards:** PATCH, `move`, `archive`, `restore`, `detail(s)`, `watch`, `activity`, `people`, `labels/:id`, `members/:id`, `checklists`, `comments`, `attachments/{link,upload}`, `cover`, `copy`, `fields/:id`, `move-to-board`, `copy-to-board`, `recurrence`, `save-template`, `apply-template`.
- **Other card objects:** `/checklists/:id` (and items), `/checklist-items/:id`, `/comments/:id` (and reactions), `/attachments/:id` (`complete`, `view`, PATCH, DELETE), `/labels/:id`, `/fields/:id` (and options), `/field-options/:id`, `/flows/:id`, `/saved-filters/:id`, `/card-templates/:id`.
- **Chat:** `/conversations/:id` (and `messages`, `read`, `mute`, `archive`, `members`, `attachments`), `/messages/:id` (PATCH, DELETE, `reactions`, `pin`, `card`), `/chat/attachments/:id` (`complete`, `view`, DELETE), `/cards/refs`.
- **Personal and notifications:** `/notifications` (and `/:id/read`, `read-all`, `unread-count`), `/my-day`, `/guest-boards`, `/account/delete-preflight`, `/access-requests/:id/{approve,decline}`.
- **Public:** `/public/boards/:token`, `/b/:token/`.
- **Managed core:** `/auth/*` (login, register, code, forgot, reset, refresh, logout, logout-all, two-factor, email change, sessions, demo-login, owner), `/admin/*`, `/dev-files/:id`, `/checkout`, `/_platform/{jobs,payments}`.

## 5. Authorization matrix (endpoint × actor, observed status; `*` = differs from expected)

**Scenarios.** Expected is 404 for S1–S8 (invisible) and 403 for S9–S10 (visible but forbidden).

| Scenario | Actor | Target |
|---|---|---|
| S1 | unrelated user (`sec-out`) | workspace A objects |
| S2 | owner of workspace B | workspace A objects |
| S3 | removed ex-member | workspace A objects |
| S4 | workspace member | private board, no seat |
| S5 | guest of board G | another board in A and the workspace routes |
| S6 | member | another member's Inbox (board, lane, card and label ids; other ids are the public board's) |
| S7 | member | DM between two others |
| S8 | member | group chat they are not in |
| S9 | workspace viewer | writes on a visible board |
| S10 | member | write and admin workspace routes |

**How to read the `*` cells:**
- Access-request rows: see SEC-1.
- S6 `*` rows: public-board ids the member may legitimately use (fixture mixing).
- S9 `*` 200s: personal actions (star, watch, prefs, saved filter, board chat, viewer self-seat, leave).
- S9 404s on checklists, items, fields and options: ids that S6 had already deleted. Re-run on fresh ids in `out/crosslink.txt`: all 403.
- S9 404s that are correct because the target is invisible to the viewer: approve/decline (the request is on the private board), `notifications/:id/read` (another user's notification), `saved-filters/:id` (another user's filter), `copy-to-board` (workspace B's board) and `attachments/:id/complete` (a link attachment, not an upload).
- S6 422 on `lanes/:id/move-cards`: the fixture's target lane was empty, so the body validator answered first.
- S10 `*` 200/201: member rights (create board, template or channel, import, leave, read billing).
- S10 404s on transfer, archive and restore: the member had already left in the run (re-joined afterwards).
- 422 cells: the body validator ran before the guard; the cross-link script re-tested those routes with valid bodies.

| endpoint | S1 | S2 | S3 | S4 | S5 | S6 | S7 | S8 | S9 | S10 |
|---|---|---|---|---|---|---|---|---|---|---|
| `GET /workspaces/:id/billing` | 404 | 404 | 404 |  | 404 |  |  |  |  | 200* |
| `POST /workspaces/:id/billing/checkout` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `GET /boards/:id/access-request` | 200* | 200* | 200* | 200* | 200* | 200* |  |  |  |  |
| `POST /boards/:id/access-request` | 202* | 202* | 202* | 202* | 202* | 202* |  |  | 200* |  |
| `GET /boards/:id/access-requests` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /access-requests/:id/approve` | 404 | 404 | 404 |  | 404 |  |  |  | 404* |  |
| `POST /access-requests/:id/decline` | 404 | 404 | 404 |  | 404 |  |  |  | 404* |  |
| `POST /boards/:id/background/upload` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /boards/:id/background/:uploadId/complete` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/background` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `DELETE /boards/:id/background` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /workspaces/:id/boards/archived` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `GET /boards/:id/archived-cards` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /boards/:id/archived-lanes` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /lanes/:id/restore` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /boards/:id/duplicate` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/members` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /boards/:id/members/candidates` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `PUT /boards/:id/members/:userId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /boards/:id/members/:userId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /boards/:id/join` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `PATCH /boards/:id/sharing` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/invites` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  | 403 |
| `POST /boards/:id/invites` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 | 403 |
| `DELETE /boards/:id/invites/:inviteId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 | 403 |
| `GET /boards/:id/invite-link` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/invite-link` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /boards/:id/invite-link` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/people` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /boards/:id/share` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/share` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /boards/:id/share` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/stale-days` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `PUT /boards/:id/stale-days` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/workload` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /workspaces/:id/boards` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `POST /workspaces/:id/boards` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 201* |
| `GET /boards/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `PATCH /boards/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /boards/:id/star` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `DELETE /boards/:id/star` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `GET /boards/:id/rev` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /boards/:id/changes` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/lanes` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /lanes/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /lanes/:id/move` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /lanes/:id/cards` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /lanes/:id/cards` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /cards/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/move` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/restore` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/labels` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /cards/:id/detail` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `PATCH /cards/:id/details` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /cards/:id/watch` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `DELETE /cards/:id/watch` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `GET /cards/:id/activity` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /cards/:id/people` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/labels` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /labels/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /labels/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /cards/:id/labels/:labelId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /cards/:id/labels/:labelId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /cards/:id/members/:userId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /cards/:id/members/:userId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/checklists` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /checklists/:id` | 404 | 404 | 404 | 404 | 404 | 200* |  |  | 404* |  |
| `DELETE /checklists/:id` | 404 | 404 | 404 | 404 | 404 | 200* |  |  | 404* |  |
| `POST /checklists/:id/items` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `PATCH /checklist-items/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `DELETE /checklist-items/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `GET /cards/:id/comments` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /cards/:id/comments` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /comments/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /comments/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /comments/:id/reactions` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /comments/:id/reactions` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/attachments/link` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/attachments/upload` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /attachments/:id/complete` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `GET /attachments/:id/view` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `PATCH /attachments/:id` | 404 | 404 | 404 | 404 | 404 | 403* |  |  | 403 |  |
| `DELETE /attachments/:id` | 404 | 404 | 404 | 404 | 404 | 403* |  |  | 403 |  |
| `PUT /cards/:id/cover` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/field-values` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/fields` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /boards/:id/fields/order` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /fields/:id` | 404 | 404 | 404 | 404 | 404 | 200* |  |  | 404* |  |
| `DELETE /fields/:id` | 404 | 404 | 404 | 404 | 404 | 200* |  |  | 404* |  |
| `POST /fields/:id/options` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `PATCH /field-options/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `DELETE /field-options/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `POST /cards/:id/copy` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /cards/:id/fields/:fieldId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/copy-to-board` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `GET /cards/:id/recurrence` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `PUT /cards/:id/recurrence` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /cards/:id/recurrence` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /workspaces/:id/card-templates` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `POST /workspaces/:id/card-templates` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 201* |
| `POST /cards/:id/save-template` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/apply-template` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /card-templates/:id` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `GET /conversations/:id` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `GET /workspaces/:id/members/search` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `POST /messages/:id/card` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `POST /conversations/:id/attachments` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `POST /chat/attachments/:id/complete` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `DELETE /chat/attachments/:id` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `GET /chat/attachments/:id/view` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `GET /workspaces/:id/conversations` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `POST /workspaces/:id/conversations` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 201* |
| `GET /boards/:id/conversation` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/conversation` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `GET /conversations/:id/messages` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `POST /conversations/:id/messages` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `POST /conversations/:id/read` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `PUT /conversations/:id/mute` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `DELETE /conversations/:id/mute` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `PUT /conversations/:id/archive` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `DELETE /conversations/:id/archive` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `GET /conversations/:id/members` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `GET /workspaces/:id/chat-people` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `PATCH /messages/:id` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `DELETE /messages/:id` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `PUT /messages/:id/reactions` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `DELETE /messages/:id/reactions` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `PUT /messages/:id/pin` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `DELETE /messages/:id/pin` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `GET /boards/:id/flows` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/flows` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /flows/:id` | 404 | 404 | 404 | 404 | 404 | 403* |  |  | 403 |  |
| `DELETE /flows/:id` | 404 | 404 | 404 | 404 | 404 | 403* |  |  | 403 |  |
| `POST /workspaces/:id/import/trello/dry-run` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 200* |
| `POST /workspaces/:id/import/trello/start` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 201* |
| `POST /boards/:id/import/trello/cards` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/export.json` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /boards/:id/export.csv` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /lanes/:id/copy` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /lanes/:id/sort` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /lanes/:id/prefs` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `GET /workspaces/:id/members` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `DELETE /workspaces/:id/members/:userId` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `GET /workspaces/:id/join-links` | 404 | 404 | 404 |  | 404 |  |  |  |  | 403 |
| `POST /workspaces/:id/join-links` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `DELETE /workspaces/:id/join-links/:linkId` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `GET /workspaces/:id/invites` | 404 | 404 | 404 |  | 404 |  |  |  |  | 403 |
| `POST /workspaces/:id/invites` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `DELETE /workspaces/:id/invites/:inviteId` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `POST /workspaces/:id/invites/:inviteId/email` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `POST /notifications/:id/read` | 404 | 404 | 404 |  | 404 |  |  |  | 404* |  |
| `GET /boards/:id/saved-filters` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/saved-filters` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 201* |  |
| `PATCH /saved-filters/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `DELETE /saved-filters/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `GET /workspaces/:id/search` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `GET /workspaces/:id/audit` | 404 | 404 | 404 |  | 404 |  |  |  |  | 403 |
| `PATCH /workspaces/:id` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `POST /lanes/:id/archive` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/archive` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /boards/:id/cards/bulk` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/move-to-board` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /lanes/:id/move-cards` | 404 | 404 | 404 | 404 | 404 | 422* |  |  | 403 |  |
| `POST /lanes/:id/archive-cards` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /workspaces/:id/members/:userId` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `POST /workspaces/:id/leave` | 404 | 404 | 404 |  | 404 |  |  |  | 200* | 200* |
| `POST /workspaces/:id/transfer` | 404 | 404 | 404 |  | 404 |  |  |  | 404* | 404* |
| `POST /workspaces/:id/archive` | 404 | 404 | 404 |  | 404 |  |  |  | 404* | 404* |
| `POST /workspaces/:id/restore` | 404 | 404 | 404 |  | 404 |  |  |  | 404* | 404* |
