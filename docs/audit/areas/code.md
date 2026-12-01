# Area: Code quality & maintainability (CODE)

Independent review, 2026-11-30, commit `ba62768`. Scope: `src/server`, `src/app`, `src/portal`, `src/pages`, `src/lib`, `tests`
(`src/platform/**` only where it affects this app). Proof scripts and outputs: `docs/audit/evidence/code/`.

## Metrics

| Metric | `src/` | `tests/` | Notes |
| --- | --- | --- | --- |
| `any` | 5 (`chat.ts:1568`, `card-fields.ts:392`, `conversation-view.tsx:52`, `app/routes.tsx:160,168`) | 39 | |
| `as never` | 22 | 63 | 17 in `src/app` silence router path/search types |
| `as unknown as` | 13 | 19 | 2 on request input (`card-fields.ts:401`, `card-detail.ts:1461`) |
| `@ts-ignore` / `@ts-expect-error` | 0 / 0 | 0 / 2 | `tests/demo-login.test.ts:6` unused = the typecheck error |
| `eslint-disable` comments | 31 | 2 | no ESLint config or dependency exists |
| `.catch(() => …)` swallowing | 38 | — | all reviewed; 1 loses state (CODE-9) |
| `catch` blocks in `src/server` | 50 | — | 7 silent; 1 matters (CODE-9) |
| unsafe raw SQL | 0 | 19 | tests only; `tests/guard-server-rules.test.ts:92` enforces |
| `window.confirm`/`alert`/`prompt` | 0 | — | |
| `style={}` | 3 (dnd-kit) | — | documented exception |
| Skipped tests | 0 `.skip`/`.todo`/`.only`; 75 `skipIf` | | 73 gated on `TEST_DATABASE_URL` |
| Tests without assertion | 0 of 1,791 | | `assertionless-tests.txt` |
| Unused exports (light scan) | 197 (106 types, 91 values) | | `unused-exports.txt` |

Largest files: `routes/chat.ts` 1,585 · `routes/card-detail.ts` 1,546 · `routes/members.ts` 1,406 · `routes/boards.ts` 1,388 ·
`authz-matrix.test.ts` 1,003 · `app/cards/checklists.tsx` 785 · `routes/import-export.ts` 779. Longest functions (`long-handlers.txt`):
`Members()` 510, `Composer()` 467, `MessageItemInner()` 407, `useBoardActions()` 404, `BoardScreen()` 400; server `POST /boards/:id/cards/bulk` 260,
`POST /conversations/:id/messages` 156.

## 1. Findings

| id | severity | title | location | evidence + label | failure scenario | impact | recommended fix | regression test to add | effort |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CODE-1 | High | Release gate red and unenforced: typecheck fails, `check` skips it, no CI, no linter behind 31 `eslint-disable` | `tests/demo-login.test.ts:6`; `package.json:13-18`; no `.github/`, no ESLint config; `app/cards/pickers.tsx:73`, `card-panel.tsx:409` | Confirmed: lead's typecheck → TS2578; package.json and tree read | `npm run check` is green while `tsc` is red; a later type error ships (the build strips types); disabled hook-deps rules never run | Rubric: release gate red | Remove the stale directive; `check` = typecheck + test + build; add CI; add ESLint (react-hooks) or drop the dead comments | CI failing on `tsc --noEmit`; guard that `check` includes typecheck | S |
| CODE-2 | Medium | `/thanks/` turns a 429/503 into 404 "We could not find this payment… you can safely start again" | `src/pages/thanks/index.astro:31-42,75-77`; `src/server/backend.ts:39-46`; route distinguishes at `routes/checkout.ts:242-249` | Likely (code trace); 404 page path reproduced live (`thanks-429-as-404.sh.txt`/`.out.txt`); 429 branch not triggerable locally (no Site Key → Site Cache inactive) | Customer returns while the platform answers 5xx (→ 503) or after 120 polls/10 min (→ 429) → page answers 404 and says to start again | Breaks "an outage is never a 404"; invites a double purchase | Keep the status; 404 only for 404; else 503 "can't check now, your payment is safe" with auto-retry | Integration: mocked `getCheckout` 502 → page 503, no "safely start again" | S |
| CODE-3 | Low | Board writes that skip the rev bump: comment reactions, board sharing, stale-days | `card-detail.ts:1190-1216`; `board-members.ts:402-416` (no activity row either); `board-stale.ts:46-64` | Confirmed live on :4399 (`rev-repro.out.txt`): control edit rev 3→4; these leave rev 4→4, empty delta. Scan: `rev-invariant.mjs` | A reacts to a comment; B with the card open never sees it; share-panel toggles stale for another admin | Stale collaborator UI; ARCHITECTURE §3 invariant unenforced | Bump rev (+ card `updated_rev`) or document exemptions; make the scan a guard test with allowlist | Guard: every board-content write calls `bumpRev` or is allowlisted | S |
| CODE-4 | Low | `bumpRev` copied 7 times; copies disagree (500 vs 404) | `boards.ts:504` (Error → 500), `card-detail.ts:120` (Gone → 404), `import-export.ts:69`, inline `board-extras.ts:180`, `chat-extras.ts:219`, `board-share.ts:102,128`, `flows/engine.ts:95` | Confirmed (code read; 5 importers from boards, 3 from card-detail) | Same race (board gone mid-write) answers 404 or 500 by route; swapping the same-named import changes behaviour | Inconsistent errors; invariant in 7 places | One shared `bumpRev` with one typed error; grep guard | `UPDATE boards SET rev` in exactly one file | M |
| CODE-5 | Low | Board-visibility rule re-implemented ~20 times in raw SQL; one copy drifted | Canonical `workspaces.ts:136-235`; copy `board-access-via.ts:56-95`; SQL in due-reminders, stale-cards, morning-digest, card-watch, board-people, search, notifications, chat, chat-extras, flows, card-detail `seatFilter`. Drift: `board-people.ts:53` Inbox owner = admin vs `workspaces.ts:222` viewer stays viewer | Confirmed (code read) | Workspace viewer listed as admin of their Inbox; the next access-rule change must touch ~20 fragments; a miss leaks a private board | Wrong label today; privacy risk on change | One `Prisma.sql` predicate builder; reuse `boardAccess` Inbox branch | Truth-table test builder vs `resolveBoardRole` | M |
| CODE-6 | Low | Two `maskEmail` with different privacy rules | `platform/auth/admin.ts:76` (keeps domain; used by `routes/user-search.ts:6`) vs `routes/members.ts:101` (masks domain); ARCHITECTURE §12 vs STATUS.md:77 disagree | Confirmed (code read) | Non-owner site admin sees `j•••@acme-corp.com` in Users, `j•••@•••.com` in workspace members | Owner's email decision applied inconsistently | Use the stricter one in `user-search.ts`; report managed one upstream (do not edit); fix docs | user-search output never shows the domain to a non-owner | S |
| CODE-7 | Low | Dead code and leftovers, some documented as shipped | Never imported: `app/boards/swimlanes.tsx`, `views/table-view.tsx`, `views/timeline.tsx` + `timeline-logic.ts` (only `tests/timeline-logic.test.ts`), `import-export/export-menu.tsx`, `setup-checklist.tsx`; job-board leftovers `src/lib/list-page.ts`, `Base.astro:60`; `src/lib/page-progress.ts` never installed (template v0.10.26 `Base.astro:239-241` installs it); unused tables `card_links`, `time_timers` | Confirmed (import search, `unused-exports.txt`, `git show v0.10.26`) | STATUS.md:28 / HANDOFF:68 say table & timeline views are built; `view-switcher.tsx:10-11` offers neither; no page-loading bar | ~1,000 dead lines; wrong docs; missing template UI | Delete dead files/tests; install or delete page-progress; fix docs; drop tables with HANDOFF §9 migration | Import-graph reachability guard | S |
| CODE-8 | Low | Casts cut the validator→handler contract; 17 router casts | `card-fields.ts:391-401`, `card-detail.ts:1461`, `chat.ts:1568`; `app/chat/chat-screen.tsx:31,83,109,184,217,232` + 5 files | Confirmed (code read) | Mounting `labelWrite`/`optionWrite` without its validator compiles, then 500s or writes unvalidated fields; renaming `/chat` breaks 10 navigations silently | Compiler protection lost on shared writes | Pass validated body as an argument / type the context; `validateSearch` on `/chat` | `tsc` in CI (CODE-1) | S |
| CODE-9 | Low | Flow-run release failure swallowed without a log | `flows/engine.ts:325` | Likely (code trace) | Batch stops early and release fails → reserved runs stay counted, nothing logged | Paying workspace loses flow-run quota silently | Log and retry once | Stub db rejects → log, no throw | S |
| CODE-10 | Low | Lane copy bypasses the position-key length guard | `lane-actions.ts:135` (guard in `lib/position-key.ts:3-18`) | Confirmed by computation (`lane-copy-key-growth.out.txt`: copy #373 → 65-char key vs `VarChar(64)`) | Repeated copies end in a DB length error (500), not the documented fallback | Unlikely; invariant by convention | `keyOrNull(...) ?? end key` | Unit test with long neighbours | S |
| CODE-11 | Low | Permissions test does not pin shipped codenames | `tests/permissions.test.ts:19-41,73`; `permissions.ts:25-73` | Confirmed (4 codenames in no test) | Renaming `site:billing:manage` passes all tests; production roles hold the old name | AGENTS.md rule unenforced | Assert the sorted codename list | That assertion | S |
| CODE-12 | Low | Change-risk hot spots | Route files of 1,400-1,600 lines; `card-bulk.ts:241` 260-line handler; `members-screen.tsx:43` 510 lines; 8 route files import write helpers from other route files | Confirmed (`long-handlers.txt`) | A change in `boards.ts` alters 5 other routes; CODE-4 is the result | Riskier reviews, more copies | Move access/rev/position helpers to a board-core module; split `chat.ts`, `card-detail.ts` | Pure move; existing suites | M |
| CODE-13 | Low | Comments/docs that contradict the code | `public-board.ts:32`; `pages/b/[token].astro:21` vs `backend.ts:22`; ARCHITECTURE §11/§12; STATUS.md:28 | Confirmed (code read) | Next engineer acts on a wrong comment (cache invalidation, headers) | Misleading onboarding docs | Correct the five statements | — | S |
| CODE-14 | Low | Wall-clock assertions in tests | `tests/markdown.test.ts:185-212`; sleeps in `members-owner-king.test.ts:8`, `cache.test.ts:132,229` | Likely flaky (code read) | Loaded machine → red build with no change | False reds weaken the gate | Bound work, not time; fake timers | — | S |

Count: 14 findings — 0 Critical, 1 High, 1 Medium, 12 Low.

## 2. Checked and OK

- Guard order on all 202 parsed route chains (`guard-order.mjs`); 7 deliberate exceptions (public board, public plans, checkout, site, user-search via `withAuthCore`).
- Pages only render: no DB access in `src/pages`; SSR uses `backend()` in process.
- No unsafe raw SQL in `src/`; no `confirm`/`alert`/`prompt`; `style={}` only dnd-kit; hex only in background presets; no second UI kit.
- `workspace_id` in write `where`s: 12 multi-line writes sampled all carry it; others are child tables keyed after the access read.
- Validators build objects field by field; no raw body spreads.
- Client vs server limits: 25 fields compared, all match.
- No fire-and-forget promises on the server (`afterResponse` uses `waitUntil` + logged catch).
- Server error→404 only for `P2025` / `WorkspaceGone`; `b/[token].astro` keeps 404/429/503 apart.
- Jobs: per-page catch logs and the next run retries; handlers throw when the DB is off.
- 1,791 tests, none without assertions, no `.only`/`.skip`/`.todo`; integration suites exist for every critical path named in the brief.
- Time tracking / dependencies: no code references outside schema and migrations.
- Non-drifted duplicates: mention limits, `escapeHtml`, read-only problem text, `resolveAccess` vs `boardAccess` (parity-tested).

## 3. Not checked

- `knip`/`ts-prune`: memory under 15% free (3.4 of 28 GB); light scan used instead.
- `npm run typecheck` not re-run (lead's result reused).
- Integration tests and coverage (lead's run).
- Drift of hand-copied types in `src/app/api.ts` vs server answers.
- Full logic read of `members.ts`, `chat.ts`, `card-bulk.ts`.
- CODE-2's live 429/503 branch (needs a Site Key or a stubbed `getCheckout`).

## 4. System map covered

- Scanners over all `src/server/routes/*.ts` (203 routes): guard order, rev invariant, read-only gating (`readonly-scan.mjs`, flagged writes reviewed by hand).
- Live on :4399: `POST /workspaces`, `POST /workspaces/:id/boards`, `GET /boards/:id`, `/rev`, `/changes`, `POST /lanes/:id/cards`, `PATCH /cards/:id`, `POST /cards/:id/comments`, `PUT|DELETE /comments/:id/reactions`, `PUT /boards/:id/stale-days`, `PATCH /boards/:id/sharing`, `GET /site-api/checkout/:id`, `GET /thanks/?checkout=`.
- Evidence: `guard-order.mjs`, `rev-invariant.mjs`, `rev-repro.mjs` + `.out.txt`, `readonly-scan.mjs`, `unused-exports.mjs` + `.txt`, `assertionless-tests.mjs` + `.txt`, `long-handlers.mjs` + `.txt`, `lane-copy-key-growth.mjs` + `.out.txt`, `thanks-429-as-404.sh.txt` + `.out.txt`, `untested-routes.mjs` + `.txt` (noisy, not used for findings).
