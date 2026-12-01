# Area: Performance (measured)

Auditor: performance engineer. Commit `ba62768`. Date 2026-11-30.

**Where the numbers come from.** Bundle sizes come from the production build at `$S/repo/dist`, gzip level 9 per file. Lighthouse 12.x was installed in a scratch folder, not the project, and run with headless Chrome against `astro preview`. That is the production build on workerd, on `:4396`, using DB `audit_live`. Route timings and DB statement counts are from the same preview server. **None of these are production numbers.** The preview does not compress responses, so Lighthouse's simulated mobile run is pessimistic about transfer size. Its `uses-text-compression` failure is local only, because Cloudflare compresses in production. Each local request also opens a new TCP Postgres connection through `adapter-pg`, so every route has a floor of about 45 ms, `/me` included. In production the managed `db-socket` costs about 3 ms per query.

Evidence is in `docs/audit/evidence/perf/`:
- `bundle.mjs`: walks the import graph, writes `bundle-report.json`.
- `html/`: the host and page HTML that was analysed.
- `run-lighthouse.sh.txt`, `lh-summary.mjs`, `lighthouse/*.json`, `lighthouse-summary.json`.
- `seed.mjs` and `fixtures.json`: the test board.
- `timing.mjs` and `timing-preview-4396.json`.
- `polling.mjs`, `polling-board.json`, `polling-chat.json`.
- `headers-preview.txt`.

**Test data.** Workspace `perf-ws` holds one board: 10 lanes × 100 cards. The cards carry 6 labels in bulk and 1–2 assignees each. A quarter have due dates, and 250 have a checklist of 4 items. The workspace has 6 members (`perf-owner`, `perf-m1..m5`). The board chat holds 2,000 messages and `perf-owner` has 300 notifications. Cards, labels, members and checklists went in through the API. Messages and notifications were inserted with SQL in the same columns the routes write, because the API's send limits are 20 per minute and 300 per hour.

## Findings

| id | severity | title | location | evidence + label | failure scenario | impact | recommended fix | regression test to add | effort |
|---|---|---|---|---|---|---|---|---|---|
| PERF-1 | Medium | Opening a board in `/app` is over the SPEC §13 first-load budget of 250 KB gzipped, and the host page blocks first paint on the CSS of every lazy screen | `src/pages/app/[...path].astro` (host page); `src/app/boards/board-screen.tsx`; build output `dist/client/_astro` | **Confirmed**, measured. `bundle-report.json` and `lighthouse/app-board-*.json`. The shell's static JS is 39 files, 561 KB raw / **184 KB gz**: react-dom `client.*.js` 65 KB, `table.*.js` 28.7 KB, the English catalogue `en.*.js` 26.6 KB, `shared.*.js` 16 KB. Opening a board adds the `board-screen` closure, **52 KB gz**. The host page links **7 render-blocking stylesheets**, 226 KB raw / **44.5 KB gz**. These include `board-screen.css`, `card-panel.css`, `conversation-view.css`, `settings.css` and `prefs.css`, so the CSS of lazy screens is hoisted into every `/app` page. The HTML is about 7 KB gz. | A signed-in user opens `/app/b/9/` on a phone. The page loads ≈ 184 + 52 JS + 44.5 CSS + 7 HTML ≈ **288 KB gz** before the Inter font (48 KB) and before idle prewarms. Lighthouse made **54 script requests** and 77 requests in total. Mobile scored Performance **46**: FCP 5.2 s, LCP **9.3 s**, TBT 516 ms, CLS **0.105**. Desktop scored 87 (LCP 2.0 s). | The core screen is slow on mid-range phones, and it breaks the project's own budget and the CLS < 0.1 target. All 7 stylesheets block first paint on every `/app` route, including `/app/` and `/app/chat`. | Import screen CSS inside the lazy screen modules so it is emitted per chunk, not hoisted into the host. Alternatively, move the board, card-panel and chat CSS into a non-blocking `<link rel=preload as=style onload>` pattern that the CSP allows. Load the UI catalogue for the active locale only: `en` is static now, while the other 21 locales are already lazy. Check why `table.*.js` (28.7 KB) is in the shell. Reserve space for board lanes to fix the CLS. | A CI script, essentially `bundle.mjs`, that fails when the `/app` static closure plus the `board-screen` closure plus host CSS is over 250 KB gz. A Lighthouse CI assertion that CLS < 0.1 on `/app/b/:id`. | M |
| PERF-2 | Low | The board screen chunk is over the 50 KB per-screen budget, and the card panel is close to it | `src/app/boards/board-screen.tsx`, `src/app/cards/card-panel*` | **Confirmed**, `bundle-report.json` `lazyFromBase`. `board-screen.*.js` is 133 KB raw / **39.4 KB gz** on its own. Its closure on top of the shell is **52.0 KB gz** (7 files). `card-panel` is 27.6 KB gz on its own and **45.9 KB gz** with its closure. | The first board open downloads 52 KB gz of screen code, and opening the first card downloads another 46 KB gz. | The SPEC §13 budget is broken, and parsing on low-end phones adds to the TBT above. | Split the board views and the bulk bar out of `board-screen`: views are already lazy, so look at the bulk actions, filters bar and lane menus. Lazy-load rarely used card-panel sections such as recurrence, custom fields and the activity log. | The same size check in CI, per screen chunk. | M |
| PERF-3 | Medium | Every poll costs 3 billed DB queries, not the "one tiny query" SPEC §8 asks for | `src/platform/auth/session.ts:55-62` (`getViewer`: `users` plus `refresh_tokens` lookup on every request; **managed core — report upstream, do not edit**); `src/server/routes/boards.ts:941` `/rev`, `:951` `/changes`; `chat.ts:822` `/chat/pulse`; `notifications.ts:206` | **Confirmed**, statement count from the Postgres log with `log_min_duration_statement=0`, minimum of 3 runs (`timing-preview-4396.json`). `/boards/:id/rev` = 3, `/changes` with nothing new = 3, `/chat/pulse` = 3, `/notifications/unread-count` = 3. The extra two are `SELECT … FROM refresh_tokens WHERE family_id…` and `SELECT … FROM users WHERE id…`. They run in one `Promise.all`, so it is one round trip, but they are 2 billed operations. | One active viewer with board chat open makes about 2,000 polls an hour, which is about 6,000 billed queries an hour. Of those, about 4,000 are only the session check. With 100 viewers that is about **580k queries an hour**, about 390k of them session checks. See the polling table. | The owner's bill for billed DB queries grows 3× with every poll. This is the dominant cost of the app at 100 users. | Upstream, in the managed core: cache the "family still live" check for a short TTL, for example 30–60 s per `sid` in the Site Cache, with `del` on revoke. Or let `withViewer` trust the 10-minute access JWT for GET polls and check the family only on refresh. Locally, until then: the poll routes could answer from a single joined query, but the auth reads live in the managed core. | An integration test that counts queries on `GET /boards/:id/changes` with nothing new, using a Prisma `$on('query')` counter, and asserts ≤ 2. | M (upstream) |
| PERF-4 | Low | The board poll never slows down for a person who is away; only an unchanged board slows it | `src/app/use-board-sync.ts:81-84,95-100` | **Confirmed**: code, plus a headless run (`polling-board.json`). Moving the mouse every 5 s gave 11 `/changes` per minute. After 12 unchanged polls it was about 6 per minute (10 s). `idleBaseMs` depends only on unchanged polls, not on input. The chat pulse and the bell both use input idleness: 60 s and 5 min respectively. | A team keeps a wall screen or a second monitor showing a busy board. Others keep moving cards, so `idle` resets to 0. Every such tab polls every ~5.5 s around the clock, about 655 requests and ~2,000 queries an hour each, even with nobody at it. | Wasted Worker requests and billed queries. Small per tab, but it never stops while the tab is visible. | Add input idleness, like `pulseDelayMs`: for example 30 s after 5 min with no input and 60 s after 15 min. Wake at once on input. | A unit test of the new `idleBaseMs(idlePolls, idleMs)`. | S |
| PERF-5 | Low | `/pricing/` is rendered on the server and `private, no-store` on every visit, though it is the same for everyone apart from the header | `src/pages/pricing.astro:14-17` | **Confirmed**. `headers-preview.txt`: `cache-control: private, no-store`. Lighthouse TTFB was 155 ms on desktop and 63 ms on mobile. The first request locally took 337 ms, against 5–20 ms for the prerendered pages. | Every pricing view, including bots and the hover prefetch, is a Worker request plus `pageContext` and the plan reads. | It is a top marketing page. It is slower than the static pages and costs a request each time, though the score is still 98–100. | Prerender it, and fill the plan limits and prices from a small cached JSON route, like the list-page pattern in `performance.md`. Fill the signed-in header in the browser, as other static pages already do. | A build check that `/pricing/index.html` exists in `dist/client`. | S |

## Bundle table (gzip -9, production build)

| Page | HTML gz | JS files | JS raw | **JS gz** | CSS files | CSS gz | Font preloaded |
|---|---|---|---|---|---|---|---|
| `/` | 9.1 KB | 8 | 34 KB | **13.2 KB** | 2 | 14.5 KB | Inter latin 48 KB |
| `/features/` | 13.8 KB | 8 | 34 KB | 13.2 KB | 3 | 17.3 KB | 48 KB |
| `/pricing/` (SSR) | 4.1 KB | 8 | 34 KB | 13.2 KB | 2 | 10.7 KB | 48 KB |
| `/blog/`, post, `/about/` | 3.4–4.6 KB | 8 | 34 KB | 13.2 KB | 1 | 8.3 KB | 48 KB |
| `/account/login/` | 5.1 KB | 13 | 49 KB | 19.8 KB | 2 | 10.7 KB | 48 KB |
| `/b/<token>/` (SSR, 150 cards) | 6.2 KB (138 KB raw) | 8 | 39 KB | 13.2 KB | 1 | 8.2 KB | 48 KB |
| **`/app` shell** (static closure) | 7.1 KB | 39 | 561 KB | **184 KB** | 7 | **44.5 KB** | 48 KB |
| `/app/b/:id`: shell + board-screen | | 46 | | **236 KB** | 7 | 44.5 KB | → **≈ 288 KB** without the font (budget 250) |
| `/dashboard` shell | 2.6 KB | 18 | 410 KB | 134 KB | 2 | 20.7 KB | 48 KB |

What ships to every public page: `ClientRouter` 4.8 KB, `checkout-session` 2.7 KB, `Base` script 2.4 KB, prefetch 1.1 KB, `browser` 1.1 KB, `draft-store` 0.7 KB and `idempotency` 0.4 KB, all gz. Also `Base.css` 8.3 KB gz and the Inter latin woff2 preload, 48 KB. The header's `data-astro-prefetch="viewport"` also prefetches `/features/`, 75 KB raw HTML, on the home page.

Largest lazy chunks, as added on top of the shell (KB gz):

| Chunk | Own | With closure |
|---|---|---|
| board-screen | 39.4 | 52.0 |
| card-panel | 27.6 | 45.9 |
| chat-screen | 3.8 | 30.9 (includes `conversation-view`, 17.9 own) |
| virtual-table | 10.2 | 10.2 |
| board-settings (prewarmed on idle) | 8.9 | |

Locale catalogues are lazy at 27–35 KB gz each (`ru`, `hi`, `bn`…). `i18n-cjk.css` is 85 KB gz and loads only for CJK locales. Locale fonts are in `public/fonts`. No dnd-kit, markdown library, stripe-js, video player or emoji dataset was found in the `/app` static closure. The only heavy third-party code is react-dom in `client.*.js` and TanStack in `table`/`useBaseQuery`.

## Lighthouse table (Lighthouse 12, headless Chrome, preview `:4396`; mobile = default simulated Moto G / slow 4G, desktop = `--preset=desktop`)

| Page | Perf m / d | A11y m / d | BP | SEO | LCP mobile | TBT mobile | CLS mobile | Requests | Render-blocking |
|---|---|---|---|---|---|---|---|---|---|
| `/` | **97** / 100 | 100 / 100 | 100 | 100 | 2.28 s | 0 | 0 | 21 | Base.css, home.css |
| `/features/` | **95** / 100 | 100 | 100 | 100 | 2.58 s | 0 | 0 | 17 | 3 css |
| `/pricing/` | 98 / 100 | 100 | 100 | 100 | 2.14 s | 0 | 0 | 15 | 2 css |
| `/blog/` | 99 / 100 | 100 | 100 | 100 | 1.68 s | 0 | 0 | 16 | Base.css |
| post `/blog/why-we-built-lanefold/` | 100 / 100 | 100 | 100 | 100 | 1.75 s | 0 | 0 | 16 | Base.css |
| `/b/<token>/` | **95** / 100 | 100 | 100 | 66 (noindex, by design) | 2.51 s | 0 | 0 | 14 | Inter css |
| `/app/b/9/` (signed in) | **46** / 87 | 100 / 91 | 100 | 54 (noindex) | **9.28 s** | **516 ms** | **0.105** | 77 | 7 css |

All public pages meet the 95 floor, but `/features/` and `/b/<token>/` are right on it on mobile. That is with uncompressed local transfer, so production should do better. The app board desktop accessibility audits `button-name`, `link-name` and `label-content-name-mismatch` fail; they are passed to the a11y area. The console was clean on every page.

## Route timing table (preview `:4396`, production bundle on workerd, local Postgres; N = 10 after 1 warm-up; LOCAL, not production)

The DB statements column counts statements in the Postgres log, minimum of 3 runs. Locally, `adapter-pg` runs the statements of a `Promise.all` one after another, so the log cannot show which were parallel. Sequential round trips were taken from a code trace.

| Route | Status | Size | Median ms | p95 ms | DB statements | Sequential trips (code) |
|---|---|---|---|---|---|---|
| `GET /boards/:id` (board open, 10 lanes × 15 cards) | 200 | 79.2 KB | 87.5 | 181 | 10 | 5: auth ∥, `boardFor`, star/lanes/prefs ∥, cards window query, labels/members/covers ∥ |
| `GET /boards/:id/rev` | 200 | 30 B | 50.1 | 54 | 3 | 2 |
| `GET /boards/:id/changes` (nothing new) | 200 | 0.3 KB | 52.3 | 102 | 3 | 2 |
| `GET /boards/:id/changes?since=rev-50` | 200 | 13.4 KB | 60.3 | 74 | 9 | ≤ 5 |
| `GET /boards/:id/changes?since=0` (truncated → reload) | 200 | 0.3 KB | 67.8 | 137 | 6 | ≤ 4 |
| `GET /lanes/:id/cards` (load more) | 200 | 15.9 KB | 52.4 | 64 | 7 | ≤ 4 |
| `GET /cards/:id/detail` | 200 | 1.0 KB | 66.7 | 84 | 14 | 4: auth ∥, card, 10 reads ∥, names |
| `GET /chat/pulse` | 200 | 0.2 KB | 46.7 | 93 | 3 | 2 |
| `GET /conversations/:id/messages` (newest) | 200 | 18.4 KB | 57.7 | 85 | 6 | ≤ 4 |
| … `?before=` (older page) | 200 | 18.4 KB | 52.5 | 63 | 6 | ≤ 4 |
| … `?after=2000` (nothing new) | 200 | 0.1 KB | 57.3 | 66 | 4 | ≤ 3 |
| `GET /workspaces/:id/conversations` | 200 | 0.2 KB | 62.0 | 101 | 6 | ≤ 4 |
| `GET /my-day` | 200 | 48.3 KB | 58.4 | 67 | 3 | 2 |
| `GET /workspaces/:id/search?q=perf` | 200 | 4.0 KB | 53.6 | 68 | 6 | ≤ 3 |
| `GET /workspaces/:id/search?q=zzzz` | 200 | 54 B | 60.9 | 71 | 6 | ≤ 3 |
| `GET /notifications` (300 rows) | 200 | 3.9 KB | 47.5 | 70 | 3 | 2 |
| `GET /notifications/unread-count` | 200 | 24 B | 51.4 | 58 | 3 | 2 |
| `GET /workspaces/:id/boards` | 200 | 0.2 KB | 51.2 | 112 | 4 | ≤ 3 |
| `GET /me` (baseline) | 200 | 0.4 KB | 49.2 | 57 | 3 | 2 |
| `GET /boards/:id/export.json` (1,000 cards) | 200 | 410 KB, streamed | 247 | 271 | not counted | |
| `GET /boards/:id/export.csv` | 429 | | | | | rate-limited after the JSON runs; the limiter worked, CSV not timed |

Each route is about 45 ms over the `/me` floor at most, which is local connection set-up. Only the board open (+38 ms) and the export stand out. One p95 outlier of 6.2 s on the older-messages page in a first run, under shared machine load, did not repeat (55 ms p95 in the second run). No route went over the ≤ 5 sequential round-trip rule by code trace; the board open is exactly 5.

## Polling: intervals read in code, and proven in a headless browser

| Poll | Code | Active / visible | Idle | Hidden |
|---|---|---|---|---|
| Board `/boards/:id/changes` | `use-board-sync.ts:81-147` | 5 s + 0–1 s jitter | 10 s after 12 unchanged polls, 15 s after 40, whatever the input (PERF-4) | skipped: `run()` returns on `document.hidden`; wakes on `visibilitychange`/`focus` |
| Chat pulse `/chat/pulse` (chat open: `usePulse(true)`) | `chat/api.ts:137`, `poll-timing.ts:14` | 3 s + 0–0.5 s | 12 s after 1 min with no input, 30 s after 5 min, 60 s after 15 min | `refetchIntervalInBackground: false` |
| Chat pulse (chat closed: shell badge, `usePulse(false)`) | `shell.tsx:178` | 30 s | 60 s after 15 min | paused |
| Chat window refresh | `use-message-feed.ts:39-43,357` | only when the pulse `editRev` moves; safety re-read every 3 min | 60 s / 3 min | `useVisibleInterval` skips hidden |
| Bell `/notifications/unread-count` | `notifications/bell.tsx:29-56` | 30 s | doubles from 2 min idle, up to 5 min | paused |
| Access request (pending only) | `boards/access-request.tsx:51` | 60 s | | paused |

Headless proof, 60 s windows (`polling.mjs`). Headless Chrome keeps tabs visible, so "hidden" was simulated by overriding `document.hidden`/`visibilityState` and dispatching `visibilitychange`:

| Page | Visible, input every 5 s (60 s) | Hidden (60 s) | Visible again, no input (60 s) |
|---|---|---|---|
| `/app/b/9/` (board, chat closed) | `/changes` **11**, pulse 2, bell 2 | **0 requests** | `/changes` 11 (idle reset by the wake), pulse 2, bell 2 |
| `/app/chat?c=<board chat>` | pulse **16** (≈ 3.7 s), bell 1 | **0 requests** | pulse 4 (12 s idle step), bell 2, 1 messages read |

Conclusion: every poll stops in a hidden tab (**Confirmed**), and the chat backs off on input idleness (**Confirmed**). The shell's slow pulse observer does not double the fast one: 16 per minute is in line with 3–3.5 s.

### Cost for one board with its chat open (requests and billed DB statements per hour; statements per request from the timing table: 3 per empty poll)

Assumptions:
- **Active** means someone gives input within the last minute and the board keeps changing. Per viewer, per hour:
  - `/changes`: 3600 / 5.5 = 655 requests × 3 = 1,965 statements (up to 9 each when a delta comes back).
  - Pulse: 3600 / 3.25 = 1,108 × 3 = 3,323.
  - Bell: 120 × 3 = 360.
  - Window safety re-read: ~20 × 6 = 120.
  - Total about **1,900 requests and 5,800 statements** per viewer per hour.
- **Away** means more than 15 minutes without input on a quiet board. `/changes` 232, pulse 60, bell 12, window 20: about **324 requests and 1,020 statements**.
- **Hidden** means 0.
- Each new chat message also makes every viewer fetch `?after`: 1 request and 4 statements.

| Viewers N | Active: Worker req/h | Active: DB statements/h | Away: req/h | Away: statements/h | of which session checks (active) |
|---|---|---|---|---|---|
| 10 | 19,000 | 58,000 | 3,200 | 10,200 | ≈ 38,000 |
| 50 | 95,000 | 290,000 | 16,200 | 51,000 | ≈ 190,000 |
| 100 | 190,000 | 580,000 | 32,400 | 102,000 | ≈ 380,000 |

At 100 active viewers that is about 53 requests per second to one Worker and about 160 queries per second, about two thirds of them the auth lookup (PERF-3). An 8-hour working day of one such board is about **1.5 M requests and 4.6 M billed queries**.

## Caching headers (preview; `_headers` is applied the same way by Cloudflare static assets)

| Type | Cache-Control | OK? |
|---|---|---|
| Hashed `/_astro/*` (JS, CSS, Inter woff2) | `public, max-age=31536000, immutable` | yes |
| `/fonts/*` (locale fonts) | `public, max-age=31536000, immutable` | yes |
| `/logo.svg`, `/favicon.svg`, `/icons/*` | `public, max-age=86400, stale-while-revalidate=604800` | yes |
| Prerendered HTML (`/`, `/features/`, `/blog/…`, `/account/*`), `robots.txt`, `rss.xml`, `manifest.webmanifest`, `/images/og-lanefold.png` | `public, max-age=0, must-revalidate` plus ETag | yes for HTML. The og image could get a day. |
| `/sitemap.xml` | `public, max-age=3600` | yes |
| SSR `/pricing/`, `/app/*`, `/dashboard/*` | `private, no-store` | yes for app/dashboard. Pricing: PERF-5 |
| `/b/<token>/` unknown token (404) | `private, no-cache` | yes |
| `/site-api/me` | `private, no-store` | yes |
| `/site-api/health` | none | harmless |

Fonts: Inter Variable, latin subset preloaded, 48 KB woff2. There are 7 unicode-range subsets, all `font-display: swap`, and the locale Noto fonts are subset per script. Images: the home page has 5 small images (9 KB in total), and the og image is a 18 KB PNG. No image above 20 KB was found on public pages.

## Checked and OK

- Public pages ship 13.2 KB gz JS (login 19.8 KB), well under the 50 KB public-page budget. No portal or app code leaks into public pages.
- All public pages score ≥ 95 on mobile Lighthouse, with Accessibility, Best Practices and SEO at 100 (noindex pages excepted). CLS is 0 and TBT 0.
- Hashed assets and fonts are immutable for a year, and HTML revalidates. No `public` cache on anything that read the visitor.
- Locale catalogues, `i18n-cjk.css` and the locale fonts load only for their locale.
- The board open is bounded at 15 cards per lane, 79 KB of JSON for 10 lanes × 100 cards, within the 200 KB cap, with 5 sequential trips.
- `/changes` with nothing new is the access read plus a rev check. `/changes?since=0` answers `truncated` instead of dumping the board.
- The messages page is keyset by `seq`, at about 18 KB per page. The older page costs the same as the newest page with 2,000 rows.
- Notifications over 300 rows, `/my-day` and search with no hit all return in one statement after auth.
- Export streams 1,000 cards (410 KB) in about 250 ms locally and is rate limited (429 after repeats).
- The board poll, chat pulse, bell and window refresh all stop in a hidden tab and wake on focus (see the polling proof).
- The chat pulse and bell back off with input idleness, and polls jitter and back off on errors.

## Not checked

- **Real production numbers.** These are Cloudflare's CPU per request (the < 10 ms read budget), the ~170 ms slow-instance round trips and Prisma Postgres latency. They need the live site, or `wrangler` with CPU-time reporting and the platform's database. The local Postgres connection set-up (~45 ms per request) hides real server time.
- **CPU per request.** It cannot be measured locally: the Worker clock only moves on I/O. It would take a `performance.now()` harness around the handlers in vitest.
- **`export.csv` timing.** It was rate-limited during the run and needs a fresh user.
- **Concurrent load**, for example 100 real browsers on one board. It needs k6 (`tests/load/app-user.js`) and a quiet machine, which was not possible on this shared host with about 2 GB free.
- **INP** on the board (drag and drop with 150 cards). It needs a scripted interaction trace.
- **Lighthouse with compression on.** It needs a server that gzips (Cloudflare, or a local proxy).

## System map covered

Public pages: `/`, `/features/`, `/pricing/`, `/blog/`, `/blog/<slug>/`, `/about/`, `/account/login/`, `/b/<token>/`, `/sitemap.xml`, `/robots.txt`, `/rss.xml`, and the static assets under `/_astro`, `/fonts`, `/icons` and `/images`.

App: `/app/`, `/app/b/:id/`, `/app/chat?c=`, `/dashboard/`.

API: `GET /boards/:id`, `/boards/:id/rev`, `/boards/:id/changes`, `/lanes/:id/cards`, `/cards/:id/detail`, `/chat/pulse`, `/conversations/:id/messages` (newest, before, after), `/workspaces/:id/conversations`, `/my-day`, `/workspaces/:id/search`, `/notifications`, `/notifications/unread-count`, `/workspaces/:id/boards`, `/me`, `/boards/:id/export.json`, `/boards/:id/export.csv` (rate limit).

Writes used for seeding: `POST /workspaces`, `/workspaces/:id/boards`, `/lanes/:id/cards`, `/boards/:id/labels`, `/boards/:id/cards/bulk` (`label_add`, `assign`, `set_due`), `/workspaces/:id/join-links`, `/invites/accept`, `/cards/:id/checklists`, `/checklists/:id/items`, `/boards/:id/conversation`, `/boards/:id/share`.
