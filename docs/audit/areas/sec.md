# Security review (OWASP Top 10 + ASVS basics): Lanefold @ 5fde51e, audit 2026-12-03

Tested on the ATTACK server (`http://localhost:4398`, DB `audit_attack`) with users `sec-*`, plus in-process tests against the
clean copy (`<scratch>/repo`) for what the audit servers cannot be given (a Resend webhook secret). Evidence and re-runnable
scripts: `docs/audit/evidence/2026-12-03/sec/` (start with its `README.md`; every script takes `S=<scratch>`).

The authorization model held again. The rebuilt matrix sent 1,111 requests to 174 routes across 10 wrong-actor scenarios
(`authz/matrix.mjs` → `out/matrix.jsonl`). Every real breach candidate answered 404 or 403. The rows the harness flags are by
design: personal actions, member rights, the access-request route that stores nothing, and fixture mixing (see §3). The new
surfaces also held against forging: one-click unsubscribe, the Resend webhook, account export, `billing/end-now` and
membership cancel. The one finding above Low is a functional break of the new opt-out: the "Don't email me again" link
in every invite email can never work.

Note: Postgres on the host went down from 12:15 to 12:20 (out of memory), and the machine later rebooted. Every check that
fell in either window was re-run. `out/matrix-2.log` is the S5–S10 re-run.

## 1. Findings

| id | severity | title | location | evidence + label | failure scenario | impact | recommended fix | regression test to add | effort | prior id |
|---|---|---|---|---|---|---|---|---|---|---|
| SEC-1 | High | The "Don't email me again" link in every invite email is always rejected by the unsubscribe page | `src/pages/account/unsubscribe.astro:51` (`token.length > 60`) vs the suppression token format `x<64 hex>.<43>` = 109 chars (`src/server/email-suppression.ts:21-22`, `SUPPRESSION_TOKEN_MAX = 120`); sent by `src/server/jobs/invite-email.ts:175` | **Confirmed** live in headless Chrome: `surfaces/unsubscribe-page.mjs` → `out/unsubscribe-page.txt`. The same real token posted to the API works (`out/unsubscribe.txt`: `suppression real POST` → 200, row stored), so only the page is broken. Tokens were minted with the attack server's own `JWT_SECRET`, exactly as `suppressionToken()` does | 1. An invite is sent to `x@audit.example.com`. Its body carries `/account/unsubscribe/?t=x<hash>.<sig>` (109 chars).<br>2. The recipient opens it. The page's own script strips `t`, sees `length > 60` and shows "This link is not complete. Open it from the email again." It makes no API call (`API calls made: []`) and shows no button.<br>3. A notifications token (46 chars) on the same page works: control row in the same output | A non-user who asks never to be emailed cannot opt out from the link the email offers. Only mail clients that use the RFC 8058 `List-Unsubscribe` one-click header (Gmail, Yahoo, Apple Mail) still work. Re-invites keep arriving, which breaks the PRIV-3 promise ("no invite, notification or digest email to it again") and anti-spam rules for unsolicited mail. Note: the PRIV area lists the page as working; it was likely checked with a 46-char notifications token only | Make the page's limit match the server's: `token.length > 120` (better: share one constant, `Math.max(UNSUBSCRIBE_TOKEN_MAX, SUPPRESSION_TOKEN_MAX)`, from a small module both can import). Keep the server's format check as the real gate | Unit/page test: the page script with a 109-char `x…` token calls `GET /site-api/email/unsubscribe` and enables the button. Plus an e2e test that a real `suppressionLinkFor()` link round-trips through the page to a stored suppression row | S | — (new; regression of the PRIV-3 fix from the first audit) |
| SEC-2 | Low | The Resend webhook reads the whole request body into memory before refusing it as too large | `src/server/routes/resend-webhook.ts:72-76` (`c.req.text()` after a `content-length` check that a chunked body skips). The route is mounted BEFORE the app's 64 KiB `bodyLimit` (`src/server/app.ts:171` vs `:182`) | **Confirmed** in-process: `surfaces/resend-webhook.sec.test.ts`, the "lying (absent) content-length" test. A 5 MiB streamed body with no `Content-Length` is fully buffered, then answered 413. Live check not possible: the audit servers must not get `RESEND_WEBHOOK_SECRET`, and without it the route answers 404 before reading | Once the owner sets `RESEND_WEBHOOK_SECRET`, anyone can POST a chunked body of tens of MB (up to Cloudflare's request-body cap) to `/site-api/email/resend-webhook`. The Worker buffers it as a string before the signature is checked | Memory pressure on an isolate with a 128 MB limit. A few parallel requests can push it out of memory and fail other visitors' in-flight requests on that isolate. Unauthenticated, but needs the secret set and gives no data | Put `bodyLimit({maxSize: MAX_BODY})` on this route (it streams and stops at the cap), or read `c.req.raw.body` with a running byte count and abort past 64 KiB. Do this before verifying the signature | Route test: a streamed 1 MiB body with no `Content-Length` → 413, and the reader is cancelled after at most about 64 KiB, measured with a counting stream | S | — |
| SEC-3 | Low | The account export's "once an hour" limit is a read-then-write check, so a parallel burst runs many full exports | `src/server/routes/account-export.ts:36-44` (find the audit row) then `:134` (write it after the 14 reads) | **Confirmed** live: `surfaces/account-export.mjs` → `out/account-export.txt`. Eight parallel `GET /site-api/account/export` → `[200 ×8]`, 8 audit rows. A ninth one afterwards → 429 | A signed-in user (any account; sign-up is free) fires N parallel exports once an hour. Each runs 14 bounded reads of up to 2,001 rows and serialises them | Billed DB queries and Worker CPU, ×N per account per hour, instead of the one per hour the code promises. No data exposure: the export holds own rows only (see §3) | Take the slot atomically before the reads. For example, `dbLimited(db, me, 'account-export', 1, 3600)` from `src/server/soft-limit.ts` (already used by search for exactly this reason). Or `INSERT … ON CONFLICT DO NOTHING` on a per-user hourly key | Integration: 5 parallel exports by one user → exactly one 200 and four 429 | S | — |
| SEC-4 | Low | The vulnerable `ws` (GHSA-37g9-w4hg-h9qr, 5 high in `npm audit`) is in dev tooling only, not in the deployed Worker | `package-lock.json`: `ws@8.21/8.22` under `@astrojs/cloudflare` → `@cloudflare/vite-plugin`/`miniflare`, and `@prisma/ppg` | **Confirmed** by build inspection. A private build (`<scratch>/repo-sec`, since deleted) shows the Worker's `createWebSocket` (ppg, in `dist/server/chunks/auth_*.mjs`) uses the global `WebSocket` first. Its fallback `import("ws")` was bundled as `ws/browser` (a stub that throws), and no `ws` implementation code (`PerMessageDeflate`, `kWebSocket`) is in `dist/server`. The DB socket only ever connects to the platform's proxy | Exploitable only against a running `astro dev` / miniflare (a developer's machine or the editor Preview), by a peer that floods pings | Memory exhaustion of a dev server. No production exposure | Take template 0.10.33 (the required upgrade that bumps it) or add an npm `overrides` for `ws` to the patched release; re-run `npm audit` | `npm audit --omit=dev` (and the full audit in CI) has no high findings | S | — |

**Count:** 4 findings: 0 Critical, 1 High, 0 Medium, 3 Low.

## 2. Prior findings re-checked

- SEC-1 (access requests from any account into any tenant) → **held** (live). `authz/access-requests-outsider.mjs` → `out/access-requests-outsider.txt`: `sec-2b` (no workspace, no seat), renamed to a phishing string, POSTs boards 1–4 and 999999. Each answers 202 `pending`, and 0 `board_access_requests` rows and 0 notifications are stored. A former member (`ex`) is still stored, by design (`workspace_removals`). The eligibility SQL also refuses used or expired invite tokens.
- SEC-2 (attacker-written names in invite and access email subjects) → **held** (in-process). `inject/07-mail-templates.test.ts` passes: the subject is fixed ("You're invited to a workspace on Lanefold"), the raw `evil.example` domain is not in the body, HTML and CRLF payloads are escaped in en/ar/fa, and `sendMail` refuses CRLF subjects and multiple recipients.
- SEC-3 (upload size/type never checked at completion) → **held by code trace; not re-checkable live.** `storedDiffers()` (`src/server/validation.ts:82`) is called on all three completion paths (`card-detail.ts:1372`, `chat-files.ts:125`, `board-background.ts:101`). The local dev-files stand-in refuses a size-lying PUT itself (400, `out/inject-06-upload-abuse.txt`), so the 409 path cannot be reached locally. Remaining gap: a storage answer that omits `size` counts as "no mismatch". Production storage behaviour needs a Site Key.

## 3. Checked and OK

**Authorization matrix** (`authz/world.mjs`, `world2.mjs`, `matrix.mjs` → `out/matrix.jsonl`; 1,111 requests, 174 routes).
- S1 outsider, S2 workspace-B owner, S3 removed ex-member against every workspace-A object: 172/174 answered 404. The other 2 are access-request GET/POST: 202, nothing stored.
- S4 member against a private board with no seat: 117/119 answered 404 (access-request 2 by design).
- S5 board guest against another board and the workspace routes: 172/174 answered 404.
- S7 a DM between two others and S8 a group chat the actor is not in: 20/20 + 20/20 answered 404 (messages, threads, reactions, pins, read, mute, archive, members, attachments, message→card).
- S6 another member's Inbox: 108 answered 404. The 6 200s and 4 403s used public-board ids the member may edit (fixture mixing, the same as the first audit).
- S9 viewer: content writes answered 403. Fresh-id re-tests in `out/authz-crosslink.txt` also gave 403. The 200s are personal actions: star, watch, lane prefs, private saved filter, board-chat open, viewer self-join, leave.
- S10 member: admin routes answered 403. The 200/201s are member rights: create board, template or channel, import, read billing, leave.
- New routes: `POST /workspaces/:id/billing/end-now` → 404 for outsiders, guest and ex-member; 403 for viewer, member and admin; 409 `not_alone` for the owner of a shared workspace (`out/billing-authz.txt`).

**Cross-object links** (`out/authz-crosslink.txt`). All refused with 404 or 422:
- labels, fields, options, covers and templates from a private board or another tenant;
- assigning an outsider, a guest or an ex-member;
- move/copy-to-board across tenants, to a private board, to another member's Inbox, or with a lane/board mismatch;
- bulk with mixed ids (nothing archived, DB checked);
- message→card into a private or foreign lane, or from a DM the actor is not in;
- Trello chunks into a foreign board.

`lanes/:id/copy` and `cards/:id/copy` with foreign ids answer 201 but stay on the source board (DB: lane 90 and cards 344/345 are on board 1).

**Data surfaces:**
- Search (private titles, comments, DMs, groups, Inbox): no leaks; guest and ex-member get 404.
- `/cards/refs` returns visible cards only; an outsider gets `[]`. Mentions of outsiders create 0 notifications.
- After a seat is removed, notifications, the unread count, My Day, card detail and refs are cleaned (`out/authz-lost-access.txt`).
- Members, member search, chat-people and card people return names only. Admins see masked emails.

**Account export** (`GET /site-api/account/export`, `out/account-export.txt`):
- Anonymous → 401.
- The only email is the caller's own; no other user's name appears.
- Messages and comments are the caller's own; deleted messages are blanked at delete (`chat.ts` sets `body_md=''`).
- Headers: `private, no-store`, `attachment`.

**Billing:** `GET /memberships` shows a workspace's subscription to its owner/admin only. `POST /memberships/:id/cancel` → 404 for admin, member, viewer, guest, other tenant and outsider (`out/billing-authz.txt`).

**Chat files:** a DM file can't be completed, viewed, deleted or attached to another conversation's message by the workspace owner, other members, a guest, another tenant or an outsider (404/422); anonymous → 401 (`out/chat-files.txt`).

**Privilege escalation** (`out/authz-crosslink.txt`, `out/authn-admin-escalation.txt`, `out/authz-invites.txt`):
- Member promoting self → 403. Admin making self or another owner → 422. Admin demoting or removing the owner, or transferring ownership → 403. Join link with role `owner` → 422.
- Board link with role `admin` → 422. Guest changing own seat, inviting or sharing → 403.
- An email-bound invite used by another account → 404. A used invite reused → 404. `maxUses 1` under a parallel accept → exactly one 201.
- Site `/admin/*`, `/user-search`, billing settings/plans/workspaces as a plain user → 403.
- A limited delegate cannot grant `admin` or `owner` or permissions it lacks. A site admin cannot touch the owner or create roles; `?email=` lookup is owner-only.

**Unsubscribe** (`out/unsubscribe.txt`):
- These all answer 404 on GET and POST, with the victim's state unchanged: random signature, another user's signature on the victim's id, kind swap, leading zero, `+`, truncated or padded signature, another purpose's MAC, empty, duplicated param.
- A forged suppression token (right hash, wrong signature) → 404.
- Cross-site browser POST (Origin or `Sec-Fetch-Site`) → 403.
- A provider POST with no cookie → 200; it only switches OFF and only for its own user; replay is harmless.
- Headers: `private, no-store`, `no-referrer`. The dev access log does not contain `?t=`.

**Resend webhook** (in-process, `surfaces/resend-webhook.sec.test.ts`):
- No secret → 404 even with a well-formed signature (fails closed).
- These are refused with 401 before parsing: no headers, wrong key, swapped body, swapped id, ±6-minute timestamp, empty `v1`, `v0`. Signed non-JSON → 400.
- A correct signature passes and is not blocked by `sameOrigin`/`csrf`.
- Replays inside 5 minutes are harmless (suppression is insert-or-nothing).

**Authentication and sessions** (`out/authn-*.txt`):
- Cookies are HttpOnly, SameSite=Lax (`__Host-`/Secure in production by code).
- Refresh rotates. Reuse inside the race window → 409; after 11.5 s the whole family is revoked.
- Logout and logout-all kill other devices. Tampered `sub` and `alg:none` → 401.
- Password reset: single use, older links die, expired links refused, sessions killed.
- Two-step: the password step alone gives no session, the challenge is not an access token, an emailed code does not bypass two-step, TOTP is not replayable, recovery codes are single use, and code brute force → 429 after 10 tries from 15 IPs.
- Email change: needs the password, the link goes to the new address only, single use, other sessions revoked.
- Enumeration: login, register, forgot, resend and code give identical bodies; register timing medians are 638 vs 699 ms (exists vs new).
- Another user's session can't be deleted (404).

**CSRF** (`out/authn-csrf.txt`): no or wrong token, cross-site Origin, `Origin: null`, `Sec-Fetch-Site` cross-site or same-site, text/plain and urlencoded forms → 403. `/checkout` keeps its form CSRF.

**Redirects** (`out/authn-redirects-and-special-routes.txt`):
- `next=` values `//evil`, `/\evil`, `%2F%2F`, `javascript:`, `https://evil` and tab → `/app` (a site admin → `/dashboard/`). The rest stay same-origin relative paths.
- `/auth/owner?next=//evil` is ignored.
- `/portal//evil.com` → `/dashboard/evil.com`.
- `/auth/demo-login` → 404.

**Injection and XSS:**
- About 260 tagged raw queries, no `Unsafe` or `Prisma.raw`. SQL payloads in search, refs, people, notifications and audit cursors did nothing (`out/inject-01-fixture-xss-sqli.txt`).
- Stored XSS in every name and markdown field, rendered in headless Chrome (board, card panel, chat, My Day, home, public board): 0 executions, 0 `img onerror` nodes (`out/inject-02-render-check.txt`).
- Links: `javascript:`, `data:`, `http:` and credentials are refused.
- Trello `__proto__`/`constructor` keys are inert. Deep nesting → 422. 70 KB and streamed 200 KB bodies → 413.
- CSV formula prefixes are neutralised (`out/inject-04-csv-injection.txt`).
- Mail templates escape names and keep subjects to one line.

**SSRF:** the only server-side `fetch` is the fixed Resend endpoint (`src/server/mail/send.ts:81`). Trello import never fetches attachments. Email links use `config.siteUrl` / `linkOrigin()`, never the request Host in production.

**Uploads** (`out/inject-06-upload-abuse.txt`):
- SVG, HTML, XHTML, JS, octet-stream, case and parameter variants: all refused. Size 0, -1, 1e15 and 1.5 refused.
- CR/LF/quotes are stripped from names.
- `/view` checks access, then 302s with `nosniff`, `inline` only for images and PDF, and `private, no-store`.

**Public share links** (`out/inject-05-share-token.txt`): the token is stored as SHA-256; rotate and revoke kill the old link; `noindex`, `X-Robots-Tag` and `no-referrer` are sent. The public API returns no emails, comments or files.

**Headers and CSP** (`out/authn-headers.txt` plus the private build):
- The built `_headers` matches `src/platform/headers.ts` (nosniff, Referrer-Policy, Permissions-Policy, COOP, XFO DENY, HSTS).
- All 20 prerendered pages carry a meta CSP with no `unsafe-inline`/`unsafe-eval` in `script-src`, plus `object-src 'none'` and `connect-src 'self'`.
- SSR pages that read the visitor send `private, no-store`.

**Client bundle:** `dist/client` (20 MB) has no `JWT_SECRET`, `DATABASE_URL`, `RESEND_*`, `SITE_KEY`, `postgres://`, `sk_`, `whsec_`, `queryRaw`, `passwordHash`, `scrypt`, `ownerSecret` or the unsubscribe MAC purpose string.

**Jobs and payments deliveries:** unsigned or bad-signature POSTs to `/_platform/jobs|payments` → 503 `no_secret` locally. Variant paths and provider webhook paths → 403 csrf. The managed signature code is unchanged since the first audit's offline check (`git diff ba62768 5fde51e -- src/platform` touches only `files*.ts`/`video.ts`).

**Logs:** the dev log holds no `iv_`/`lj_`/`bl_` tokens and no unsubscribe `t=`. Sign-up codes and reset links appear only because there is no Site Key (documented). Share tokens appear in the dev access-log paths, as in the first audit.

## 4. Not checked

- **Production cookie flags, HSTS over HTTPS and the CSP header on SSR responses:** need the built Worker behind HTTPS; the dev server sends no CSP.
- **The Resend webhook live** (needs `RESEND_WEBHOOK_SECRET` on a server; the brief forbids adding one), and **real mail rendering** (needs a Resend key). Covered in-process instead.
- **Paid checkout and payment webhooks end to end:** need a Site Key and a sandbox gateway. Checkout as admin still 500s locally, as in the first audit; that belongs to the billing area.
- **Platform storage enforcement of size/type and its headers** (the SEC-3 prior) and **public file `publicUrl` CDN links** (new in the managed `files.ts`, unused by this site's code: `grep publicFileUrl src/server` is empty). Need a Site Key.
- **The site owner's "View as admin" paths:** not reproducible locally.
- **Offline replay of the managed job-signature verifier:** that script needs an esbuild bundle of `src/platform/background.ts`. Not rebuilt, because the managed code is unchanged since the first audit, where it passed.

## 5. System map covered

- **Every literal route in `docs/audit/evidence/2026-12-03/system-map/endpoints-now.tsv`:**
  - object-scoped routes through the matrix (174);
  - global and self routes through the authn, billing, export and unsubscribe scripts: `/auth/*`, `/admin/*`, `/billing/{mine,settings,plans,workspaces}`, `/memberships`, `/user-search`, `/account/export`, `/email/unsubscribe`, `/email/resend-webhook`, `/_platform/*`, `/checkout`, `/dev-files`;
  - two template routes that are not mounted: `src/server/workspaces.ts /:id`, `memberships.ts /lessons/:id`.
- **Pages:** `/b/<token>/`, `/account/unsubscribe/`, `/app/*`, `/dashboard/*`, `/portal/*`, the prerendered marketing pages, `/sitemap.xml`, `/robots.txt`, `/rss.xml`.
- **Tables exercised:** `workspace_members`, `board_members`, `board_access_requests`, `notifications`, `workspace_invites`, `workspace_join_links`, `email_suppressions`, `user_profiles` (email mode, digest), `audit_events` (export limit), `memberships`, `attachments`, `messages`, `user_roles`/`roles`/`role_permissions`.
- **Transitions:** invite and join accept, seat removal, access request → approve/decline, unsubscribe → off / suppressed, export → audit row, end-now (refused when not alone), membership cancel (refused for non-owner).
