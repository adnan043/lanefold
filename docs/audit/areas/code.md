# Area: Code quality & maintainability (CODE)

Second audit, 2026-12-03, commit `5fde51e`. Scope: `src/server`, `src/app`, `src/portal`, `src/pages`, `src/lib`, `src/content`,
`tests`, product docs (`src/platform/**` only where it affects this app). Code read in `<scratch>/repo` (clean copy of `5fde51e`).
Proof scripts and outputs: `docs/audit/evidence/2026-12-03/code/` (`.mjs` = script, `.txt` = its output; each script takes the
repo root as its argument).

**Environment note:** the audit Postgres (`lanefold-pg`, port 5480) was down during this review (Docker daemon not running,
`ECONNREFUSED 127.0.0.1:5480`; `mkuser.mjs` and sign-in on :4399 failed with 500). Nothing here needed a live run to be
Confirmed except the prior CODE-3 re-proof, which was re-run live after the database came back (12:40, see §2).

## Metrics

| Metric | `src/` | `tests/` | Notes / evidence |
| --- | --- | --- | --- |
| `any` | 3 | 47 | `app/routes.tsx:162,170`, `app/chat/conversation-view.tsx:56` (`type-holes.txt`) |
| `as never` | 12 | 84 | 7 are `form.setServerErrors(fieldErrors(error) as never)` |
| `as unknown as` | 11 | 24 | 3 in `app/nav.tsx` (the `/app` router's string paths, see §3), 3 JSON-column casts |
| `@ts-ignore` / `@ts-expect-error` | 0 / 0 | 0 / 1 | `tests/permissions.test.ts:85` (used; tsc clean) |
| `eslint-disable` | 32 (26 `react-hooks/exhaustive-deps`) | 2 | no ESLint config or dependency: the comments are unenforced |
| unsafe raw SQL (`$queryRawUnsafe`, `Prisma.raw`, call-form `$queryRaw(`) | 0 | — | |
| `window.confirm` / `alert` / `prompt`, `style={}` | 0 / 0 | — | drag offsets via `element.style` (documented) |
| env read outside `config` | 0 | — | only the build constant `import.meta.env.DEV` (middleware, files, seo, posts, portal dev routes) |
| Tests | 168 unit files pass, 77 integration files skipped in the unit run; 1,737 tests | | lead's `baseline/unit-tests.log` (exit 0) |
| Tests with no assertion | 1 of 1,950 (false positive: asserts in a helper) | | `assertionless-tests.txt` |
| Unit-only line coverage | 25.9 % | | lead's run; full-suite coverage (`<scratch>/baseline/coverage-all/`) was **empty** at the time of this review |
| Release gate | `tsc` 0 errors, unit tests green, build green; `npm run check` = typecheck + test + build | | `baseline/typecheck.log`, `build.log` |
| Managed files | `template files: untouched (115 files, release 0.10.28)` | | `baseline/platform-check.log` |
| Unused exports (light scan) | 216 unused + 19 tests-only (mostly exported constants/types used in their own file) | | `unused-exports.txt` |
| Routes no browser/page code calls | 2 real (`GET /boards/:id/field-values`, `GET /boards/:id/rev`) of 208 | | `client-unused-routes.txt` |
| Routes no integration test names (outside authz matrix) | 12 of 208 | | `untested-routes.txt` |

Largest files (`hotspots.txt`): `routes/card-detail.ts` 1,631 · `routes/chat.ts` 1,626 · `routes/members.ts` 1,550 · `routes/boards.ts` 1,404 ·
`routes/import-export.ts` 863. Longest functions (`long-handlers.txt`): `Members()` 546, `Composer()` 467, `MessageItemInner()` 407,
`useBoardActions()` 404, `BoardScreen()` 400; server `POST /boards/:id/cards/bulk` 260. 26 route files import helpers from other route files.

## 1. Findings

| id | severity | title | location | evidence + label | failure scenario | impact | recommended fix | regression test to add | effort | prior id |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CODE-1 | Medium | Public pages and product docs still promise removed features (swimlanes, Table/Timeline views, the board "Export menu") | `src/content/site.ts:149` (home Views: "Lanes and cards you drag across, with swimlanes when you need them"), `src/content/site.ts:365` (`/features/`: "Swimlanes — Group a board into rows by person, label or priority"); `src/content/blog/moving-from-trello-to-lanefold.md:30` ("use its Export menu"); `docs/product/SPEC.md:87,219` (table, timeline, swimlanes as shipped scope); `docs/product/ARCHITECTURE.md:111` (`import-export/ (export menu)`, folder deleted) | **Confirmed** (code read + grep): the only board views are `['board','calendar','dashboard','workload']` (`src/app/boards/views/view-logic.ts:8`); no caller passes `swimlane` to `BoardCanvas` (`grep -rn swimlane src/app` → only the prop's own definition in `canvas.tsx:71,82`); board export now lives in the Board settings drawer (`board-settings.tsx:400` `ExportSection`), there is no Export menu | A visitor reads `/features/` ("Swimlanes: group a board into rows by person, label or priority"), buys Pro for it, opens a board → there is no swimlane option anywhere. A Trello migrant follows the blog's "use its Export menu" → no such menu. HANDOFF.md:70 says these were deleted; SPEC.md still lists them as Phase 5 scope | Advertised feature that does not exist on a paid product (refund/complaint risk, consumer-protection exposure); the next engineer reading SPEC rebuilds against a stale scope | Remove the swimlanes line from `HOME` views and the `FEATURES` boards group (or ship it); change the blog to "Board settings → Export"; mark table/timeline/swimlanes as removed in SPEC.md §Phase 5 and line 87; fix ARCHITECTURE.md:111 (and :82 "14 lists" → 15) | Unit test over `src/content/site.ts` + `src/content/blog/*.md`: no "swimlane", "timeline view", "table view", "Export menu" while `BOARD_VIEWS` lacks them | S | — |
| CODE-2 | Low | Leftovers of the removed features still ship: a dead API route, 56 i18n keys in 20 locales, dead CSS, a dead prop | `src/server/routes/card-fields.ts:109-134` `GET /boards/:id/field-values` (comments: "The Table view reads the pages…"), still in `tests/integration/custom-fields.test.ts` and `authz-matrix.test.ts:194`; `src/i18n/messages/*.json`: `views.table*` 17, `views.timeline` 1, `views.tl.*` 15, `sw.*` 14, `setup.*` 7, `importExport.export.menu/label` 2 (×20 files); CSS `app/boards/views/views.css:13-` `lf-vt-*` (6 classes), `app/phase3.css:99-109` `lf-setup-*` (7); `app/boards/canvas.tsx:71,81-82,363-364` `swimlane` prop; `app/boards/lane.tsx:191` comment | **Confirmed** by scripts: `client-unused-routes.txt` (field-values: no browser caller, hand-checked), `removed-feature-i18n.txt` (0 code refs per family), `unused-i18n-keys.txt` (239 unreferenced keys overall), `unused-css-classes.txt` (58 unreferenced classes) | Owner or a contributor reads the API list / translation files and maintains, translates or security-reviews an endpoint and ~1,120 strings that nothing uses; `GET /boards/:id/field-values` keeps answering up to 5,000 values per call to any board member with no UI reason to exist (attack surface, billed queries) | Dead weight: translation cost (19 machine-draft locales "need review"), larger review surface, a live data endpoint nobody owns; the first audit's CODE-7 deleted the files but not these | Delete the route (+ its test cases and authz row, or keep it only if a planned feature needs it: then say so in its comment); delete the 56 keys from all 20 locale files; delete `lf-vt-*`, `lf-setup-*`; drop the `swimlane` prop and its two branches | Extend `tests/ui-literals.test.ts` (or a new test) to fail on en.json keys no source file names (allow-list dynamic prefixes); a route-has-a-caller check like `client-unused-routes.mjs` with an allow-list | S | CODE-7 (incomplete) |
| CODE-3 | Low | "Overdue" decided by two rules that disagree: the Workload view and the morning digest ignore the card's due time | `src/server/routes/board-workload.ts:105,117` (`due_date < today`), `src/server/jobs/morning-digest.ts:262` (`due_date < local_day`) vs `src/app/due.ts:11-18` `isOverdue` (uses `dueAt`), `src/app/boards/views/dashboard-logic.ts:51`, `src/server/routes/search.ts:112` `groupOf` | **Confirmed** by computation (`overdue-drift.mjs` → `overdue-drift.out.txt`, real `isOverdue` imported from the repo; SQL rules copied verbatim) | Card due 2026-12-03 09:00 UTC, viewed at 15:00 UTC: board face red "overdue", Overdue filter includes it, board Dashboard counts it overdue, search groups it "overdue" → the Workload tab of the same board counts it under "due soon"; a digest at 10:00 calls it "due today" | Two tabs of one board show different overdue numbers; the first audit's FE-2 fixed only the client copies | One rule: in SQL `COALESCE(due_at < now(), due_date < today)` (workload, digest), matching `isOverdue`; or move the rule into one shared SQL fragment | Integration: card with `dueAt` in the past today → `GET /boards/:id/workload` counts it `overdue`; digest test with a timed card | S | — |
| CODE-4 | Low | The two no-sign-in privacy write paths have no end-to-end test: the Resend webhook handler and the "Don't email me again" link | `src/server/routes/resend-webhook.ts:70-96` (route body: secret gate, size limit, raw-body verify, insert, audit) and `src/server/routes/email-unsubscribe.ts:56-61` (`x…` suppression token POST); tests: `tests/resend-webhook.test.ts` (pure `verifySvix`/`recipientsOf` only), `tests/email-suppression.test.ts` (token functions only), `tests/integration/server-wave2.test.ts:95-140` (calls `suppress()` directly) | **Confirmed** (grep: no test sets `RESEND_WEBHOOK_SECRET` or posts to `/email/resend-webhook` except the authz matrix's 404 row; no integration test POSTs a suppression token; `untested-routes.txt` lists the webhook) | A refactor moves `.route('/', resendWebhookRoutes)` below `.use(sameOrigin)`/`csrf` in `app.ts:169-172`, or changes `suppress()` to take the plain address → every unit test stays green, Resend's bounce/complaint posts get 403 (or insert the wrong hash) and suppressed people keep receiving mail; the unit test named "handles **hard** bounces and complaints only" asserts nothing about bounce type (`recipientsOf` never reads `data.bounce`) | Brief §2.5 harm (mail to opted-out/bounced people) can regress silently | Integration tests: signed `email.bounced` → 200, row in `email_suppressions` with the keyed hash, audit row without the address, replay → `added: 0`, bad signature → 401, no secret → 404; POST `/site-api/email/unsubscribe?t=x…` → suppressed, then the invite job marks `suppressed` | Those tests | S | — |

Count: 4 findings — 0 Critical, 0 High, 1 Medium, 3 Low. Prior CODE-5 and CODE-12 remain open (not re-reported; see §2).

## 2. Prior findings re-checked

- CODE-1 (release gate) → **held**: `tsc` 0 errors (`baseline/typecheck.log`), `check` = typecheck + test + build (`package.json:18`), `tests/release-gate.test.ts` present. Residual, unchanged by design: no ESLint, so the 26 `react-hooks/exhaustive-deps` disables are unenforced; no CI.
- CODE-2 (`/thanks/` 429/503 as 404) → **held** (code): `pages/thanks/index.astro:34,46-47` uses `readWithStatus`, 503 + `Retry-After: 30`; not reproduced live (DB down, and the 429 branch needs a Site Key).
- CODE-3 (writes skipping the rev bump) → **held** (live, after the database came back): `rev-repro.mjs` → `rev-repro.out.txt`: reaction add/remove, stale-days and sharing each move `boards.rev` (4→5, 5→6, 6→7, 7→8), same as the title-edit control. Code: reactions `card-detail.ts:1261,1280` → `bumpRev`; sharing `board-members.ts:417`; stale-days `board-stale.ts:66`.
- CODE-4 (bumpRev copies) → **held**: `tests/board-rev.test.ts:20` allows `rev = rev + 1` only in `board-rev.ts` + the two fused CTEs in `boards.ts:1151,1292` (grep confirms exactly those).
- CODE-5 (board-visibility rule copied ~20×) → **still open**, facts unchanged: `board-people.ts:52` still makes an Inbox owner `admin` while `workspaces.ts:222` keeps a viewer a viewer; 21 server files carry their own visibility SQL.
- CODE-6 (two maskEmail) → **held** for the app: `user-search.ts:8` imports the strict `maskEmail` from `members.ts:110`; managed `platform/auth/admin.ts:76` still keeps the domain (managed core: report upstream, do not edit).
- CODE-7 (dead code) → **held** for the files it named (swimlanes.tsx, table-view, timeline, export-menu, setup-checklist, list-page deleted; `card_links`/`time_timers` unused in code), but **incomplete**: leftovers remain → CODE-2.
- CODE-8 (casts) → **held**: `card-fields.ts`/`card-detail.ts` pass the validated body as an argument; chat `validateSearch` (`tests/chat-search.test.ts`). Note: `app/nav.tsx:24-32` still casts the `/app` router's `Link`/`navigate` to plain-string paths (by design, two routers); `app-link-targets.mjs` checks all 73 literal targets against `routes.tsx`: 0 broken.
- CODE-9 (flow release swallowed) → **held**: `flows/engine.ts:345-346` logs and retries once.
- CODE-10 (lane copy key length) → **held** (code): `lane-actions.ts:134` `keyOrNull(...)`, end-of-board fallback.
- CODE-11 (codenames not pinned) → **held**: `tests/permissions.test.ts:19-38` pins the sorted codenames and ability keys.
- CODE-12 (hot spots) → **still open**, grown: `card-detail.ts` 1,546→1,631, `members.ts` 1,406→1,550, `chat.ts` 1,585→1,626; 26 cross-route imports (`hotspots.txt`).
- CODE-13 (contradicting comments/docs) → **held** for the five statements fixed; new stale lines are in CODE-1 (ARCHITECTURE.md:82,111, SPEC) and CODE-2 (card-fields.ts "Table view" comments).
- CODE-14 (wall-clock tests) → **held** for app tests (`markdown.test.ts` work counter, `members-owner-king` backdates); remaining real sleeps are in template tests (`cache.test.ts`, `db-socket.test.ts`, `payment-providers.test.ts`) and two integration rate-limit tests.

Summary: 12 held (CODE-7 with leftovers re-reported as CODE-2), 2 still open (CODE-5, CODE-12), 0 regressed.

## 3. Checked and OK

- Managed core untouched: `npm run platform -- check` → 115 template files untouched (release 0.10.28).
- Hono is the only backend: `src/pages` has no DB access; SSR pages call `backend()`/`pageContext()`; `b/[token].astro` and `pricing.astro` import types only.
- No string-built SQL: 0 `$queryRawUnsafe`/`$executeRawUnsafe`/`Prisma.raw(`/call-form `$queryRaw(`/`Prisma.sql(` in `src/`.
- Env only through `config` (plus the build constant `import.meta.env.DEV`).
- UI rules in `src/app` and `src/portal`: no `style={}`, no `window.confirm/alert/prompt`; hex only in the board background presets (`board-settings.tsx`).
- Guard order on 207 parsed route chains (`guard-order.txt`): only the deliberate public/server-to-server exceptions (public plans, checkout, site, public board, unsubscribe, Resend webhook, user-search via `withAuthCore`).
- Mounting: Resend webhook before `sameOrigin`/`csrf`, unsubscribe after `sameOrigin` and before `csrf` (`app.ts:169-180`), as documented.
- Fire-and-forget: every `notify`/`audit`/`sendJob`/`runFlows` in route handlers is awaited or inside `afterResponse` (`waitUntil` + logged catch + retry job); the three `promise.catch(() => undefined)` in routes guard promises that are awaited later.
- Swallowed errors: server `catch {}` blocks are parse fallbacks or documented best-effort (entitlement grace start, catalogue status); client `.catch(() => undefined)` only on best-effort cleanups/prefetches.
- Plan-limit math: one pure `computeEntitlements` (`entitlements.ts:105`); SQL sweeps use the same `member_count > max_members` + `FREE_FOR_ALL` + upgradable rule; members/join-link caps consistent (`>=` refuse, `< max` join); client file ceilings import `lib/file-limits.ts` (server enforces the plan limit).
- Email masking: one app `maskEmail`; one HTML escaper for mail (`mail/templates.ts:292`).
- `/app` link targets: 73 literal paths, 0 not in the route tree (`app-link-targets.txt`).
- Client permission gates match the server (board export: `board.canAdmin` drawer ↔ `canAdmin` route).
- Tests: 1 assertion-less candidate of 1,950 (false positive); critical paths with tests: account deletion (`delete-account`, `account-deletion-solo`, `account-preflight`), payments hooks (`payments-hooks`, `payments-late-ended`, `payments-refund-plan`, `billing*`), end-now (`billing-fixes.test.ts:303-311`, owner/admin/stranger), unsubscribe notifications/digest (`mail-privacy.test.ts`), permissions (`permissions.test.ts`, `authz-matrix`), auth (template `auth*.test.ts`).

## 4. Not checked

- **Live re-proofs:** prior CODE-3 was re-run live once the database was back (see §2). Other live checks in this area were not needed for the findings above.
- **Full-suite coverage**: `<scratch>/baseline/coverage-all/` empty, integration log only has its header. Needs the lead's integration run to finish.
- **Running single test files**: skipped; the machine was at load 70 with ~7 % memory free. Relied on the lead's green unit run (168 files).
- ESLint-level checks (hooks deps, unused vars): no ESLint in the project; not installed (no `npm install` allowed).
- Untested routes outside privacy paths (`untested-routes.txt`): `GET /boards/:id/people`, field-option PATCH/DELETE, saved-filters GET/POST, `GET /workspaces/:id/audit`, checkout gateways/cancel — named only by the authz matrix; not individually judged.

## 5. System map covered

- Code: `src/server/**` (routes, jobs, mail, entitlements, after-response, app.ts mounting), `src/app/**` (router, nav casts, views, CSS), `src/pages/**`, `src/content/site.ts`, blog, `src/i18n/messages/*.json`, `tests/**`, `docs/product/{SPEC,HANDOFF,ARCHITECTURE}.md`.
- Endpoints touched by findings: `GET /boards/:id/field-values`, `GET /boards/:id/workload`, `POST /email/resend-webhook`, `GET|POST /email/unsubscribe`; job `morning-digest`.
- Scripts: `unused-exports`, `untested-routes`, `client-unused-routes`, `long-handlers`, `assertionless-tests`, `guard-order`, `rev-invariant`, `readonly-scan` (heuristic list for the API/billing areas), `unused-i18n-keys`, `unused-css-classes`, `app-link-targets`, `overdue-drift`, `rev-repro` (not re-run).
