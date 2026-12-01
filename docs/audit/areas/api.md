# API (HTTP fuzz, limits, idempotency, CORS): Lanefold audit at `ba62768`

Evidence: `docs/audit/evidence/api/` — all scripts run against the ATTACK server (`AUDIT_BASE=http://localhost:4398`, DB `audit_attack`), users `api-*@audit.example.com` (created with `mkuser.mjs`, then given the `member` site role like a real sign-up), a unique `cf-connecting-ip` per request.

| Script | What |
| --- | --- |
| `routes.mjs` | catalogue of all 251 routes (extracted from source, multiline-aware: 203 Lanefold + 43 managed core + `/health`, `/me` + 3 removed Inbox routes), fixture ids per `:param`, valid bodies |
| `fixtures.mjs` | builds two tenants (A, B) with workspace/boards/lanes/cards/comments/checklists/labels/fields/flows/filters/templates/chat/share/join links/invites → `out/fixtures.json` |
| `fuzz.mjs` | per route: unauth, valid, other tenant (B on A's ids), bad path ids, bad query values, malformed JSON, wrong Content-Type, >64 KB bodies (with and without Content-Length), extra/missing/wrong-typed fields, NUL/lone surrogate/RTL+zero-width/10k strings, 1000-element arrays; a DB fingerprint of the fuzzing tenants before/after every group of must-fail requests (side effects). `--destructive-only` re-runs DELETEs and destructive POSTs last. → `out/results.jsonl`, `out/results-destructive.jsonl`, `out/side-effects.json` |
| `summarize.mjs` | per-endpoint table → `out/summary.md`, `out/endpoint-table.md` |
| `limits.mjs` | every promised rate limit sequential AND concurrent, idempotency (chat `clientId`, comments, Trello chunk re-send, bulk, checkout key, invite e-mail) → `out/limits*.json` |
| `cors.mjs` | preflight, cross-site writes with a live session, `/checkout` before `csrf`, cookie flags → `out/cors.json` |

Totals: 8,761 fuzz requests over 251 routes; 257 responses were 5xx (all explained below). Server log for stacks: `$S/repo2/.astro/dev.log` (the attack server's `astro dev --json` log; `$S/attack-server.log` holds only the start line).

## 1. Findings

| id | severity | title | location | evidence + label | failure scenario | impact | recommended fix | regression test to add | effort |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| API-1 | Medium | Malformed or empty JSON body answers **500 internal_error** on 101 routes | `src/server/app.ts:153` (`onError` never checks `HTTPException`); thrown by `hono/validator` (`node_modules/hono/dist/validator/validator.js:18`) | **Confirmed**, fuzz probes `malformed-json` / `empty-body-json-ct` on every route with a `validator('json')` (`out/results*.jsonl`, list in `out/endpoint-table.md` "malformed JSON"); log line `site-api PATCH /site-api/workspaces/24: Malformed JSON in request body` | `PATCH /site-api/workspaces/24` with `Content-Type: application/json` and body `{"a":` (or an empty body) → `500 {"error":"internal_error","message":"Something went wrong."}`; same on `/cards/:id/comments`, `/admin/users/:id`, `/workspaces/:id/transfer`, … (only `/checkout`, which parses by hand, answers 400) | A client bug, a truncated request on a flaky mobile link, or any scanner produces 5xx: error-rate alerts and 5xx dashboards fill with noise, the real 500s hide, clients treat a permanent 4xx as retryable (the portal's retry logic retries 5xx). Breaks the documented contract (`site-api.md`: errors are `{error, message}` 4xx for bad input) | In `onError`: `if (err instanceof HTTPException) return c.json(problem('invalid_input', 'The request body is not valid JSON.'), err.status === 400 ? 400 : err.status)` before the 500 branch | Unit/integration: `PATCH /workspaces/:id` with body `{"a":` → 400 `invalid_input`; and one table-driven test over a few routes | S |
| API-2 | Medium | NUL byte (and, on JSON-meta routes, a lone UTF-16 surrogate) in any text field answers 500 instead of 422 | `src/server/validation.ts:43` `textField` (no control-char check); 26 routes; jsonb `meta` writes (activity) reject `\ud800` | **Confirmed**, probes `poison:<field>=nul` / `=surrogate`; logs `prisma P2039` (NUL) and `prisma P2007` (surrogate in jsonb) — e.g. `POST /lanes/:id/cards`, `POST /cards/:id/comments`, `POST /cards/:id/checklists`, `POST /lanes/:id/copy`, `PATCH /fields/:id`, `PATCH /auth/me` (managed core) | `POST /site-api/workspaces` `{"name":"a\u0000b"}` → 500; `POST /cards/17/checklists` `{"title":"a\ud800b"}` → 500 (P2007) | Same as API-1 (5xx noise, retry storms), plus any import or paste of text containing `\0` (copy from some PDFs/terminals) fails with "Something went wrong" instead of a field error the user can fix. Chat already strips these (`chat.ts:76`), the rest of the API does not | In `textField`: reject (`code: 'invalid'`) or strip `[\u0000]` and lone surrogates (`/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/`) — one place covers ~25 routes; `PATCH /auth/me` is managed core (report upstream). Same check in `paramValue` for string path ids (`/memberships/%00/cancel` → P2039 500) | Unit test on `textField` for `\u0000` and `\ud800`; integration: `POST /workspaces {name:"a\u0000b"}` → 422 | S |
| API-3 | Medium | Per-user rate limits are read-then-write: a parallel burst passes them all (chat 20/min, invites 30/h, search 90/min, join-token misses 10/10 min) | `src/server/routes/chat.ts:1119-1150`; `members.ts:239-260` (`createdRecently`), `members.ts:1133`; `search.ts:33` + `soft-limit.ts` | **Confirmed**, `limits.mjs` (`out/limits.json`, `out/limits-*.json`): sequential limits hold (chat 429 at #21 with `Retry-After: 30`, comments at #21, search at #91, invites at #32, join misses at #11) but **40 parallel chat sends → 40×201, 40 stored**; 45 parallel join-link creates → 45×201 (cap 30); 130 parallel searches → 96×200, 0×429; 40 parallel bad invite tokens → 40×404, 0×429 | One script with `Promise.all` sends 40 messages per "minute" — repeated every second it sustains far above 20/min (the check counts only committed rows); a workspace admin mints 45+ invite links an hour | The limits are the spam/cost guard promised in SPEC/`security.md` A06 for chat (per-recipient notification + unread churn), invites and search (billed DB queries). They stop a polite client, not an abusive one. Join tokens are 256-bit so guessing stays infeasible (impact there is low) | For chat/comments: count in the same statement as the insert (e.g. `INSERT … SELECT … WHERE (SELECT count(*) FROM messages WHERE sender_id=$me AND created_at > now()-'1 min') < 20`), or take `pg_advisory_xact_lock(hashtext('chat-send'), me)` before the count; invites: same lock per workspace; soft cache limits: accept (documented) but say so in SPEC | Integration: 40 concurrent sends by one user → at most 20 stored | M |
| API-4 | Medium | A burst of writes on one board answers **500** (`P2028` transaction timeout) instead of queuing or 429 | `src/server/routes/card-detail.ts:209` `atomically` (default `$transaction` maxWait 2 s / timeout 5 s, all writes serialise on `bumpRev` of the board row); same for `POST /lanes/:id/cards` | **Confirmed** locally: 40 parallel `POST /cards/:id/comments` by one user → 3×201, **37×500** (`prisma P2028`); log also shows 15× P2028 on `POST /lanes/N/cards` under another reviewer's burst. **Likely** in production too (writes still serialise on the board row; the local TCP adapter is slower than the platform socket, so the threshold differs — not measured there) | A team bulk-pasting cards, an import, or a flow firing on many cards at once: some requests fail with "Something went wrong"; the comment rate limit never answers 429 because the request dies first | Lost user writes under normal team bursts on a busy board; 500s instead of a retryable 409/503 | Catch `P2028` (and `P2034`) in `atomically`/`onError` → `503 {error:'busy'}` with `Retry-After: 1`; give `$transaction` an explicit `{maxWait: 5000, timeout: 10000}`; keep the board-row lock as short as possible (do reads before `bumpRev`) | Integration: 20 concurrent comments on one card → every response is 201 or 429/503, never 500 | M |
| API-5 | Low | `PUT /boards/:id/star` (double-click) answers 500 (`P2002`) | `src/server/routes/boards.ts:923` (`upsert` with `update: {}` races) | **Confirmed**: the fuzzer sent ~10 concurrent `PUT /site-api/boards/30/star` (route takes no body) → 9 of 65 answered 500, log `prisma P2002` (9×); the "malformed JSON" label for this route in the table below is these concurrent probes | Star a board twice quickly → one request 500, UI shows an error toast | Cosmetic error, 5xx noise | `createMany({data:[…], skipDuplicates: true})` or raw `INSERT … ON CONFLICT DO NOTHING` | Integration: 5 concurrent PUT star → all 200, one row | S |
| API-6 | Low | Some routes "repair" a non-object body into defaults and act on it (security.md A05 "Reject, don't repair") | `src/server/routes/board-members.ts:95` (`linkBody`: `objectOf(value)?.role ?? 'member'`), `boards.ts:337` (`moveBody`), plus routes with `objectOf(value) ?? {}` | **Confirmed** by the side-effect fingerprint (`out/side-effects.json`): body `[]`, `"s"`, `123`, `null`, a form or text body → `POST /boards/:id/invite-link` 201 (rotates the board's invite link) and `POST /lanes/:id/move` 200 (moves the lane to the start, activity row written) | A buggy client or proxy that sends the wrong body silently rotates the board invite link (old link stops working) or reorders lanes | Low: needs an authorised caller; unexpected destructive defaults | Require a JSON object (`if (!objectOf(value)) return invalid(…)`) in these validators; give `move` an explicit `afterId` (null allowed) | Integration: `POST /boards/:id/invite-link` with body `[]` → 422 and the link unchanged | S |
| API-7 | Low | Comments (and other creates without a client key) are duplicated on retry/double submit | `src/server/routes/card-detail.ts:441` (`commentBody` has no client id); also board, lane, card, checklist creates | **Confirmed**: two concurrent identical `POST /cards/:id/comments` → 2×201, 2 rows (`limits.json` `commentDoublePost`). Chat is correct: same `clientId` sequential → 201 then 200 same id; 8 parallel → 1×201 + 7×200, 1 row | A lost response on a mobile network + the user pressing Send again → the comment appears twice for everyone (and notifies twice) | Duplicate content and notifications; AGENTS.md "guard anything a person may repeat with a unique key" | Add an optional `clientId` to comments (unique `(card_id, client_id)`) like chat; replay returns the first row | Integration: same `clientId` twice → one row, same id | M |
| API-8 | Low | Workspace invite/link cap allows 31, not 30, per hour | `src/server/routes/members.ts:260` (`> CREATE_PER_HOUR` after counting existing rows) | **Confirmed**: 33 sequential `POST /workspaces/:id/invites` → 31×201, then 429 (`limits.json` `invitesCreate`) | — | Off-by-one against the documented limit | `>=` | Unit on `createdRecently` | S |
| API-9 | Low | Cross-site and preview refusals are not in the API's error format | Astro `security.checkOrigin` (runs before Hono) | **Confirmed** (`out/cors.json`): `POST /site-api/checkout` form from `Origin: https://evil.example` → `403 text/plain "Cross-site POST form submissions are forbidden"`; a JSON PATCH with a foreign Origin → Hono `403 {"error":"cross_site"}` | Clients and monitoring that parse `{error, message}` get a non-JSON body for one class of 403 | Cosmetic / consistency | Leave (secure), or document it; the portal already treats any 403 as forbidden | — | S |

Count: 9 findings (0 Critical, 0 High, 4 Medium, 5 Low).

## 2. Checked and OK

- Unauthenticated: every non-public route answered 401 (GET) or 403 `csrf_failed`/`cross_site` (writes); public routes (`/health`, `/site`, `/billing/public-plans`, `/public/boards/:token`, `/auth/csrf`, `/checkout/gateways`) answer without a session as intended.
- Other tenant (B with A's ids) on every parameterised route: 404 (or 403) everywhere, except `GET/POST /boards/:id/access-request`, which by design answers `none`/`pending` (202) for any id, the same for real and non-existent boards (no oracle; request rate 10/h/user). Full matrix is the security reviewer's.
- Bad path ids (`abc`, `-1`, `1.5`, `99999999999999999999`, `%00`) → 404 on every Lanefold id route (`idOf` holds); only `/memberships/%00/cancel` (string id) 500s (in API-2).
- Bad query values (`limit`, `before`, `since`, `cursor`, `q`, `ids` = `-1`, `abc`, 2^66, 10k chars): no 5xx; `limit=100000` never returned more than the route's page (largest list seen ≤ 100 items); no response above 200 KB (largest < 100 KB).
- Body over 64 KB → 413 `too_large` everywhere, with and without Content-Length (chunked); `/checkout` caps at 8 KB (413 at 20 KB).
- Wrong Content-Type (form, text/plain, none) → 422 (validator sees `{}`), no side effect (fingerprint unchanged) except API-6.
- Extra fields (`id`, `workspaceId`, `userId`, `ownerId`, `createdBy`, `role:'owner'`, `plan`, `isAdmin`, `__proto__`/`constructor`) are ignored or rejected; no mass assignment observed (fingerprints show only the intended columns changing).
- Wrong types (number for string, `2**53`, `"12"` for numbers, arrays, objects, null) → 422 with `fields`, never 5xx (outside API-1/2).
- 1000-element arrays (`cardIds`, `ids`, `options`, `lanes`, `texts`) → 422 `out_of_range`.
- Error format: every Lanefold 4xx is `{error, message}`; 422s carry `fields` + `fieldCodes`, except a few whole-body 422s without a field (`GET /checkout/gateways`, managed admin `PATCH /admin/users/:id`), which is fine.
- No leaked secrets: no `password_hash`, token hashes, TOTP or refresh fields in any response; no other person's e-mail address in any response to a non-admin (the only addresses seen were the placeholder `name@example.com` in auth error text, and users' own).
- CORS: no `Access-Control-Allow-Origin` for a foreign Origin on preflight, GET or write (the `localhost:4398` ACAO seen on same-origin requests is Vite's dev server, not the Worker; no CORS code in `src/`); `Sec-Fetch-Site: cross-site` and `Origin: null` writes → 403; a foreign Origin with a valid CSRF token → 403 `cross_site`.
- `/checkout` mounted before `csrf`: foreign-origin form post → 403; same-origin JSON without token → 403 `csrf_failed`; malformed JSON → 400 `invalid_input`.
- Cookie flags: `site_csrf` SameSite=Lax (locally no `__Host-`/Secure because http; production uses `__Host-`).
- Rate limits that hold sequentially: chat 20/min (429 + `Retry-After: 30`), comments 20/min, search 90/min, invites/links 30/h (31, API-8), join-token misses 10/10 min, public share ops 10/h (25 parallel → 10 succeeded, 15×429), lane copy 30/h (40 parallel → 30/10), public-board token guesses (20 misses then 429 per IP), login (5 wrong passwords → 429 per IP), workspaces 10 owned (15 parallel → exactly 10: the `FOR UPDATE` lock holds), Free-plan board cap 10 (30 parallel → exactly 10).
- Idempotency: chat `clientId` (sequential and 8-way parallel → 1 row, replay 200 with same id, edited body ignored); Trello import `start` re-sent → same board (200); same chunk re-sent → 200, no duplicate cards (2 cards); 5 parallel copies of a new chunk → all 409 (lock busy, nothing written — client must retry); bulk archive twice → second 404 `not_found` (no double effect).
- Removed Inbox routes (`/workspaces/:id/inbox`, `/inbox/cards/:id/triage`) → 404 JSON.
- Unknown routes → 404 `{error:'not_found'}`.

## 3. Not checked

- **Checkout idempotency (`Idempotency-Key`, plan checkout key per workspace/hour)**: both `POST /checkout` and `POST /workspaces/:id/billing/checkout` answer 500 locally because there is no Site Key (the platform call throws before a typed result). Needs a Preview/editor session with the payments sandbox; the code derives a server-side key (`billing.ts:212`), so a double click should get the same checkout — not proved.
- **Board create 20/h**: the Free plan's 10-board cap (409 `board_limit_reached`) triggers first; proving the 20/h needs a Pro/Team workspace or `FREE_FOR_ALL` mode (a global setting I did not flip on the shared attack DB).
- **Invite e-mail send idempotency/limits (10/h per inviter, 30/h per workspace)**: `POST /workspaces/:id/invites/:inviteId/email` answered 404 in my run (no `RESEND_API_KEY` locally, mail not configured); needs mail configured with a sink.
- **Search parallel 5xx** (`P2037` too many connections) and the P2028 thresholds are partly a local artefact (Prisma `adapter-pg` with one TCP connection per request vs the platform's DB socket in production); production behaviour under the same burst was not measured.
- **Access token expiry**: the harness refreshes every 4 min; the first full run's destructive phase ran on expired tokens and was re-run (`results-destructive.jsonl`). `POST /auth/logout-all` probes after the first valid call ran signed out (expected).
- **Managed-core admin routes** were fuzzed as a site admin on a throwaway user only; owner (`/auth/owner`) cannot be reproduced locally (ticket refused, ~3 s per call due to the platform call timing out).
- Response-time profiling under load (perf reviewer) and the full IDOR matrix (security reviewer).

## 4. System map covered

All 251 routes in `docs/audit/evidence/api/route-extract.json` were fuzzed (per-endpoint result table below; "5xx found" names the probe class; the notes column gives the status distribution and the other-tenant result).

| endpoint | fuzzed (requests) | 5xx found | notes |
| --- | --- | --- | --- |
| `GET /account/delete-preflight` (server/routes/account-preflight.ts:32) | 28 | none | 200×27 401×1 |
| `GET /billing/public-plans` (server/routes/billing.ts:146) | 28 | none | 200×28 |
| `GET /workspaces/:id/billing` (server/routes/billing.ts:153) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /workspaces/:id/billing/checkout` (server/routes/billing.ts:177) | 32 | malformed JSON, no Site Key (local) | other-tenant: 404; 403×1 404×6 413×2 422×18 500×5 |
| `GET /billing/mine` (server/routes/billing.ts:243) | 28 | none | 200×27 401×1 |
| `GET /billing/settings` (server/routes/billing.ts:268) | 28 | none | 401×1 403×27 |
| `PUT /billing/settings` (server/routes/billing.ts:274) | 4 | none | 403×1 413×2 422×1 |
| `GET /billing/plans` (server/routes/billing.ts:297) | 28 | none | 401×1 403×27 |
| `PATCH /billing/plans/:plan` (server/routes/billing.ts:303) | 10 | none | other-tenant: 422; 403×1 413×2 422×7 |
| `GET /billing/workspaces` (server/routes/billing.ts:326) | 29 | none | 200×27 401×1 403×1 |
| `GET /boards/:id/access-request` (server/routes/board-access-requests.ts:64) | 34 | none | other-tenant: 200; 200×33 401×1 |
| `POST /boards/:id/access-request` (server/routes/board-access-requests.ts:78) | 65 | none | other-tenant: 202; 200×56 202×6 403×1 413×2 |
| `GET /boards/:id/access-requests` (server/routes/board-access-requests.ts:121) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /access-requests/:id/approve` (server/routes/board-access-requests.ts:145) | 32 | malformed JSON | other-tenant: 404; 403×1 404×17 413×2 422×10 500×2 |
| `POST /access-requests/:id/decline` (server/routes/board-access-requests.ts:201) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `POST /boards/:id/background/upload` (server/routes/board-background.ts:45) | 50 | malformed JSON | other-tenant: 404; 201×8 403×1 404×6 413×2 422×31 500×2 |
| `POST /boards/:id/background/:uploadId/complete` (server/routes/board-background.ts:72) | 70 | none | other-tenant: 404; 403×1 404×67 413×2 |
| `GET /boards/:id/background` (server/routes/board-background.ts:127) | 34 | none | other-tenant: 404; 401×1 404×33 |
| `GET /workspaces/:id/boards/archived` (server/routes/board-extras.ts:61) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /boards/:id/archived-cards` (server/routes/board-extras.ts:108) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /boards/:id/archived-lanes` (server/routes/board-extras.ts:134) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /lanes/:id/restore` (server/routes/board-extras.ts:163) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `POST /boards/:id/duplicate` (server/routes/board-extras.ts:204) | 65 | malformed JSON | other-tenant: 404; 201×8 403×1 404×6 409×40 413×2 422×6 500×2 |
| `GET /boards/:id/members` (server/routes/board-members.ts:160) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /boards/:id/members/candidates` (server/routes/board-members.ts:227) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PUT /boards/:id/members/:userId` (server/routes/board-members.ts:246) | 37 | malformed JSON | other-tenant: 404; 200×2 403×1 404×11 413×2 422×19 500×2 |
| `POST /boards/:id/join` (server/routes/board-members.ts:368) | 65 | none | other-tenant: 404; 200×56 403×1 404×6 413×2 |
| `PATCH /boards/:id/sharing` (server/routes/board-members.ts:403) | 28 | malformed JSON | other-tenant: 404; 200×3 403×1 404×6 413×2 422×14 500×2 |
| `GET /boards/:id/invites` (server/routes/board-members.ts:419) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/invites` (server/routes/board-members.ts:442) | 43 | malformed JSON | other-tenant: 404; 201×4 403×1 404×6 413×2 422×28 500×2 |
| `GET /boards/:id/invite-link` (server/routes/board-members.ts:580) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/invite-link` (server/routes/board-members.ts:591) | 50 | malformed JSON | other-tenant: 404; 201×18 403×2 404×12 413×4 422×10 500×4 |
| `GET /guest-boards` (server/routes/board-members.ts:628) | 28 | none | 200×27 401×1 |
| `GET /boards/:id/people` (server/routes/board-people.ts:29) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /boards/:id/share` (server/routes/board-share.ts:52) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/share` (server/routes/board-share.ts:66) | 65 | none | other-tenant: 404; 200×9 403×1 404×6 413×2 429×47 |
| `GET /boards/:id/stale-days` (server/routes/board-stale.ts:33) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PUT /boards/:id/stale-days` (server/routes/board-stale.ts:46) | 28 | malformed JSON | other-tenant: 404; 200×4 403×1 404×6 413×2 422×13 500×2 |
| `GET /boards/:id/workload` (server/routes/board-workload.ts:73) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /workspaces` (server/routes/boards.ts:650) | 28 | none | 200×27 401×1 |
| `POST /workspaces` (server/routes/boards.ts:661) | 26 | malformed JSON, NUL byte | 201×6 403×1 413×2 422×14 500×3 |
| `GET /workspaces/:id/boards` (server/routes/boards.ts:682) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /workspaces/:id/boards` (server/routes/boards.ts:713) | 41 | malformed JSON | other-tenant: 404; 403×1 404×6 409×9 413×2 422×21 500×2 |
| `GET /boards/:id` (server/routes/boards.ts:770) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PATCH /boards/:id` (server/routes/boards.ts:874) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `PUT /boards/:id/star` (server/routes/boards.ts:919) | 65 | malformed JSON, concurrent upsert (P2002) | other-tenant: 404; 200×47 403×1 404×6 413×2 500×9 |
| `GET /boards/:id/rev` (server/routes/boards.ts:941) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /boards/:id/changes` (server/routes/boards.ts:951) | 34 | none | other-tenant: 404; 401×1 404×6 422×27 |
| `POST /boards/:id/lanes` (server/routes/boards.ts:1008) | 32 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×14 500×3 |
| `PATCH /lanes/:id` (server/routes/boards.ts:1041) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `POST /lanes/:id/move` (server/routes/boards.ts:1063) | 46 | malformed JSON | other-tenant: 404; 200×19 403×2 404×12 409×1 413×4 422×4 500×4 |
| `GET /lanes/:id/cards` (server/routes/boards.ts:1108) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /lanes/:id/cards` (server/routes/boards.ts:1133) | 32 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×14 500×3 |
| `PATCH /cards/:id` (server/routes/boards.ts:1189) | 50 | malformed JSON | other-tenant: 404; 200×3 403×2 404×12 413×4 422×25 500×4 |
| `POST /cards/:id/move` (server/routes/boards.ts:1233) | 35 | malformed JSON | other-tenant: 404; 200×5 403×1 404×7 409×1 413×2 422×17 500×2 |
| `POST /cards/:id/restore` (server/routes/boards.ts:1337) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `GET /boards/:id/labels` (server/routes/card-bulk.ts:229) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /cards/:id/detail` (server/routes/card-detail.ts:617) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PATCH /cards/:id/details` (server/routes/card-detail.ts:699) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `PUT /cards/:id/watch` (server/routes/card-detail.ts:771) | 65 | none | other-tenant: 404; 200×56 403×1 404×6 413×2 |
| `GET /cards/:id/activity` (server/routes/card-detail.ts:785) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /cards/:id/people` (server/routes/card-detail.ts:805) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/labels` (server/routes/card-detail.ts:827) | 43 | malformed JSON, NUL byte | other-tenant: 404; 201×8 403×1 404×6 413×2 422×23 500×3 |
| `PATCH /labels/:id` (server/routes/card-detail.ts:849) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×7 403×1 404×6 413×2 422×13 500×3 |
| `PUT /cards/:id/labels/:labelId` (server/routes/card-detail.ts:852) | 70 | none | other-tenant: 404; 200×56 403×1 404×11 413×2 |
| `PUT /cards/:id/members/:userId` (server/routes/card-detail.ts:856) | 70 | none | other-tenant: 404; 200×56 403×1 404×11 413×2 |
| `POST /cards/:id/checklists` (server/routes/card-detail.ts:860) | 32 | malformed JSON, NUL byte, lone surrogate | other-tenant: 404; 201×5 403×1 404×6 413×2 422×14 500×4 |
| `PATCH /checklists/:id` (server/routes/card-detail.ts:878) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `POST /checklists/:id/items` (server/routes/card-detail.ts:917) | 32 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×14 500×3 |
| `PATCH /checklist-items/:id` (server/routes/card-detail.ts:970) | 28 | malformed JSON | other-tenant: 404; 200×3 403×1 404×6 413×2 422×14 500×2 |
| `GET /cards/:id/comments` (server/routes/card-detail.ts:1069) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /cards/:id/comments` (server/routes/card-detail.ts:1089) | 32 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×14 500×3 |
| `PATCH /comments/:id` (server/routes/card-detail.ts:1138) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `PUT /comments/:id/reactions` (server/routes/card-detail.ts:1190) | 32 | malformed JSON | other-tenant: 404; 200×3 403×1 404×6 413×2 422×18 500×2 |
| `POST /cards/:id/attachments/link` (server/routes/card-detail.ts:1220) | 32 | malformed JSON | other-tenant: 404; 201×3 403×1 404×6 413×2 422×18 500×2 |
| `POST /cards/:id/attachments/upload` (server/routes/card-detail.ts:1241) | 50 | malformed JSON | other-tenant: 404; 201×4 403×1 404×6 413×2 422×31 429×4 500×2 |
| `POST /attachments/:id/complete` (server/routes/card-detail.ts:1281) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `GET /attachments/:id/view` (server/routes/card-detail.ts:1329) | 34 | none | other-tenant: 404; 401×1 404×33 |
| `PATCH /attachments/:id` (server/routes/card-detail.ts:1345) | 32 | malformed JSON | other-tenant: 404; 200×7 403×1 404×6 413×2 422×14 500×2 |
| `PUT /cards/:id/cover` (server/routes/card-detail.ts:1396) | 28 | malformed JSON | other-tenant: 404; 200×1 403×1 404×6 413×2 422×16 500×2 |
| `GET /boards/:id/field-values` (server/routes/card-fields.ts:134) | 34 | none | other-tenant: 404; 200×23 401×1 404×6 422×4 |
| `POST /boards/:id/fields` (server/routes/card-fields.ts:191) | 43 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×25 500×3 |
| `PUT /boards/:id/fields/order` (server/routes/card-fields.ts:219) | 30 | malformed JSON | other-tenant: 404; 403×1 404×6 409×3 413×2 422×16 500×2 |
| `PATCH /fields/:id` (server/routes/card-fields.ts:240) | 32 | malformed JSON, NUL byte, lone surrogate | other-tenant: 404; 200×5 403×1 404×6 413×2 422×14 500×4 |
| `POST /fields/:id/options` (server/routes/card-fields.ts:268) | 43 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×25 500×3 |
| `PATCH /field-options/:id` (server/routes/card-fields.ts:287) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `POST /cards/:id/copy` (server/routes/card-fields.ts:291) | 65 | none | other-tenant: 404; 201×56 403×1 404×6 413×2 |
| `PUT /cards/:id/fields/:fieldId` (server/routes/card-fields.ts:343) | 37 | malformed JSON, NUL byte | other-tenant: 404; 200×7 403×1 404×11 413×2 422×13 500×3 |
| `POST /cards/:id/copy-to-board` (server/routes/card-move-board.ts:209) | 35 | malformed JSON | other-tenant: 404; 403×1 404×11 413×2 422×19 500×2 |
| `GET /cards/:id/recurrence` (server/routes/card-recurrence.ts:60) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PUT /cards/:id/recurrence` (server/routes/card-recurrence.ts:68) | 57 | malformed JSON | other-tenant: 404; 200×6 403×1 404×6 413×2 422×40 500×2 |
| `GET /workspaces/:id/card-templates` (server/routes/card-templates.ts:135) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /workspaces/:id/card-templates` (server/routes/card-templates.ts:144) | 39 | malformed JSON, NUL byte | other-tenant: 404; 201×7 403×1 404×6 413×2 422×20 500×3 |
| `POST /cards/:id/save-template` (server/routes/card-templates.ts:153) | 32 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×14 500×3 |
| `POST /cards/:id/apply-template` (server/routes/card-templates.ts:200) | 28 | malformed JSON | other-tenant: 422; 200×1 403×1 413×2 422×22 500×2 |
| `GET /conversations/:id` (server/routes/chat-extras.ts:60) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /workspaces/:id/members/search` (server/routes/chat-extras.ts:106) | 34 | none | other-tenant: 404; 200×26 401×1 404×6 422×1 |
| `GET /cards/refs` (server/routes/chat-extras.ts:129) | 28 | none | 422×28 |
| `POST /messages/:id/card` (server/routes/chat-extras.ts:152) | 28 | malformed JSON | other-tenant: 404; 201×3 403×1 404×7 413×2 422×13 500×2 |
| `POST /conversations/:id/attachments` (server/routes/chat-files.ts:71) | 50 | malformed JSON | other-tenant: 404; 403×1 404×6 413×2 422×31 429×8 500×2 |
| `POST /chat/attachments/:id/complete` (server/routes/chat-files.ts:109) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `GET /chat/attachments/:id/view` (server/routes/chat-files.ts:161) | 34 | none | other-tenant: 404; 401×1 404×33 |
| `GET /chat/pulse` (server/routes/chat.ts:822) | 28 | none | 200×27 401×1 |
| `GET /workspaces/:id/conversations` (server/routes/chat.ts:838) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /workspaces/:id/conversations` (server/routes/chat.ts:889) | 43 | malformed JSON | other-tenant: 404; 201×7 403×1 404×6 413×2 422×25 500×2 |
| `GET /boards/:id/conversation` (server/routes/chat.ts:1015) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/conversation` (server/routes/chat.ts:1030) | 65 | none | other-tenant: 404; 200×56 403×1 404×6 413×2 |
| `GET /conversations/:id/messages` (server/routes/chat.ts:1055) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /conversations/:id/messages` (server/routes/chat.ts:1096) | 43 | malformed JSON | other-tenant: 404; 200×6 201×1 403×1 404×6 413×2 422×25 500×2 |
| `POST /conversations/:id/read` (server/routes/chat.ts:1252) | 28 | malformed JSON | other-tenant: 404; 200×4 403×1 404×6 413×2 422×13 500×2 |
| `PUT /conversations/:id/mute` (server/routes/chat.ts:1263) | 65 | none | other-tenant: 404; 200×56 403×1 404×6 413×2 |
| `PUT /conversations/:id/archive` (server/routes/chat.ts:1293) | 65 | none | other-tenant: 404; 200×56 403×1 404×6 413×2 |
| `GET /conversations/:id/members` (server/routes/chat.ts:1329) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /workspaces/:id/chat-people` (server/routes/chat.ts:1350) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PATCH /messages/:id` (server/routes/chat.ts:1366) | 32 | malformed JSON | other-tenant: 404; 403×8 404×6 413×2 422×14 500×2 |
| `PUT /messages/:id/reactions` (server/routes/chat.ts:1486) | 32 | malformed JSON | other-tenant: 404; 403×4 404×6 413×2 422×18 500×2 |
| `PUT /messages/:id/pin` (server/routes/chat.ts:1528) | 65 | none | other-tenant: 404; 403×57 404×6 413×2 |
| `POST /checkout` (server/routes/checkout.ts:151) | 26 | no Site Key (local) | 400×5 403×1 413×3 422×10 500×7 |
| `GET /checkout/gateways` (server/routes/checkout.ts:229) | 28 | none | 422×28 |
| `GET /checkout/:id` (server/routes/checkout.ts:238) | 33 | none | 404×33 |
| `GET /memberships` (server/routes/checkout.ts:331) | 28 | none | 200×27 401×1 |
| `POST /memberships/:id/cancel` (server/routes/checkout.ts:351) | 65 | NUL in path id, malformed JSON | other-tenant: 404; 403×1 404×59 413×2 500×3 |
| `GET /boards/:id/flows` (server/routes/flows.ts:165) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/flows` (server/routes/flows.ts:184) | 48 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×30 500×3 |
| `PATCH /flows/:id` (server/routes/flows.ts:211) | 28 | malformed JSON | other-tenant: 404; 200×3 403×1 404×6 413×2 422×14 500×2 |
| `POST /workspaces/:id/import/trello/dry-run` (server/routes/import-export.ts:528) | 63 | malformed JSON | other-tenant: 404; 200×9 403×1 404×6 413×2 422×43 500×2 |
| `POST /workspaces/:id/import/trello/start` (server/routes/import-export.ts:556) | 68 | malformed JSON | other-tenant: 404; 403×1 404×6 409×10 413×2 422×47 500×2 |
| `POST /boards/:id/import/trello/cards` (server/routes/import-export.ts:630) | 41 | malformed JSON | other-tenant: 422; 403×1 413×2 422×36 500×2 |
| `GET /boards/:id/export.json` (server/routes/import-export.ts:778) | 34 | none | other-tenant: 404; 200×20 401×1 404×6 429×7 |
| `GET /boards/:id/export.csv` (server/routes/import-export.ts:779) | 34 | none | other-tenant: 404; 401×1 404×6 429×27 |
| `POST /lanes/:id/copy` (server/routes/lane-actions.ts:98) | 32 | malformed JSON, lone surrogate, NUL byte | other-tenant: 404; 201×5 403×1 404×6 413×2 422×14 500×4 |
| `POST /lanes/:id/sort` (server/routes/lane-actions.ts:272) | 32 | malformed JSON | other-tenant: 404; 200×3 403×1 404×6 413×2 422×18 500×2 |
| `PUT /lanes/:id/prefs` (server/routes/lane-actions.ts:292) | 65 | malformed JSON | other-tenant: 422; 403×1 413×2 422×60 500×2 |
| `GET /workspaces/:id/members` (server/routes/members.ts:459) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /workspaces/:id/join-links` (server/routes/members.ts:669) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /workspaces/:id/join-links` (server/routes/members.ts:716) | 64 | malformed JSON | other-tenant: 404; 201×23 403×2 404×12 413×4 422×19 500×4 |
| `GET /workspaces/:id/invites` (server/routes/members.ts:803) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /workspaces/:id/invites` (server/routes/members.ts:855) | 65 | malformed JSON | other-tenant: 404; 201×8 403×1 404×6 413×2 422×1 429×45 500×2 |
| `POST /workspaces/:id/invites/:inviteId/email` (server/routes/members.ts:992) | 37 | malformed JSON | other-tenant: 404; 403×1 404×11 413×2 422×21 500×2 |
| `POST /invites/accept` (server/routes/members.ts:1123) | 26 | malformed JSON | 200×3 403×1 413×2 422×18 500×2 |
| `GET /morning-digest` (server/routes/morning-digest.ts:37) | 28 | none | 200×27 401×1 |
| `PATCH /morning-digest` (server/routes/morning-digest.ts:41) | 33 | malformed JSON | 200×6 403×1 413×2 422×22 500×2 |
| `GET /notification-email` (server/routes/notification-email.ts:33) | 28 | none | 200×27 401×1 |
| `PATCH /notification-email` (server/routes/notification-email.ts:37) | 22 | malformed JSON | 403×1 413×2 422×17 500×2 |
| `GET /notifications` (server/routes/notifications.ts:123) | 28 | none | 200×23 401×1 422×4 |
| `GET /notifications/unread-count` (server/routes/notifications.ts:205) | 28 | none | 200×27 401×1 |
| `POST /notifications/seen` (server/routes/notifications.ts:237) | 59 | none | 200×56 403×1 413×2 |
| `POST /notifications/read-all` (server/routes/notifications.ts:252) | 59 | malformed JSON | 200×54 403×1 413×2 500×2 |
| `POST /notifications/:id/read` (server/routes/notifications.ts:273) | 65 | none | other-tenant: 404; 200×56 403×1 404×6 413×2 |
| `GET /public/boards/:token` (server/routes/public-board.ts:116) | 33 | none | 404×33 |
| `GET /boards/:id/saved-filters` (server/routes/saved-filters.ts:238) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/saved-filters` (server/routes/saved-filters.ts:255) | 39 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×21 500×3 |
| `PATCH /saved-filters/:id` (server/routes/saved-filters.ts:286) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `GET /workspaces/:id/search` (server/routes/search.ts:111) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /my-day` (server/routes/search.ts:218) | 28 | none | 200×27 401×1 |
| `GET /site` (server/routes/site.ts:11) | 28 | none | 200×28 |
| `GET /user-search` (server/routes/user-search.ts:49) | 28 | none | 401×1 403×27 |
| `GET /workspaces/:id/audit` (server/routes/workspace-audit.ts:51) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PATCH /workspaces/:id` (server/routes/workspace-settings.ts:98) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `GET /workspaces/archived` (server/routes/workspace-settings.ts:128) | 28 | none | 200×27 401×1 |
| `GET /preferences` (server/routes/workspace-settings.ts:169) | 28 | none | 200×27 401×1 |
| `PATCH /preferences` (server/routes/workspace-settings.ts:174) | 26 | malformed JSON | 200×3 403×1 413×2 422×18 500×2 |
| `GET /admin/users` (platform/auth/admin.ts:190) | 29 | none | 200×27 401×1 403×1 |
| `GET /admin/users/:id` (platform/auth/admin.ts:229) | 34 | none | 200×27 401×1 403×1 404×5 |
| `GET /admin/roles` (platform/auth/admin.ts:397) | 29 | none | 200×27 401×1 403×1 |
| `GET /admin/permissions` (platform/auth/admin.ts:415) | 29 | none | 200×27 401×1 403×1 |
| `POST /admin/roles` (platform/auth/admin.ts:425) | 47 | malformed JSON | 403×16 413×2 422×27 500×2 |
| `PATCH /admin/roles/:slug` (platform/auth/admin.ts:460) | 32 | malformed JSON | 403×22 413×2 422×6 500×2 |
| `GET /admin/audit` (platform/auth/admin.ts:534) | 29 | none | 200×27 401×1 403×1 |
| `POST /auth/code` (platform/auth/code-routes.ts:84) | 26 | malformed JSON | 200×3 403×1 413×2 422×18 500×2 |
| `POST /auth/code/verify` (platform/auth/code-routes.ts:116) | 37 | malformed JSON | 401×2 403×1 413×2 422×29 429×1 500×2 |
| `GET /auth/owner` (platform/auth/owner.ts:156) | 28 | none | 303×28 |
| `POST /auth/owner` (platform/auth/owner.ts:163) | 26 | none | 401×23 403×1 413×2 |
| `GET /auth/csrf` (platform/auth/routes.ts:133) | 28 | none | 200×28 |
| `GET /auth/demo-login` (platform/auth/routes.ts:141) | 28 | none | 404×28 |
| `POST /auth/verify-email` (platform/auth/routes.ts:148) | 26 | malformed JSON | 400×21 403×1 413×2 500×2 |
| `POST /auth/resend-verification` (platform/auth/routes.ts:196) | 26 | malformed JSON | 202×3 403×1 413×2 422×18 500×2 |
| `POST /auth/login` (platform/auth/routes.ts:225) | 37 | malformed JSON | 401×8 403×1 413×2 422×24 500×2 |
| `GET /auth/me` (platform/auth/routes.ts:382) | 28 | none | 200×27 401×1 |
| `PATCH /auth/me` (platform/auth/routes.ts:387) | 26 | malformed JSON, NUL byte | 200×6 403×1 413×2 422×14 500×3 |
| `POST /auth/forgot-password` (platform/auth/routes.ts:408) | 26 | malformed JSON | 202×3 403×1 413×2 422×18 500×2 |
| `POST /auth/reset-password` (platform/auth/routes.ts:441) | 37 | malformed JSON | 400×32 403×1 413×2 500×2 |
| `POST /auth/change-password` (platform/auth/routes.ts:485) | 37 | malformed JSON | 403×1 413×2 422×29 429×3 500×2 |
| `POST /auth/login/two-factor` (platform/auth/security-routes.ts:144) | 37 | malformed JSON | 401×19 403×1 413×2 422×13 500×2 |
| `GET /auth/two-factor` (platform/auth/security-routes.ts:214) | 28 | none | 200×27 401×1 |
| `POST /auth/two-factor/setup` (platform/auth/security-routes.ts:228) | 26 | malformed JSON | 403×1 413×2 429×21 500×2 |
| `POST /auth/two-factor/enable` (platform/auth/security-routes.ts:248) | 26 | malformed JSON | 403×1 409×3 413×2 422×18 500×2 |
| `POST /auth/two-factor/disable` (platform/auth/security-routes.ts:282) | 26 | malformed JSON | 403×1 413×2 429×21 500×2 |
| `POST /auth/two-factor/recovery-codes` (platform/auth/security-routes.ts:299) | 26 | malformed JSON | 403×1 413×2 429×21 500×2 |
| `POST /auth/email` (platform/auth/security-routes.ts:313) | 37 | malformed JSON | 403×1 413×2 422×18 429×14 500×2 |
| `POST /auth/email/confirm` (platform/auth/security-routes.ts:375) | 26 | malformed JSON | 400×21 403×1 413×2 500×2 |
| `POST /auth/email/cancel` (platform/auth/security-routes.ts:408) | 26 | malformed JSON | 400×21 403×1 413×2 500×2 |
| `GET /auth/sessions` (platform/auth/security-routes.ts:436) | 28 | none | 200×27 401×1 |
| `POST /auth/delete-account` (platform/auth/security-routes.ts:476) | 37 | malformed JSON | 403×1 413×2 422×23 429×9 500×2 |
| `POST /auth/register` (platform/auth/sign-up.ts:166) | 48 | malformed JSON | 202×7 403×1 413×2 422×36 500×2 |
| `POST /auth/register/verify` (platform/auth/sign-up.ts:214) | 37 | malformed JSON | 401×2 403×1 413×2 422×29 429×1 500×2 |
| `GET /health` (server/app.ts:84) | 28 | none | 200×28 |
| `GET /me` (server/app.ts:95) | 28 | none | 200×28 |
| `GET /workspaces/:id/inbox` (removed (tests/integration/search.test.ts:110)) | 34 | none | other-tenant: 404; 404×34 |
| `POST /workspaces/:id/inbox/cards` (removed) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `POST /inbox/cards/:id/triage` (removed) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `DELETE /boards/:id/background` (server/routes/board-background.ts:149) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /boards/:id/members/:userId` (server/routes/board-members.ts:319) | 13 | none | other-tenant: 404; 200×1 403×1 404×11 |
| `DELETE /boards/:id/invites/:inviteId` (server/routes/board-members.ts:564) | 13 | none | other-tenant: 404; 403×1 404×12 |
| `DELETE /boards/:id/invite-link` (server/routes/board-members.ts:612) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /boards/:id/share` (server/routes/board-share.ts:115) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /boards/:id/star` (server/routes/boards.ts:932) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `POST /lanes/:id/archive` (server/routes/boards.ts:1093) | 65 | none | other-tenant: 404; 200×10 403×1 404×52 413×2 |
| `POST /cards/:id/archive` (server/routes/boards.ts:1336) | 65 | none | other-tenant: 404; 200×1 403×1 404×61 413×2 |
| `POST /boards/:id/cards/bulk` (server/routes/card-bulk.ts:241) | 48 | malformed JSON | other-tenant: 404; 403×1 404×11 413×2 422×32 500×2 |
| `DELETE /cards/:id/watch` (server/routes/card-detail.ts:778) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /labels/:id` (server/routes/card-detail.ts:850) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /cards/:id/labels/:labelId` (server/routes/card-detail.ts:853) | 13 | none | other-tenant: 404; 403×1 404×12 |
| `DELETE /cards/:id/members/:userId` (server/routes/card-detail.ts:857) | 13 | none | other-tenant: 404; 403×1 404×12 |
| `DELETE /checklists/:id` (server/routes/card-detail.ts:897) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /checklist-items/:id` (server/routes/card-detail.ts:1049) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /comments/:id` (server/routes/card-detail.ts:1171) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /comments/:id/reactions` (server/routes/card-detail.ts:1207) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /attachments/:id` (server/routes/card-detail.ts:1364) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /fields/:id` (server/routes/card-fields.ts:255) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /field-options/:id` (server/routes/card-fields.ts:288) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `POST /cards/:id/move-to-board` (server/routes/card-move-board.ts:104) | 28 | malformed JSON | other-tenant: 422; 403×1 413×2 422×23 500×2 |
| `DELETE /cards/:id/recurrence` (server/routes/card-recurrence.ts:105) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /card-templates/:id` (server/routes/card-templates.ts:250) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /chat/attachments/:id` (server/routes/chat-files.ts:149) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /conversations/:id/mute` (server/routes/chat.ts:1276) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /conversations/:id/archive` (server/routes/chat.ts:1305) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /messages/:id` (server/routes/chat.ts:1434) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /messages/:id/reactions` (server/routes/chat.ts:1514) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /messages/:id/pin` (server/routes/chat.ts:1529) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /flows/:id` (server/routes/flows.ts:252) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `POST /lanes/:id/move-cards` (server/routes/lane-actions.ts:176) | 28 | malformed JSON | other-tenant: 404; 403×1 404×10 413×2 422×13 500×2 |
| `POST /lanes/:id/archive-cards` (server/routes/lane-actions.ts:242) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `PATCH /workspaces/:id/members/:userId` (server/routes/members.ts:530) | 37 | malformed JSON | other-tenant: 404; 200×2 403×1 404×11 413×2 422×19 500×2 |
| `DELETE /workspaces/:id/members/:userId` (server/routes/members.ts:590) | 13 | none | other-tenant: 404; 200×1 403×1 404×11 |
| `POST /workspaces/:id/leave` (server/routes/members.ts:625) | 65 | none | other-tenant: 404; 403×1 404×6 409×56 413×2 |
| `DELETE /workspaces/:id/join-links/:linkId` (server/routes/members.ts:772) | 13 | none | other-tenant: 404; 200×1 403×1 404×11 |
| `DELETE /workspaces/:id/invites/:inviteId` (server/routes/members.ts:960) | 13 | none | other-tenant: 404; 200×1 403×1 404×11 |
| `DELETE /saved-filters/:id` (server/routes/saved-filters.ts:321) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `POST /workspaces/:id/transfer` (server/routes/workspace-settings.ts:106) | 28 | malformed JSON | other-tenant: 404; 403×1 404×10 413×2 422×13 500×2 |
| `POST /workspaces/:id/archive` (server/routes/workspace-settings.ts:138) | 65 | malformed JSON | other-tenant: 422; 403×1 413×2 422×60 500×2 |
| `POST /workspaces/:id/restore` (server/routes/workspace-settings.ts:156) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `PATCH /admin/users/:id` (platform/auth/admin.ts:236) | 32 | malformed JSON | 403×1 413×2 422×27 500×2 |
| `PUT /admin/users/:id/roles` (platform/auth/admin.ts:272) | 30 | malformed JSON | 200×4 403×2 404×5 413×2 422×15 500×2 |
| `POST /admin/users/:id/sessions/revoke` (platform/auth/admin.ts:335) | 65 | none | 200×56 403×2 404×5 413×2 |
| `POST /admin/users/:id/two-factor/disable` (platform/auth/admin.ts:362) | 65 | none | 200×56 403×2 404×5 413×2 |
| `DELETE /admin/roles/:slug` (platform/auth/admin.ts:520) | 8 | none | 403×8 |
| `POST /auth/refresh` (platform/auth/routes.ts:316) | 59 | none | 200×1 403×1 409×55 413×2 |
| `POST /auth/logout` (platform/auth/routes.ts:365) | 59 | none | 200×56 403×1 413×2 |
| `POST /auth/logout-all` (platform/auth/routes.ts:372) | 59 | none | 200×10 401×46 403×1 413×2 |
| `DELETE /auth/sessions/:id` (platform/auth/security-routes.ts:460) | 8 | none | other-tenant: 404; 403×1 404×7 |
