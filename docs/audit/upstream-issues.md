# Upstream issues for the template maintainers (EzyStudio)

Audit 2026-12-03, fix group 2.5. Each section below is a ready-to-send issue about the **managed core**
(`src/platform/**`, template **0.10.33**), which this site must not edit. Line numbers are as of template 0.10.33 in
this repository. Where Lanefold softens the effect in its own code until the template is fixed, the issue says how, so
the maintainers know what the site will remove after the fix.

Status of the first audit's upstream items (2026-11-30), re-checked on 0.10.33:

| First-audit id | Still open? | Below as |
|---|---|---|
| MAP-18 (payment event de-duplication: check first, record later) | yes: `src/platform/payments.ts:593-606` unchanged | Issue 4 |
| CODE-6 (admin user list keeps the email domain for non-owner admins) | yes: `src/platform/auth/admin.ts:75-80, 96` unchanged | Issue 5 |

---

## Issue 1: `PATCH /auth/me` with a NUL in the name, and admin user routes with an id above 2^31−1, answer 500 (API-6)

**What.** Two inputs reach Postgres unchecked and come back as an unhandled Prisma error, so the route answers
`500 internal_error` instead of a 4xx.

**Where.**
- `src/platform/auth/admin.ts:40-43`: `idOf()` accepts any *safe integer* (`Number.isSafeInteger(n) && n > 0`), but
  `users.id` is `int4`. Used by `GET /users/:id` (`:229-231`), `PATCH /users/:id` (`:236-237`), `PUT /users/:id/roles`
  (`:273`), `POST /users/:id/sessions/revoke` (`:336`), `POST /users/:id/two-factor/disable` (`:363`), and the
  `before` cursor of `GET /users` (`:204`). Prisma raises `P2020` (Postgres `22003 numeric_value_out_of_range`).
- `src/platform/auth/routes.ts:387-406` (`PATCH /me`) validates the name with `text()` (`src/platform/auth/kit.ts:33`),
  which trims and cuts but lets `U+0000` and lone UTF-16 surrogates through; Postgres `text` refuses NUL → `P2039`.
  The same `text()` feeds `POST /register` (`src/platform/auth/sign-up.ts:171`), which may have the same hole (not
  probed).

**Repro** (signed in; the first one as a site admin):
```
GET   /site-api/admin/users/2147483648          → 500 {"error":"internal_error"}
PATCH /site-api/auth/me  {"name":"a\u0000b"}     → 500 {"error":"internal_error"}
```

**Impact at 20,000 users.** No data effect and both need a signed-in caller, so this is noise, not a breach: but every
such request is a 500 in the Worker log and in error-rate monitoring, which hides real 500s and can trip an alert.
A fuzzing client or a broken integration produces them at request rate.

**Suggested fix.** Bound `idOf()` to `n <= 2_147_483_647` (answer 404 above it, as for any id with no user). Make
`text()` (or a sibling used for names) refuse NUL and lone surrogates with a field error, e.g. the regex
`/\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/`, and apply it to every free-text
field in `src/platform/auth/` (name on `/register` and `PATCH /me`). Regression test: both requests above → 404 / 422.

**What Lanefold does meanwhile.** `src/server/upstream-guards.ts`, mounted in `src/server/app.ts` in front of the
managed routers: `/admin/users/:id[/*]` with an id above 2^31−1 → 404 `not_found`; `PATCH /auth/me` with such a name →
422 with a `name` field error. To be removed once the template answers these itself.

---

## Issue 2: Sign-up allows 5 attempts per IP per hour, so a team behind one office NAT cannot onboard together (OPS-6)

**What.** The per-IP sign-up budget counts *every* attempt, successful or not, and is the only limit on `/register`.
Companies sign up from one public IP (office NAT, VPN egress, a school), so the 6th colleague in an hour is refused.

**Where.** `src/platform/auth/rate-limit.ts:91-93`:
```ts
register: { ip: {windowSeconds: 60 * MIN, free: 5, baseDelaySeconds: 5 * MIN, maxDelaySeconds: 60 * MIN, counts: 'all'} },
```
applied in `src/platform/auth/sign-up.ts:187` (`attempt(c, 'register', keys)`). The same shape for `reset` (`:95-97`,
10/h, counts all) and `verify` (`:98-100`, 20/h, counts all). An invite link does not help: the invitee still signs up
through `/register`.

**Repro.** From one IP, sign up 6 distinct, valid addresses within an hour: the 6th answers 429 with a delay of 5 to
60 minutes. (Observed in the audit's own runs: "Sign-up via the API is rate limited (5/IP/hour)".)

**Impact at 20,000 users.** The product's unit is a team. A 40-person company rolling out on a Monday morning gets 5
accounts in the first hour, 5 more an hour later, and so on: about 8 hours to onboard one office, with most people
seeing an error. At the 20k target, company rollouts are the main source of sign-ups, so this is the first failure
customers see. Per-address limits (`mail`, `email`: `:120`, `:147`) already stop one address being flooded.

**Suggested fix** (any one):
1. Count only failures for `register.ip` (`counts: 'failures'`): a valid, new address that gets a code is not abuse;
   the per-address `mail` limit already bounds the email cost.
2. Or raise the per-IP budget to the level of `login.ip` (50 per 15 minutes) and rely on the per-address limits.
3. Or let a sign-up that carries a valid, unexpired invite token of the site skip the per-IP budget (a site hook such as
   `RegistrationPolicy.exempt(c)`), so a site can say which sign-ups are expected.
Regression test: 30 sign-ups from one IP with distinct addresses succeed; 30 with the same address are limited.

**What Lanefold does meanwhile.** It cannot change the limit. When `/register` answers 429, the sign-up form now adds
what the person can do (`src/lib/auth-signup.ts`, `OFFICE_HINT`): try again later, or sign up over another connection.
The owner should still be told before a large rollout.

---

## Issue 3: Every authenticated request costs two session reads, so polling apps spend most of their queries on auth (DATA-10, PERF-1)

**What.** `resolveViewer()` re-checks the session on every request with two queries: the user row (status,
`sessionVersion`) and a live refresh token of the sign-in's family. They run in parallel, but they are two billed
statements and they are needed by every guarded route, including a poll that then answers "nothing new" with one more
statement of its own.

**Where.** `src/platform/auth/session.ts:55-66` (inside `resolveViewer`, `:40`), reached from `withViewer`
(`src/platform/guards.ts:160`) and `getViewer()` (`session.ts:36`).

**Repro.** Count statements on any cheap guarded GET (e.g. Lanefold's `GET /site-api/boards/:id/rev` or
`/notifications/unread-count`): 3 per request, 2 of them `users` + `refresh_tokens`. (Audit `query-count.out`: rev,
changes-with-nothing-new, chat pulse, bell count, my-day, workspaces all = 3, 2 of them auth.)

**Impact at 20,000 users.** Projected with the audit's capacity model: 20,000 people with a visible tab poll at about
2,900 to 7,800 requests/s (verified range; the area estimate was 9,000). At 3 statements per poll, about two thirds of all
statements are this check: roughly 25,000 of 38,000 statements/s in the busiest case, and still tens of millions an
hour on a normal working day. The site pays for these and they set the database's connection and query rate long before
the app's own work does. Realtime (0.10.31) cuts the polls, but every remaining request still pays the two reads.

**Suggested fix** (either, both keep revocation correct within a bound the site can choose):
1. One statement instead of two: read the user and `EXISTS (SELECT 1 FROM refresh_tokens WHERE family_id = $sid AND
   user_id = $id AND revoked_at IS NULL)` in a single query (halves the statements, same guarantees).
2. Cache "this `(userId, sid, sv)` was valid" in the Site Cache for N seconds (N configurable, default ~30 s; 0 = off),
   and clear it from the places that revoke (logout, logout-all, password change, suspend, role/`sv` bump). Sign-outs
   then take effect within N seconds at most on other devices, the access token already lives 10 minutes.
Regression test: a guarded GET with a warm session issues ≤ 1 auth statement (option 1) or 0 within N seconds
(option 2); revoking a family is still refused at the next request (option 1) or within N seconds (option 2).

**What Lanefold does meanwhile.** Nothing in the session path (it is managed). The poll volume itself is fix group 2.1
(platform realtime + a 60 s safety poll, PERF-1); that cuts the number of requests, not the cost of each.

---

## Issue 4: Payment event de-duplication checks first and records later, so two isolates can run one event twice (first audit MAP-18)

**What.** `handlePaymentDelivery()` guards an event with an in-memory `running` set (per isolate) and
`alreadyHandled()` (a read of `payment_events`), runs the hook, and only then `markHandled()` inserts the id. Two
deliveries of the same event on two isolates both pass the read and both run the hook.

**Where.** `src/platform/payments.ts:489-500` (`alreadyHandled`), `:502-517` (`markHandled`), `:520-521` (`running`
is module memory), `:593-606` (the sequence: `running.has` → `alreadyHandled` → `run()` → `markHandled`).

**Repro.** Deliver the same signed event twice at the same instant to two isolates (or two local server processes):
both answer 200 `{ok:true}` and the hook runs twice. With one process the second gets 409 from the `running` set.

**Impact at 20,000 users.** Payment retries cluster around platform incidents, which is when two isolates see the same
event. Harmless when every hook is idempotent (the payments doc asks for that, and Lanefold's are: the thanks-page
confirm already runs them more than once; orders and memberships are upserts, plan changes are conditional, billing
alerts are de-duplicated). But a site whose hook does one-time work ("send a welcome email", "add 10 credits") on a
`created` flag computed outside a unique key gets it twice, and the cancel-superseded path makes two platform cancel
calls.

**Suggested fix.** Claim before running, in one statement: `INSERT INTO payment_events (id, type, state) VALUES ($1, $2,
'running') ON CONFLICT (id) DO NOTHING RETURNING id`; no row → someone else has it (answer 409 if it is `running` and
young, 200 if `done`). On success set `state = 'done'`; on a thrown hook delete the claim (or mark it `failed`) so the
platform's retry runs it. A claim older than the hook timeout counts as abandoned. Regression test: the same event
twice concurrently → exactly one hook run, one 200 and one 409/200-duplicate.

**What Lanefold does meanwhile.** Nothing to change: its hooks are repeat-safe (`src/server/payments-hooks.ts`
header and each hook).

---

## Issue 5: `GET /admin/users` shows non-owner admins every user's email domain (first audit CODE-6)

**What.** The admin user list masks other people's addresses for admins who are not the owner, but keeps the domain:
`m•••@gmail.com`, or for a company address, `j•••@acme-corp.com` (which says where the person works).

**Where.** `src/platform/auth/admin.ts:75-80` (`maskEmail` keeps `email.slice(at)`), used at `:96` (`toAdminUser`).

**Repro.** As an admin who is not the owner: `GET /site-api/admin/users` → `"email": "m•••@example.com"` for others.

**Impact at 20,000 users.** Every admin a site appoints can list where each of 20,000 people works (or which mail
provider they use), which the template's own rules treat as treasure ("mask it"), and which a site's privacy notice may
not cover. Small per person, large in bulk, and exported easily (the list pages through everyone).

**Suggested fix.** Mask the domain too, keeping the TLD for recognition: `m•••@•••.com`. Regression test: a non-owner
admin's `GET /admin/users` contains no `@<domain>` of anyone but themselves.

**What Lanefold does meanwhile.** Its dashboard Users list reads its own `GET /site-api/user-search`
(`src/server/routes/user-search.ts`), which uses the stricter mask, so the dashboard no longer shows domains. The
managed `GET /admin/users` route itself still answers with domains to any caller holding `site:user:read`.

---

## Issue 6: the realtime browser helper cannot get a token through `formCsrf`, so realtime never connects (QA-2026-12-22 bug 1)

Found in the browser check of 2026-12-22 (`docs/product/QA-2026-12-22.md`), template **0.10.36** (the helper and the
guards are unchanged since 0.10.31).

**What.** The managed browser helper asks for its token with a bodiless POST and no CSRF header. The token route needs
a CSRF check, because only checkout may sit before `csrf` (`security.md`: "nothing else joins it"). The only managed guard a
bodiless request could pass is `formCsrf`, and `formCsrf` trusts `Sec-Fetch-Site: same-origin` only for form content
types. So the helper's request is refused with `403 csrf_failed`, the helper reports realtime as unusable, and the app polls
in every environment, live sites included.

**Where.** `src/platform/realtime-client.ts:114` (`fetch(this.tokenUrl, {method: 'POST', credentials: 'same-origin',
headers: {accept: 'application/json'}})`); `src/platform/guards.ts:154` (`const fetchMetadataOk = isForm && …`).
`docs/agent/realtime.md` "The token route" does not say which guard the route should use.

**Repro.** Signed in, in Chrome on the site: `POST /site-api/realtime/token` from the helper → 403 `{"error":"csrf_failed"}`.
The same request with `x-csrf-token: <the csrf cookie>` → 200.

**Impact at 20,000 users.** Realtime exists to cut polling (Issue 3). With it broken, every open board keeps polling,
which is the full statement load Issue 3 describes, and changes made by others show up only at the next poll (about 10 s).

**Suggested fix** (either):
1. The helper sends the CSRF header it can read from the double-submit cookie, as `siteFetch()` already does. The route can
   then sit behind the normal `csrf`, and the docs say so.
2. Or `formCsrf` also accepts `Sec-Fetch-Site: same-origin` on a POST with no body, and `realtime.md` names `formCsrf`
   for the token route.
Regression test: the helper's exact request (no CSRF header, no body, same-origin Fetch Metadata) gets a token, and the
same request with `Sec-Fetch-Site: cross-site` gets 403.

**What Lanefold does meanwhile.** Nothing; the owner chose to wait for the template (2026-12-22). The route keeps
`formCsrf` (`src/server/routes/realtime.ts`), the app keeps polling `GET /boards/:id/changes`, and
`tests/integration/live-capacity.test.ts` still posts with a CSRF token (to be changed after the fix).
