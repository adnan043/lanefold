# Area: Performance, measured (and capacity for 20,000 people at once), audit 2026-12-03 at `5fde51e`

**Where the numbers come from.** Bundle sizes: a production build of `5fde51e` in a scratch copy (gzip -9 per file,
`perf/bundle.mjs`). Lighthouse 12 (installed in scratch, not the project) with headless Chrome against `astro preview`
of that build (workerd, DB `audit_perf`, port 4396), one Chrome at a time. Route timings and **DB statements per
request**: the same preview on a quiet database of my own (`audit_perf`, statement log on for that database only,
markers bracket each request; `perf/timing.mjs`), cross-checked on the shared functional server `:4399` (astro dev,
other reviewers active, so slower and noisier). Load ladder: not run this time (memory), see §8.3.
**None of these are production numbers.** Locally every request opens a new TCP Postgres connection (~45 ms floor) and
the adapter runs a `Promise.all` one statement after another; in production the platform's `db-socket` costs ~3 ms per
query and ~20 ms to open (its own figures, `src/platform/db-socket.ts`), and Cloudflare compresses responses (the local
preview does not, so Lighthouse's transfer sizes and `uses-text-compression` are pessimistic).

Test data (`perf/seed.mjs`, `fixtures-4396.json`, `fixtures-4399.json`): workspace `perf-ws` (plan team), one board of
10 lanes × 50 = **500 cards** (6 labels in bulk, 1–2 assignees, a quarter with due dates, 125 checklists of 4 items),
6 members (`perf-owner`, `perf-m1..m5`), a board chat with **5,000 messages**, 300 notifications for `perf-owner`.

## 1. Findings

| id | severity | title | location | evidence + label | failure scenario | impact | recommended fix | regression test to add | effort | prior id |
|---|---|---|---|---|---|---|---|---|---|---|
| PERF-1 | High | The app cannot carry the 20,000-people-at-once target on HTTP polling: ~9,000 Worker requests/s, ~32,000 billed DB statements/s and ~9,000 new DB sockets/s, more than half of the statements being the session check | `src/app/use-board-sync.ts:81-113` (5 s board poll), `src/app/chat/poll-timing.ts:13-18` + `chat/api.ts:137-148` (3 s pulse), `src/app/notifications/bell.tsx:30-56` (30 s), `src/platform/auth/session.ts:55-64` (2 reads per request, **managed core**) | **Measured** per request (`perf/timing-4396-localhost.json`, `timing-4396-writes.json`): every poll = **3 statements** (`refresh_tokens`, `users`, then one statement of the route's own); board open 10, card detail 14, card add 14, chat send 11, `?after=` 4. **Projected** with `perf/capacity.mjs` → `capacity.out.txt` (assumptions in §8.2). Load ladder **not re-run** this time (memory, `perf/ladder-attempt.txt`); the 2026-11-22 local ladder (§8.3) confirms ~0.42 req/s per person. | 20,000 people signed in with a visible tab, half with a chat open, one action per 30 s: 7,711 polls/s + 667 actions/s + 667 chat fan-out reads/s = **9,044 req/s, 32,332 statements/s (116 M an hour), 56 % of them session checks**. A working-day mix (40 % active, 40 % away, 20 % hidden) is still 3,643 req/s and 11,968 statements/s (43 M an hour). | The owner's bill for billed queries and Worker requests grows linearly with people *online*, not with work done (an idle visible tab still costs ~1,000 statements an hour). Database connection-open rate and query rate become the first hard limit (§8.4). | In order of payoff: (1) the platform realtime of template 0.10.31 (`publish` after each write, `useChannel` on board/chat/bell) and drop the 5 s / 3 s polls to a slow safety net (60 s); (2) until then, one combined poll (`/sync?board=&since=&pulse=`) instead of three timers, adaptive intervals that stretch with the number of viewers, and an ETag/`304` path that answers from a cached `boards.rev` / conversation `last_seq` without auth reads; (3) upstream: cache the refresh-family check (PERF-3 of the first audit). | Integration test counting statements on `GET /boards/:id/changes` with nothing new (≤ 1 once the session check is cached); a k6 level in `tests/load` that asserts requests per person per minute stay under a budget. | L | OPS-5, PERF-3 (continue) |
| PERF-2 | Medium | Opening a board in `/app` on a phone is still slow and over the 250 KB first-load budget: Lighthouse mobile 45, LCP 8.6 s, TBT 593 ms, CLS 0.105 | `src/pages/app/[...path].astro` (host links `App.css`, `prefs.css`, Inter CSS, all render-blocking), `src/app/AppRoot` shell closure, `src/app/boards/board-screen.tsx` | **Confirmed**, measured. `perf/bundle-report.json`: `/app` static JS closure **42 files, 554 KB raw / 181.9 KB gz** (`client` react-dom 63.3, `table` 28.1, `en` catalogue 26.8, `shared` 15.9, `AppRoot` 8.6…); `board-screen` adds **48.9 KB gz** (8 files); host CSS 3 files **23.0 KB gz**; board-screen injects 11 more stylesheets at run time, **12.0 KB gz**; HTML 5.3 KB gz → **≈ 271 KB gz** before the 47 KB font. `perf/lighthouse/app-board-mobile.json`: Perf **45**, FCP 4.75 s, LCP **8.57 s**, TBT 593 ms, CLS **0.105**, 89 requests; desktop 88 (LCP 1.9 s). First audit: 46 / LCP 9.28 s / TBT 516 / CLS 0.105. | A member opens `/app/b/<id>/` on a mid-range phone on 4G: ~8.6 s to the largest paint; the layout shifts by 0.105 when lanes arrive. | The core screen breaks SPEC §13's own budget and the CLS < 0.1 target; the first-audit fix (CSS split, skeleton) did not move the Lighthouse numbers. | Load the English catalogue only for `en` users *and* lazily (it is in the static shell), find why `table.*.js` (28 KB gz TanStack Table) is in the shell (board view does not need it), make `App.css`/`prefs.css` the only blocking CSS and inline the critical part, reserve the lane strip height in the skeleton to remove the 0.105 shift. | A bundle-budget check (`perf/bundle.mjs` logic) in `npm run check`: shell + board closure + CSS ≤ 250 KB gz; a Lighthouse CI assertion CLS < 0.1 on `/app/b/:id`. | M | PERF-1 (still open) |
| PERF-3 | Low | A production build run locally (`astro preview`) times out every card move: the move awaits the read-only check inside the board-lock transaction | `src/server/routes/boards.ts:1255-1279` (`readOnly` started on `db`, awaited inside `writeTx` after `SELECT … FOR UPDATE`); local adapter `src/platform/db.ts:35` (`max: 1`) | **Confirmed** on my preview (`perf/timing-4396-localhost.err`, `timing-4396-writes.err`): `WRITE card move` **503** after **10,089 ms** median, log `503 busy: prisma P2028`; `pg_stat_activity` showed the transaction `idle in transaction` after `SELECT rev FROM boards … FOR UPDATE` for 9 s. On astro dev (`:4399`) the same move is 141 ms because the dev cache stub answers before the transaction starts. Production uses a separate socket for transactions (`db-socket.ts` header), so it does not deadlock there; it does hold the board row lock for the entitlement read on a Site Cache miss (up to the cache's 1 s budget plus a DB read). | A developer runs `npm run build && npm run preview` against the local DB and drags a card: spinner, then "Many changes are arriving at once" after 10 s. Locally load-testing the production bundle shows 100 % failed moves. | Local only for the timeout; in production every move on a cache miss holds the board lock longer than needed (serializes the board's other writes). | Await `readOnly` *before* `writeTx` (it is already started in parallel with `cardFor`), or read it with `tx` inside; keep the lock window to the statements that need it. | Integration: a move with a cold settings cache completes in < 1 s with `PrismaPg({max: 1})`. | S | — |

Count: 3 (1 High, 1 Medium, 1 Low). Capacity limits that are job or email quotas are in ops.md (OPS-4, OPS-6).

## 2. Prior findings re-checked

- PERF-1 (board over budget, render-blocking CSS) → **still open** (PERF-2 above): CSS 44.5 → 23.0 KB gz held, JS shell unchanged (181.9 KB gz), Lighthouse mobile unchanged (45 vs 46).
- PERF-2 (board-screen and card-panel chunk budgets) → **held**: board-screen closure 48.9 KB gz (< 50), card-panel 44.6 KB gz.
- PERF-3 (3 statements per poll, managed core) → **still open upstream**, re-measured: `/changes` (nothing new), `/chat/pulse`, `/notifications/unread-count`, `/rev`, `/me` = 3 statements each, two of them `refresh_tokens` + `users` (`timing-4396-localhost.json` `sql`). Folded into PERF-1's capacity numbers.
- PERF-4 (board poll ignores input idleness) → **held** by code: `idleBaseMs(idlePolls, inputIdleMs)` → 30 s after 5 min and 60 s after 15 min without input (`use-board-sync.ts:89-92,113`).
- PERF-5 (`/pricing/` SSR no-store) → **held**: `dist/client/pricing/index.html` is prerendered; served `public, max-age=0, must-revalidate` + ETag (`perf/headers-preview.txt`); plans come from `/site-api/billing/public-plans` (`public, max-age=60`, no visitor read); Lighthouse pricing 98 / 100.

## 3. Bundle table (gzip -9, production build of `5fde51e`)

| Page | HTML raw / gz | JS files | JS raw | **JS gz** | CSS files | CSS gz | Font preloaded |
|---|---|---|---|---|---|---|---|
| `/` | 43.8 / 8.9 KB | 8 | 34.7 KB | **13.3 KB** | 2 | 14.2 KB | Inter latin 47.1 KB |
| `/features/` | 73.2 / 13.4 KB | 8 | 34.7 KB | 13.3 KB | 3 | 16.9 KB | 47.1 KB |
| `/pricing/` (prerendered now) | 24.2 / 5.3 KB | 10 | 41.2 KB | 16.0 KB | 2 | 10.5 KB | 47.1 KB |
| `/blog/` | 9.6 / 3.4 KB | 8 | 34.7 KB | 13.3 KB | 1 | 8.1 KB | 47.1 KB |
| `/account/login/` | 16.0 / 4.7 KB | 13 | 49.3 KB | 19.8 KB | 2 | 10.5 KB | 47.1 KB |
| **`/app/b/:id` host (signed in)** | 16.2 / 5.3 KB | 42 | 554 KB | **181.9 KB** | 3 | **23.0 KB** | 47.1 KB |
| + `board-screen` closure | | +8 | | **+48.9 KB** | +11 at run time | +12.0 KB | → **≈ 271 KB gz** (budget 250) |

Largest lazy chunks on top of the `/app` shell (KB gz, own / with closure): board-screen 38.4 / 48.9, card-panel
26.2 / 44.6, chat-screen 3.7 / 30.3, conversation-view 17.6 / 26.6, virtual-table 10.0, move-target 1.1 / 7.2,
board-list 3.0 / 6.8. `i18n-cjk.css` (83 KB gz) is referenced by the shell but loads only for CJK locales.
What ships to every public page: 8 JS files, 13.3 KB gz (ClientRouter, prefetch, Base script, browser helpers), Base
CSS 8.1 KB gz and the Inter latin preload. No app code leaks into public pages.

## 4. Lighthouse (12.x, headless Chrome, own preview; mobile = simulated Moto G / slow 4G; desktop = `--preset=desktop`)

| Page | Perf m / d | A11y | BP | SEO | LCP mobile | TBT mobile | CLS | Requests | Render-blocking |
|---|---|---|---|---|---|---|---|---|---|
| `/` | **97** / 100 | 100 | 100 | 100 | 2.37 s | 0 | 0 | 25 | Base.css, home.css |
| `/features/` | **96** / 100 | 100 | 100 | 100 | 2.43 s | 0 | 0 | 18 | Base, features, home css |
| `/pricing/` | 98 / 100 | 100 | 100 | 100 | 2.14 s | 0 | 0 | 20 | Base, pricing css |
| `/blog/` | 99 / 100 | 100 | 100 | 100 | 1.75 s | 0 | 0 | 17 | Base.css |
| `/b/<token>/` (500 cards) | **95** / 100 | 100 | 100 | 66 (noindex by design) | 2.58 s | 22 ms | 0 | 15 | Inter css |
| `/app/b/:id/` (signed in) | **45** / 88 | 100 | 100 | 54–58 (noindex) | **8.57 s** | **593 ms** | **0.105** | 89 | App, prefs, Inter css |

Raw reports: `perf/lighthouse/*.json`, summary `perf/lighthouse-summary.json`. All public pages meet the 95 floor
(features and the public board are right on it); `uses-text-compression` fails only because the local preview does not
compress.

## 5. Route timing (own preview, local Postgres, N = 9 after a warm-up; and `:4399` cross-check)

| Route | Status | Size | Median ms | p95 ms | DB statements | `:4399` median / p95 |
|---|---|---|---|---|---|---|
| `GET /boards/:id` (board open, 500 cards, 15 per lane shown) | 200 | 80.3 KB | 141 | 322 | 10 | 265 / 478 |
| `GET /boards/:id/rev` | 200 | 30 B | 95 | 146 | 3 | 192 / 361 |
| **poll** `GET /boards/:id/changes` (nothing new) | 200 | 292 B | 69 | 90 | **3** | 197 / 372 |
| `GET /boards/:id/changes?since=rev-50` | 200 | 13.6 KB | 78 | 162 | 9 | 228 / 420 |
| `GET /lanes/:id/cards` (load more) | 200 | 15.9 KB | 115 | 151 | 7 | 176 / 219 |
| `GET /cards/:id/detail` | 200 | 1.0 KB | 85 | 132 | 14 | 294 / 413 |
| **poll** `GET /chat/pulse` | 200 | 221 B | 60 | 96 | **3** | 336 / 8,977 (one outlier during the host OOM) |
| `GET /conversations/:id/messages` (newest, 5,000 in chat) | 200 | 18.3 KB | 92 | 179 | 6 | 163 / 173 |
| … `?before=` (older page) | 200 | 18.3 KB | 100 | 153 | 6 | 135 / 149 |
| … `?after=` (nothing new: the fan-out read) | 200 | 138 B | 64 | 205 | 4 | 116 / 156 |
| `GET /workspaces/:id/conversations` | 200 | 249 B | 65 | 142 | 6 | 141 / 184 |
| `GET /my-day` | 200 | 36.1 KB | 54 | 102 | 3 | 126 / 167 |
| `GET /workspaces/:id/search?q=perf` | 200 | 4.0 KB | 79 | 195 | 8 | 153 / 212 |
| … `?q=zzzz` (no hit) | 200 | 54 B | 64 | 81 | 8 | 205 / 526 |
| `GET /notifications` | 200 | 3.8 KB | 64 | 102 | 3 | 162 / 327 |
| **poll** `GET /notifications/unread-count` | 200 | 24 B | 64 | 72 | **3** | 187 / 392 |
| `GET /workspaces/:id/boards` | 200 | 206 B | 49 | 85 | 4 | 189 / 349 |
| `GET /me` | 200 | 394 B | 53 | 82 | 3 | 175 / 286 |
| **write** `POST /lanes/:id/cards` (card add) | 201 | 319 B | 96 | 199 | 14 (incl. after-response) | 212 / 249 |
| **write** `POST /cards/:id/move` | 503 locally (PERF-3) | | 10,089 | 10,117 | 6 before the timeout | 141 / 303 (200) |
| **write** `POST /conversations/:id/messages` | 201 | 346 B | 80 | 290 | 11 | 429 (send limit hit by seeded history) |
| `GET /boards/:id/export.json` (500 cards) | 200 | 204 KB, streamed | 170 | 297 | 29 | 399 / 508 |
| `GET /account/export` | 200 then 429 | 228 KB | 194 | | | rate limited after 1 (`perf/account-export-timing.out.txt`) |

Every read is within ~90 ms of the `/me` floor locally, and none goes over 5 sequential round trips by code trace;
statement counts equal round trips locally because the local adapter serializes. The 500-card board answers 80 KB
(15 cards per lane, then load more), under the 200 KB cap.

## 6. Caching

| What | Cache-Control | OK? |
|---|---|---|
| Hashed `/_astro/*`, `/fonts/*` | `public, max-age=31536000, immutable` | yes |
| `/logo.svg`, `/favicon.svg`, `/icons/*` | `public, max-age=86400, stale-while-revalidate=604800` | yes |
| Prerendered HTML (`/`, `/features/`, `/pricing/`, `/blog/`, `/privacy/`, `/account/*`), `robots.txt`, `rss.xml` | `public, max-age=0, must-revalidate` + ETag | yes |
| `/images/og-lanefold.png` | `public, max-age=0, must-revalidate` | works; could be a day (no defect) |
| `/sitemap.xml` | `public, max-age=3600` | yes |
| SSR `/app/*`, `/dashboard/*` | `private, no-store` | yes |
| `/b/<token>/` | `private, no-cache` | yes |
| `/site-api/me`, `/health` | `private, no-store` / `no-store` | yes |
| `/site-api/billing/public-plans` | `public, max-age=60` (reads no visitor) | yes |

Server cache (`cache.getOrSet`): `pricing:plans:v3` 24 h and `billing:plans:v3` 24 h (cleared by `PATCH
/billing/plans/:plan`, `billing.ts:361-362`), `app:settings` 1 h (cleared by the settings save, `billing.ts:334`), public
board content keyed by `rev` (`pubboard:<id>:<rev>`, cleared on share change). Every write path clears its key; nothing
caches sessions, permissions or money decisions. The hot polls use no cache at all (PERF-1).

Images and fonts: Inter variable latin (47 KB woff2) preloaded on every page; the build optimises the home page's
images (14 webp files of ~1 KB, `baseline/build.log`). Lighthouse found no image or font opportunity on the public pages.

## 7. Polling (read in code; the first audit's headless proof of hidden-tab and idle behaviour still matches the code)

| Poll | Active, visible | Idle | Hidden |
|---|---|---|---|
| Board `/changes` | 5 s + 0–1 s jitter | 10 s after 12 unchanged polls, 15 s after 40; 30 s after 5 min without input, 60 s after 15 min | none |
| Chat pulse (chat open) | 3 s + 0–0.5 s | 12 s after 1 min, 30 s after 5, 60 s after 15 | none |
| Chat pulse (badge only) | 30 s | 60 s after 15 min | none |
| Bell | 30 s | doubles from 2 min idle up to 5 min | none |
| Chat window refresh | 20 s / 60 s / 3 min | | none |

Cost per person, measured statements × these intervals: active with chat open ≈ 0.52 req/s ≈ 1.6 statements/s
(≈ 5,600 an hour); active board only ≈ 0.25 req/s; away > 15 min ≈ 0.037 req/s; hidden 0.

## 8. Capacity: 20,000 people at once

Every number below is labelled **measured** (on this machine) or **projected** (arithmetic on measured inputs and
named assumptions). Nothing was run against a non-local address.

### 8.1 Measured cost per request (own copy, own DB, local; `perf/timing-4396-*.json`)

| Request | DB statements | of which session check | Response | Local median |
|---|---|---|---|---|
| Board poll `GET /boards/:id/changes` (nothing new) | 3 | 2 | 292 B | 69 ms |
| Chat pulse `GET /chat/pulse` | 3 | 2 | 221 B | 60 ms |
| Bell `GET /notifications/unread-count` | 3 | 2 | 24 B | 64 ms |
| Chat fan-out `GET /conversations/:id/messages?after=` | 4 | 2 | 138 B + new rows | 64 ms |
| Board open `GET /boards/:id` (500 cards) | 10 | 2 | 80 KB | 141 ms |
| Card add `POST /lanes/:id/cards` | 14 (incl. after-response work) | 2 | 319 B | 96 ms |
| Card move `POST /cards/:id/move` (astro dev, because of PERF-3; `timing-4396-dev-move.json`) | 10 | 2 | 39 B | 116 ms |
| Chat send `POST /conversations/:id/messages` | 11 | 2 | 346 B | 80 ms |

Worker CPU per request could not be measured (the workerd clock only moves on I/O; local wall time is dominated by the
~45 ms TCP connect to Postgres).

### 8.2 Projection to 20,000 people at once (`perf/capacity.mjs` → `perf/capacity.out.txt`)

Assumptions: one browser tab per person; workspaces of ≤ 100 members, a board shared by ~10–30 people; poll intervals
exactly as in the code (§7); "active" = input within the last minute; chat open for half the active people; one action
per 30 s (A) or 60 s (B) per active person (70 % reads, 20 % card writes, 10 % chat sends); each chat message fetched
by ~10 people with that chat open; statement counts from 8.1; production costs from the platform's own figures
(~3 ms a query, ~20 ms to open a DB socket, one socket per request).

| Scenario (20,000 people) | Worker req/s | Billed DB statements/s | of which session checks | DB sockets opened/s | Concurrent DB sockets (Little's law) |
|---|---|---|---|---|---|
| A. all active, half chat, an action every 30 s | **9,044** (32.6 M/h) | **32,332** (116 M/h) | 18,088/s (56 %) | 9,044 | ~240 |
| B. working day: 40 % active, 40 % away, 20 % hidden | 3,643 (13.1 M/h) | 11,968 (43 M/h) | 7,285/s (61 %) | 3,643 | ~96 |
| C. the k6 rhythm (an action every 3–10 s) | 13,864 | 65,593 | 27,729/s (42 %) | 13,864 | ~390 |

Per person: 0.45 req/s and 1.6 statements/s (A); 0.18 and 0.6 (B). All **projected**.

Hot rows (code + measured lock path): a card write takes `SELECT rev FROM boards … FOR UPDATE` for its transaction
(5–8 statements, ≈ 20–40 ms in production): roughly 25–50 writes/s per board before writes queue (503 `busy` after
Prisma's 10 s). A 100-person board with everyone writing every 30 s is ~3.3 writes/s. Chat sends serialize per sender
(advisory lock `4002, user`) and per conversation (`last_seq`): a 500-person channel at one message per person per 10
minutes is < 1 write/s. Hot rows are not the first limit at this target (projected).

Per-IP rate limits (managed core `rate-limit.ts`): sign-up 5/IP/hour counting all attempts, verify 20, reset 10, login
50 failures per IP per 15 min; the site's own limits are per user (chat 20/min, 300/h). An office behind one NAT cannot
onboard more than 5 people an hour (ops.md OPS-6); signed-in traffic is otherwise per user.

Job and email quotas (ops.md OPS-4): notification emails ≤ 200 people/hour site-wide; morning digest emails ≈ 100–250 an
hour (sequential, 48 s per hourly run); stale-card reminders ≤ 500 cards a day; job sends 10/min by default, 50 at most
(invites, access approvals, bulk flows, notify retries). The 10 schedules cost a fixed ~23,000 runs a month
(due-reminders alone 8,640) whatever the user count; whether that fits the plan's monthly runs is for the owner to check.

### 8.3 Local k6 ladder

**Not run this time** (`perf/ladder-attempt.txt`): k6 2.4.0 was installed and 200 test accounts seeded on my own copy,
but the lead's rule (start a level only with ≥ 5 GB available, stop under 3 GB) was never met between 13:04 and 13:45
with my server up (1.4–3.6 GB available; my astro dev server alone held ~2.9 GB). Stopped before level 1. The most
recent local ladder is from **2026-11-22** (`tests/load/results/summary.md`, same `app-user.js`, astro dev, one workerd,
this machine), quoted here as **measured then, not re-measured**:

| Level | VUs | Req/s | HTTP p95 | Chat delivery p95 | Board sync p95 | Data issues | Status |
|---|---|---|---|---|---|---|---|
| spread-10 | 10 | 5.5 | 210 ms | 3.44 s | 5.05 s | none | PASS |
| spread-25 | 25 | 11.7 | 368 ms | 3.77 s | 4.91 s | none | PASS |
| spread-50 | 50 | 21.2 | 1.22 s | 6.13 s | 6.95 s | none | FAIL (targets) |
| spread-100 | 100 | 17.5 | 3.43 s | 12.17 s | 12.74 s | none | STOP (p95 > 3 s) |
| hot-25 | 25 | 14.0 | 516 ms | 4.07 s | 5.40 s | none | FAIL (targets) |
| hot-100 | 100 | 16.4 | 3.09 s | 9.94 s | 11.49 s | none | ABORTED (machine memory) |

Reading: one local workerd process plateaus at ~21 req/s (≈ 50 people at the k6 rhythm, 0.42 req/s each, close to the
0.69 req/s projected for scenario C). That is this laptop's dev server, not Cloudflare (which runs many isolates), but
it confirms the per-person request rate the projection uses, and that correctness held (no lost or duplicated
messages, no position or counter drift) even past saturation.

### 8.4 What breaks first, and at roughly how many people

1. **Email features, at ~1,000–3,000 opted-in people** (OPS-4, code-trace ceilings): "immediate" emails and digests
   arrive hours late or not at all. Cheap to fix.
2. **Team onboarding from one office, at the 6th sign-up per hour per IP** (OPS-6, managed core).
3. **The database: connection opens and billed statements**, from a few thousand people online upward: at 20,000 the
   app opens ~3,600–9,000 DB sockets a second and runs 12,000–32,000 statements a second (43–116 M an hour), more than
   half of them the session check. Whether the platform's Prisma Postgres accepts that rate is unknown (ask EzyStudio);
   the bill grows with people online, not with work done. This is the real ceiling for the 20,000 target and polling
   is its cause (PERF-1).
4. The Worker scales horizontally on Cloudflare; CPU per request is small (JWT verify, JSON) but unmeasured.

What would have to change, in order: the platform realtime (template 0.10.31: one socket per page, `publish` after each
write) replacing the 5 s board poll, 3 s chat pulse and 30 s bell, keeping a 60 s safety poll (projected steady cost
~0.03 req/s per person, ~600 req/s for 20,000, against the realtime plan's own connection limit, which `npm run platform
-- realtime` shows after the upgrade); until then one combined poll and longer intervals on boards with many viewers;
the session check cached upstream (1 statement per poll instead of 3); batched email sending (OPS-4); the OPS-6 rate
limit upstream.

### 8.5 What a real 20,000-person test needs

- **Where from:** not this laptop and not the editor sandbox (`tests/load/README.md`). k6 on dedicated load generators
  (k6 Cloud, or several cloud VMs of a few thousand VUs each) near the site's region; each VU its own test account
  (sign-in is rate limited: seed accounts by SQL on a **staging copy**, as `tests/load/seed.mjs` does locally).
- **Against what:** a staging copy of the site with its own database, never the live site with real data; `BASE_URL`
  set explicitly and `CONFIRM_LIVE=yes` only with written approval.
- **The platform's permission and limits:** its load-test policy, Worker request limits, Prisma Postgres connection and
  query limits, job and email quotas, and whether billed queries during a test are charged are **not in the repo**: the
  owner must ask EzyStudio before any run.
- **The owner's approval** of time, size (ramp 1k → 5k → 10k → 20k, 10-minute holds), stop conditions (p95 > 3 s or
  errors > 5 %) and expected cost (8.2: one hour of scenario A ≈ 33 M requests and 116 M statements).
- **What to measure there:** p95/p99 per endpoint, board sync and chat delivery latency (already in `app-user.js`), DB
  connections and CPU from the platform's dashboards, error codes (`busy`, `site_database_unavailable`), and the bill.

## 9. Checked and OK

- Public pages: 13.3–19.8 KB gz JS, Lighthouse mobile 95–99, desktop 100, CLS 0, TBT 0 (`perf/lighthouse-summary.json`).
- No N+1 in the timed routes: statement counts are flat with data size (board open 10 statements for 500 cards; messages pages 6 with 5,000 messages; search 8).
- Keyset paging holds with a long history: the older-messages page costs the same as the newest.
- Export streams 500 cards (204 KB) in ~170 ms; account export is bounded and rate limited.
- Hidden tabs and idle people poll nothing / slowly (code; PERF-4 fix held).
- Caching headers and server-cache invalidation (§6).
- Board row lock (`boards.rev`) is the only per-board hot row; chat sends serialize per sender (advisory lock `4002,user`) and per conversation `last_seq`, not site-wide.

## 10. Not checked

- Production CPU per request, Prisma Postgres latency and connection limits, the platform's Worker request limits and its load-test policy: not in the repo. The owner must ask EzyStudio (see §8.5).
- INP of drag and drop on a 500-card board (needs a scripted interaction trace).
- Lighthouse with compression on (needs a compressing proxy or the live site).
- Card-move statement count on the production build (PERF-3 blocks it locally); taken from the dev server instead (`timing-4396-dev-move.json`).
- The local k6 ladder: not run, the ≥ 5 GB free-memory window never came (`perf/ladder-attempt.txt`); §8.3 quotes the 2026-11-22 run, not re-measured.

## 11. System map covered

Public: `/`, `/features/`, `/pricing/`, `/blog/`, `/privacy/`, `/account/login/`, `/account/unsubscribe/`, `/b/<token>/`,
`/sitemap.xml`, `/robots.txt`, `/rss.xml`, static assets. App: `/app/b/:id/`, `/dashboard/`. API: `GET /boards/:id`,
`/rev`, `/changes`, `/lanes/:id/cards`, `/cards/:id/detail`, `/chat/pulse`, `/conversations/:id/messages`
(newest/before/after), `/workspaces/:id/conversations`, `/my-day`, `/workspaces/:id/search`, `/notifications`,
`/notifications/unread-count`, `/workspaces/:id/boards`, `/me`, `/boards/:id/export.json`, `/account/export`,
`/billing/public-plans`, `/health`; writes `POST /lanes/:id/cards`, `POST /cards/:id/move`, `POST
/conversations/:id/messages`, `PATCH /cards/:id`, `PUT /cards/:id/members/:userId`, `POST /cards/:id/archive` (ladder).
Tables on the hot path: `refresh_tokens`, `users`, `boards` (rev), `cards`, `lanes`, `messages`, `conversations`,
`notifications`.
