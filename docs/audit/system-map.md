# Lanefold system map (audit appendix)

Audit of commit `ba62768`, 2026-11-30. The checklist every area reviewer is measured against. Sources: code under `src/`, `prisma/`, `background.json`; live functional audit server `http://localhost:4399` (DB `audit_live`). Evidence: `docs/audit/evidence/system-map/` (page headers, blocked account deletion) and `docs/audit/evidence/map/` (access-request oracle).

**Totals:** 25 page files (§1) · **252 HTTP endpoints** (§2: 207 site code + 45 managed core) · **72 tables** (§3; 73 in the live DB with `_prisma_migrations`) · 13 job lists, 10 schedules (§5) · 19 findings (§7: 1 High, 7 Medium, 11 Low).

**Gaps (not done here):** money flow is a code trace only (no Site Key locally: checkout and payment delivery cannot run on :4399); no live run of jobs against the platform quota; endpoint rows are code traces except where marked live.

## 1. Routes and pages

Measured with `docs/audit/evidence/system-map/page-headers.mjs` against the functional audit server `http://localhost:4399` (astro dev, workerd) on 2026-11-30, signed out, signed in as a plain user (`map-hdr@`), and signed in as a site admin (`map-hdradmin@`). Raw output: `docs/audit/evidence/system-map/page-headers.out.md`. The three columns gave identical headers on every path, so one column is shown.

**Caveat for prerendered pages:** `astro dev` serves them with no `Cache-Control`. In production they are static assets served before the Worker; `public/_headers` gives them security headers only (no Cache-Control rule for HTML, so Cloudflare's default asset caching applies). `/_astro/*` gets the build's immutable rule; `/fonts/*` 1 year immutable; `/logo.svg`, `/favicon.svg`, `/icons/*` 1 day + SWR 7 days (`public/_headers`).

| Path | File | Render mode | Auth | Status / Cache-Control measured (same signed out, user, admin) | Notes |
|---|---|---|---|---|---|
| `/` | src/pages/index.astro | prerendered static | none | 200 / none (dev) | marketing |
| `/about/` | src/pages/about.astro | prerendered | none | 200 / none | |
| `/features/` | src/pages/features.astro | prerendered | none | 200 / none | |
| `/pricing/` | src/pages/pricing.astro | **SSR** (no `prerender` export; `output: 'server'`) | none (reads `pageContext` → visitor) | 200 / `private, no-store` | reads `/billing/public-plans` in-process beside `pageContext`; SPEC says 404 in `FREE_FOR_ALL` — page instead hides prices (`free` flag, pricing.astro:22), not a 404 |
| `/blog/` | src/pages/blog/index.astro | prerendered | none | 200 / none | |
| `/blog/<slug>/` | src/pages/blog/[slug].astro | prerendered | none | 200 / none | Markdown in `src/content/blog/` |
| `/rss.xml` | src/pages/rss.xml.ts | prerendered | none | 200 / none | |
| `/robots.txt` | src/pages/robots.txt.ts | prerendered | none | 200 / none | |
| `/sitemap.xml` | src/pages/sitemap.xml.ts | SSR | none | 200 / `public, max-age=3600` | public pages + posts (no visitor data) |
| `/account/login/`, `/register/`, `/forgot/`, `/reset/`, `/verify/`, `/confirm-email/`, `/cancel-email/` | src/pages/account/*.astro | prerendered + script | none | 200 / none | managed auth UI posts to `/site-api/auth/*` |
| `/app/*` | src/pages/app/[...path].astro | **SPA host** (SSR shell, `client:only` React, TanStack Router basepath `/app`) | page shows a sign-in prompt unless `viewer.state==='user'` or Preview (the API is the guard) | 200 / `private, no-store` (signed out too) | `allowFileUploads(Astro.csp)` widens CSP `connect-src` to storage on this page |
| `/dashboard/*` | src/pages/dashboard/[...path].astro | SPA host (portal) | same pattern; screens gated by `/me` abilities, every route re-checks | 200 / `private, no-store` | site admin screens: users, roles, activity, billing, plan limits, workspaces |
| `/portal/*` | src/pages/portal/[...path].astro | SSR redirect | none | 308 → `/dashboard/<rest>` / none | kept for the platform's one-click sign-in |
| `/b/<token>/` | src/pages/b/[token].astro | SSR | none (token is the secret) | 200 valid, 404 unknown / `private, no-cache`, `X-Robots-Tag: noindex, nofollow, noarchive`, `Referrer-Policy: no-referrer` | calls `GET /site-api/public/boards/:token` in-process forwarding `cf-connecting-ip`; 429 → Retry-After; 503 → Retry-After 60 |
| `/checkout/?id=pcs_…` | src/pages/checkout/index.astro | SSR | none | 404 here (no Site Key locally) / `private, no-store` | embedded checkout; paid → 303 `/thanks/` |
| `/thanks/?checkout=pcs_…` | src/pages/thanks/index.astro | SSR | none | 404 here (no Site Key) / `private, no-store` | confirm path runs payment hooks via `GET /site-api/checkout/:id` |
| `/site-api/*` | src/pages/site-api/[...path].ts | SSR (Hono) | per route (§2) | `/me` `private, no-store`; `/billing/public-plans` `public, max-age=60`; `/health` none | `POST /site-api/_platform/jobs` and `/_platform/payments` answered before Hono |
| any miss | src/pages/404.astro | SSR | none | 404 / `private, no-store` | uses `pageContext` |
| server error | src/pages/500.astro | SSR | none | — | `GUEST` viewer, noindex |
| `/privacy/`, `/terms/` | — | **do not exist** | — | 404 | see MAP-8 |

Total: 25 files under `src/pages/` (13 prerendered, 12 on demand incl. the Site API mount).

## 2. API endpoints

Every route is under `/site-api` (one Astro catch-all, src/pages/site-api/[...path].ts → Hono `src/server/app.ts`). Global middleware, in order: `previewCookies` → `sameOrigin` → (`/checkout`, `/dev-files` mounted here, before csrf) → `csrf` → `bodyLimit 64 KB` → `syncPermissions`. `POST /_platform/jobs` and `/_platform/payments` are answered before Hono (HMAC signature). Errors are `{error, message}`; `onError` logs only DB code and field names.

| Group | Files | Routes |
|---|---|---|
| A boards, lanes, sharing, board access | boards 20, lane-actions 5, board-extras 5, board-background 4, board-share 3, board-stale 2, board-people 1, board-workload 1, board-members 13, board-access-requests 5, public-board 1 | 60 |
| B cards, fields, templates, bulk, filters, import/export | card-detail 32, card-templates 5, card-fields 10, card-recurrence 3, card-move-board 2, card-bulk 2, saved-filters 4, import-export 5 | 63 |
| C chat, search, notifications, mail prefs, user search | chat 20, chat-extras 4, chat-files 4, search 2, notifications 5, notification-email 2, morning-digest 2, user-search 1 | 40 |
| D workspace, members, billing, checkout, flows, misc | members 12, workspace-settings 7, workspace-audit 1, billing 9, checkout 3 + memberships 2, account-preflight 1, site 1, flows 4, app.ts inline 2 (`/health`, `/me`), src/server/files.ts dev-files 2 | 44 |
| **Site code total** | cross-checked with a multi-line grep of `.get/.post/.put/.patch/.delete(` (200) + 7 files using another style | **207** |
| E managed core (src/platform/**) | auth/routes 13, auth/sign-up 2, auth/code-routes 2, auth/security-routes 12, auth/owner 2, auth/admin 12, background (`/_platform/jobs`) 1, payments (`/_platform/payments`) 1 | **45** |
| **All** | | **252** |

Notes: there are no separate "inbox" routes (the Inbox is a private board, `boards.inbox_of`; search.ts filters it in SQL). `src/platform/files.ts` and `src/platform/payment-providers/*` define no routes; the owner's-own-provider kit is not wired anywhere. The dev-files routes answer only when `import.meta.env.DEV && !SITE_KEY`.

### Endpoints group A: boards, lanes, cards (core), board sharing and access

Conventions for this group. Every route below is mounted at `/` under `/site-api` (`src/server/app.ts`), so it sits behind `previewCookies → sameOrigin → csrf → bodyLimit(64 KB) → syncPermissions`. All except `GET /public/boards/:token` run `withViewer, requireAuth, withDb`. "noStore" means `Cache-Control: private, no-store`.

**Access helpers** (they decide every "Permission / role" cell):
- `boardAccess()` and `boardAccessGated()` (`src/server/workspaces.ts:183`, `src/server/board-access-via.ts:132`) do ONE query with `boardReachable(userId)` in the `where`. That filter means: the workspace is not archived, AND the visitor is a workspace member OR holds a `board_members` seat.
  - A private board needs a seat, or workspace owner/admin.
  - Someone else's Inbox board → null.
  - A guest (a seat but no workspace membership) gets their seat's role, capped at `member`.
  - Workspace viewers are always board viewers. Workspace owners and admins are always board admins.
- `boardFor(need)` (`boards.ts:410`):
  - 404 when there is no access.
  - `admin` / `revoke` need `canAdmin` (403 otherwise).
  - `write` / `admin` need `canWrite`, and refuse an archived board (409 `board_archived`) and a read-only workspace (409 `workspace_read_only`).
  - `revoke` skips the archived and read-only gates.
- `laneFor` (`boards.ts:448`) and `cardFor` (`boards.ts:465`) read the row and the board access in one query (`laneWithAccess` / `cardWithAccess`). `laneWithAccess` only finds OPEN lanes.
- `inviteCtx` (`board-members.ts:132`) is `boardFor('read')`, then `canInvite`. `canInvite` (`board-seats.ts`) is: not archived, not an Inbox, and either board admin, or `member_invites = 'members'` and the visitor is a non-guest board member. It refuses archived and read-only unless `revoking`.
- **Rev bump:** `bumpRev()` (`boards.ts:504`) runs `UPDATE boards SET rev = rev + 1 … RETURNING`, which takes the board row lock.

#### boards.ts (20 routes)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects (tables written, rev bump, activity, notifications, emails, jobs, files, audit) | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/workspaces | boards.ts:650 | requireAuth | any member | `workspace_members.userId = me` AND `workspace.archivedAt null`; take 50 | — | items[{id,name,slug,plan,memberCount,role}] | none; noStore | — |
| POST | /site-api/workspaces | boards.ts:661 | requireAuth | any signed-in | creator = me; cap counts `workspaces.createdBy = me AND archivedAt null` under `users` row `FOR UPDATE` | name text 1–80 | {workspace{id,name,slug,plan,memberCount,role:'owner'}} 201; 409 `limit_reached` | INSERT workspaces (memberCount 1), workspace_members(owner), #general conversation (`ensureGeneralChannel`) in one tx | max 10 workspaces you created (`MAX_OWN_WORKSPACES`, boards.ts:57); no hourly limit |
| GET | /site-api/workspaces/:id/boards | boards.ts:682 | requireAuth | workspace member (any role); guest → 404 | `workspaceId`, archivedAt null, inboxOf null, `seeableBoards`: rank ≥3 sees all, else non-private OR own seat; keyset `id < before` | query before (id) | items[{id,name,visibility,bg*,bgImage,starred}], nextBefore; 30/page | none | — |
| POST | /site-api/workspaces/:id/boards | boards.ts:713 | requireAuth | workspace role ≥ member (rank 2); viewer 403 | `membership(workspaceId, me)`; writes carry workspaceId | name 1–80; visibility private/workspace/public (default workspace); bgKind color/gradient/pattern (not image); bgColor1/2 hex; bgAngle 0–360; bgPattern none/dots/grid/lines; lanes ≤10 × 1–80 | {board{id,name,visibility}} 201; 409 workspace_read_only / board_limit_reached; 429 board_rate_limited | INSERT boards (rev 1), board_members(creator, admin), lanes (createMany), activity `board.created` | 20 boards / workspace / user / hour (fast read, then decided under `pg_advisory_xact_lock(7102,user)`, boards.ts:435); plan `maxBoards` (Free 10) under the workspace lock (`boardLimitReached`) |
| GET | /site-api/boards/:id | boards.ts:770 | requireAuth | boardFor read (guest OK) | access query; lanes/cards `workspaceId + boardId`, archivedAt null | — | board{id,workspaceId,name,visibility,bg*,archived,rev,starred,role,canWrite,canAdmin,guest}; lanes[≤50]{…,pinned,watching,cards[≤15 each, ≤150 total, with faces: labels, assignee names/ids, cover]} | none | — |
| PATCH | /site-api/boards/:id | boards.ts:874 | requireAuth | board admin. Only archive:true / visibility:private ⇒ `revoke` (skips read-only gate); archived:false sets allowArchived | `boards.updateMany {id, workspaceId}` | name 1–80, visibility, bgKind incl. image (only when the board has bgFileId), bgColor1/2, bgAngle, bgPattern, archived bool | {ok,rev}; 409 board_limit_reached on restore over the plan | rev bump; UPDATE boards; leaving `public` ⇒ shareTokenHash/expires null; private ⇒ `dropNotificationsForPrivateBoard`; archive ⇒ token cleared and public→workspace; activity board.updated/archived/restored. Restoring counts against `maxBoards` | — |
| PUT | /site-api/boards/:id/star | boards.ts:919 | requireAuth | boardFor read | board_stars (userId = me, boardId) | — | {ok,starred:true} | UPSERT board_stars | — |
| DELETE | /site-api/boards/:id/star | boards.ts:932 | requireAuth | boardFor read | deleteMany {userId me, boardId} | — | {ok,starred:false} | DELETE board_stars | — |
| GET | /site-api/boards/:id/rev | boards.ts:941 | requireAuth | boardAccess (read) | access query | — | {rev,archived} | none (the poll, ~5 s) | — |
| GET | /site-api/boards/:id/changes | boards.ts:951 | requireAuth | boardFor read | lanes/cards `workspaceId, boardId, updatedRev ∈ (since, rev]`; card_board_exits by board | since `^\d{1,15}$` | {rev,archived,board{name,visibility,bg*,role,canWrite,canAdmin},truncated,lanes[],cards[] (archived ones too, with faces),removed[cardIds]}; cap 300 each | none | — |
| POST | /site-api/boards/:id/lanes | boards.ts:1008 | requireAuth | boardFor write | lane `workspaceId, boardId`; count under the board lock | name 1–80; colorHex hex/null; wipLimit 1–999/null; collapsed bool | {lane{…,cards:[]},rev} 201; 409 limit_reached | rev bump; INSERT lanes; activity lane.created | max 50 open lanes per board (`MAX_LANES`) |
| PATCH | /site-api/lanes/:id | boards.ts:1041 | requireAuth | laneFor write (open lanes only) | updateMany {id, boardId, workspaceId, archivedAt null} | laneBody partial (name, colorHex, wipLimit, collapsed) | {ok,rev} | rev bump; UPDATE lanes (`collapsed` is board-wide, not per person); activity lane.updated (only on rename) | — |
| POST | /site-api/lanes/:id/move | boards.ts:1063 | requireAuth | laneFor write | siblings `workspaceId, boardId, archivedAt null` under the board lock | afterId int > 0 or null | {ok,rev,position}; 409 stale | rev bump; UPDATE lanes position (may rebalance every lane); activity lane.moved | — |
| POST | /site-api/lanes/:id/archive | boards.ts:1093 | requireAuth | laneFor write | {id, boardId, workspaceId} | — | {ok,rev} | rev bump; lanes.archivedAt; activity lane.archived. Cards stay unarchived; card_count unchanged | — |
| GET | /site-api/lanes/:id/cards | boards.ts:1108 | requireAuth | laneFor read | cards `workspaceId, laneId`, archivedAt null; keyset (position,id) | after `position\|id` (≤64 chars) | items[card faces], next; 30/page | none | — |
| POST | /site-api/lanes/:id/cards | boards.ts:1133 | requireAuth | laneFor write | the board row (rev + next_card_number) and the lane, conditional on `card_count + n ≤ MAX_CARDS_PER_LANE` | title, or titles[1..20], each 1–200 | {items[card],rev} 201; 409 lane_card_limit | one statement bumps rev and reserves numbers; INSERT cards; lanes.card_count; activity card.created ×n; card_watchers (creator); after the response: `runFlows(card_created)` | ≤20 per call; lane cap `MAX_CARDS_PER_LANE` (entitlements.ts) |
| PATCH | /site-api/cards/:id | boards.ts:1189 | requireAuth | cardFor write | updateMany {id, boardId, workspaceId, archivedAt null} | title 1–200; priority none/low/medium/high/urgent; dueDate YYYY-MM-DD/null (not before startDate); completed bool | {card,rev}; 422 dueDate | rev bump; UPDATE cards; activity card.updated; after the response: `notifyWatchers` card_done/card_due (notifications) | — |
| POST | /site-api/cards/:id/move | boards.ts:1233 | requireAuth | cardFor write-later (read-only checked under the lock) | CTE: cards `id, boardId, workspaceId, laneId = from, archived null`; target lane same board, open, room | laneId int > 0 (required); afterId | {ok,rev,position}; 409 stale/lane_card_limit/workspace_read_only; 404 lane | rev bump; UPDATE cards (lane, position), lane counters, activity card.moved (one CTE); may rebalance; after the response, when the lane changed: notifyWatchers card_moved + runFlows card_moved | — |
| POST | /site-api/cards/:id/archive | boards.ts:1336 | requireAuth | cardFor write | {id, boardId, workspaceId, archivedAt null} | — | {ok,rev} | rev bump; cards.archivedAt; lanes.card_count −1; activity card.archived | — |
| POST | /site-api/cards/:id/restore | boards.ts:1337 | requireAuth | cardFor write | archivedAt not null; lane open and below the cap | — | {ok,rev}; 409 lane_card_limit; 404 lane gone | rev bump; cards.archivedAt null; lane count +1; activity card.restored | lane cap |

#### lane-actions.ts (5 routes)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| POST | /site-api/lanes/:id/copy | lane-actions.ts:98 | requireAuth | laneFor write | source lane/cards `workspaceId, boardId, laneId`, open | name 1–80 | {laneId,rev} 201; 409 limit_reached | rev bump; INSERT lanes; INSERT…SELECT cards (title, description, priority, estimate, dates; no labels, members or checklists); `reserveCardNumbers`; activity lane.created | 30 copies / user / hour (`softLimited 'lane-copy'`, Site Cache, approximate); ≤50 lanes |
| POST | /site-api/lanes/:id/move-cards | lane-actions.ts:176 | requireAuth | laneFor write | target lane `id, boardId, workspaceId, archivedAt null` (checked again in the CTE) | toLaneId int > 0, ≠ source | {moved,rev}; 409 lane_full; 404 | rev bump; UPDATE cards and both lane counters; activity lane.moved (one CTE) | lane cap |
| POST | /site-api/lanes/:id/archive-cards | lane-actions.ts:242 | requireAuth | laneFor write | cards `workspaceId, boardId, laneId`, open | — | {archived,rev} | rev bump; UPDATE cards.archivedAt; lane count; activity lane.updated | — |
| POST | /site-api/lanes/:id/sort | lane-actions.ts:272 | requireAuth | laneFor write | cards `workspaceId, laneId`, open; take MAX_CARDS_PER_LANE | by: name/newest/oldest/due (fixed map) | {ok,rev} | rev bump; renumbers positions | — |
| PUT | /site-api/lanes/:id/prefs | lane-actions.ts:292 | requireAuth | laneFor read | lane_prefs (userId = me, laneId) | pinned bool, watching bool (at least one) | {pinned,watching} | UPSERT / DELETE lane_prefs (this person's own); no rev bump | — |

#### board-extras.ts (5 routes)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/workspaces/:id/boards/archived | board-extras.ts:61 | requireAuth | workspace member (guest 404) | `workspaceId`, archived, inboxOf null; rank <3 ⇒ non-private OR seated | before | items[{id,name,visibility,bg*,archivedAt,canRestore}], nextBefore; 30/page | none | — |
| GET | /site-api/boards/:id/archived-cards | board-extras.ts:108 | requireAuth | boardAccess read | cards `workspaceId, boardId`, archived | before | items[{id,title,laneName,laneArchived,archivedAt}], canRestore, nextBefore | none | — |
| GET | /site-api/boards/:id/archived-lanes | board-extras.ts:134 | requireAuth | boardAccess read | lanes `workspaceId, boardId`, archived (raw SQL with a count join) | before | items[{id,name,cardCount,archivedAt}], canRestore | none | — |
| POST | /site-api/lanes/:id/restore | board-extras.ts:163 | requireAuth | boardAccess canWrite; not archived; not read-only | lane `id + boardReachable`; update {id, boardId, workspaceId, archivedAt not null} | — | {ok,rev}; 409 limit_reached | rev bump; lanes.archivedAt null, new position at the end; activity lane.restored | ≤50 open lanes |
| POST | /site-api/boards/:id/duplicate | board-extras.ts:204 | requireAuth | canWrite AND workspace rank ≥ member (guests and viewers 403); not archived; not read-only | source `id, workspaceId, inboxOf null`; cards `boardId, workspaceId`, open, in open lanes | name 1–80 optional; cards bool (default true) | {board{id,name,visibility}} 201; 409 board_copy_too_big (>1000 cards or >5000 checklist items) / board_limit_reached; 429 | INSERT boards, board_members(admin), lanes, labels (≤200), cards, card_labels, card_members (only active workspace members who would still see the copy), checklists, checklist_items; activity board.created. The photo background is not copied | 20 boards / workspace / user / hour (advisory lock); plan maxBoards |

#### board-background.ts (4 routes)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| POST | /site-api/boards/:id/background/upload | board-background.ts:45 | requireAuth | boardFor admin | attachment created with the board's workspaceId, uploadedBy me | name 1–200 (sanitised); contentType png/jpeg/webp/gif/avif; size 1..10 MB (`BG_IMAGE_MAX_BYTES`) AND ≤ plan maxFileBytes | {uploadId, upload (one-time platform URL)} 201; 413; 402 / 503 from the platform | INSERT attachments (ready false, no card or message); platform `createUpload` (files) | ≤10 unfinished uploads per user per hour (attachments table) |
| POST | /site-api/boards/:id/background/:uploadId/complete | board-background.ts:72 | requireAuth | boardFor admin | attachment `id, workspaceId, cardId null, messageId null, uploadedBy me`, image type, ≤10 MB | — | {ok,rev?,bgKind:'image',bgImage} | platform `completeUpload`; rev bump; attachments.ready; `workspaces.storage_used_bytes += size` (no quota); boards.bgKind/bgFileId; deletes the old photo row (a trigger queues file deletion and frees space); activity board.updated; forgetEntitlements | — |
| GET | /site-api/boards/:id/background | board-background.ts:127 | requireAuth | boardFor read | board access | — | 302 to a platform file URL that expires in 300 s; `Cache-Control: private, max-age=60` | platform fileUrl | — |
| DELETE | /site-api/boards/:id/background | board-background.ts:149 | requireAuth | boardFor admin | board {id, workspaceId}; attachment by fileId, no card or message | — | {ok,rev,bgKind,bgImage:null} | rev bump; boards bg reset; DELETE attachments (trigger: storage returned, file_deletions outbox); activity | — |

#### board-share.ts (3 routes)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/boards/:id/share | board-share.ts:52 | requireAuth | site permission `board:share` (default roles member, admin) + board admin | board {id, workspaceId} | — | {active,expiresAt} (never the token) | none | — |
| POST | /site-api/boards/:id/share | board-share.ts:66 | requireAuth | `board:share` + board admin; not archived, not private, not read-only | conditional UPDATE {id, workspaceId, inbox_of null, archived null, visibility ≠ private} | optional JSON expiresInDays ∈ {7,30,90,null} (read with `c.req.json`, no validator middleware) | {active,rotated,expiresAt,url (token shown ONCE)} 201/200 | boards.share_token_hash (SHA-256), share_expires_at, visibility = public, rev +1; cache delPrefix `pubboard:<id>:`; audit board.share.create/rotate | 10 / user / hour (Site Cache `shareops:<user>`, approximate) |
| DELETE | /site-api/boards/:id/share | board-share.ts:115 | requireAuth | `board:share` + board admin (no read-only or archived gate) | {id, workspaceId, inbox_of null} | — | {active:false} | clears the hash and expiry; public → workspace; rev +1; cache delPrefix; audit board.share.revoke | — |

#### board-stale.ts (2 routes)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/boards/:id/stale-days | board-stale.ts:33 | requireAuth | board admin | `id + boardReachable` | — | {staleDays: 3/7/14/30/null} | none | — |
| PUT | /site-api/boards/:id/stale-days | board-stale.ts:46 | requireAuth | board admin; not archived; not read-only | updateMany {id, workspaceId, archived null, inboxOf null} | staleDays ∈ {3,7,14,30,null} | {staleDays} | UPDATE boards.stale_days (no rev bump); audit board.stale.set. Read by the stale-cards job | — |

#### board-people.ts (1 route)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/boards/:id/people | board-people.ts:29 | requireAuth | boardAccess read (any role) | board `id, workspaceId`; active workspace members passing the private-board, Inbox and guest rules (a guest sees only seated people and workspace owners/admins) | q ≤80 (ILIKE, escaped) | items[{id,name,role}] ≤200, more. **Names and user ids, no email** | none | — |

#### board-workload.ts (1 route)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/boards/:id/workload | board-workload.ts:73 | requireAuth | boardFor read | cards `boardId, workspaceId`, open, in open lanes, not an Inbox; people = active workspace members passing `seatFilter` | today YYYY-MM-DD (default the server's UTC day) | {lanes[{id,name}], people[{id,name,open,overdue,dueSoon,estimateMinutes,lanes}] ≤100, unassigned, truncated}. **Names and user ids** | none (one aggregate query, ≤5000 rows) | — |

#### board-members.ts (13 routes)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/boards/:id/members | board-members.ts:160 | requireAuth | boardFor read (guest OK) | board_members of the board ∪ workspace owners/admins, active users | — | members[{id,name,role,seat,guest,workspaceRole}], admins[{id,name,workspaceRole}] ≤200, accessRequests (count; only for people who may add people), me{seated,guest}, canManage, canInvite, canJoin, memberInvites, selfJoin. **Names and ids, no email** | none | — |
| GET | /site-api/boards/:id/members/candidates | board-members.ts:227 | requireAuth | inviteCtx (canInvite; not archived, not read-only) | workspace_members of this workspace, role member/viewer, active, no seat | q ≤80 | items[{id,name,workspaceRole}] ≤20 | none | — |
| PUT | /site-api/boards/:id/members/:userId | board-members.ts:246 | requireAuth | inviteCtx. A non-admin may only add as member/viewer, never change an existing seat or lower a member. Removed people can be re-added by a board admin only | one INSERT…SELECT: target must be an ACTIVE member/viewer of THIS workspace; board {id, workspaceId, inbox_of null}; ON CONFLICT updates only when admin. A guest's role is changed by updateMany {boardId, userId, workspaceId} | role admin/member/viewer | {userId,role,added}; 403 would_lower_role/removed_by_admin; 409 workspace_admin; 422 guest_no_admin/viewer_only | INSERT/UPDATE board_members; on add: DELETE board_removals (admin), notify `board_member`, activity board.member_added, audit board.member.added; role change: audit. No rev bump | — |
| DELETE | /site-api/boards/:id/members/:userId | board-members.ts:319 | requireAuth | self (leave): boardFor read, archived allowed; others: `revoke` (board admin, works while read-only). 409 seat_restricted when leaving would lift a restriction an admin set | deleteMany {boardId, userId, workspaceId} | — | {ok,lostAccess} | DELETE board_members; INSERT board_removals (when an admin removed them); rev bump; when they lost access (a guest, or a private board): `dropBoardTraces` (card_members, card_watchers, checklist assignee → null, notifications, board-chat conversation_members); activity; audit | — |
| POST | /site-api/boards/:id/join | board-members.ts:368 | requireAuth | workspace member/viewer (not owner/admin, not a guest), `self_join` on, not removed | INSERT…SELECT board {id, workspaceId, self_join, non-private, open, not an Inbox} JOIN workspace_members me | — | {ok,joined,role} | INSERT board_members; activity board.member_joined; audit | — |
| PATCH | /site-api/boards/:id/sharing | board-members.ts:403 | requireAuth | boardFor admin; not an Inbox | updateMany {id, workspaceId} | memberInvites admins/members; selfJoin bool | {memberInvites,selfJoin} | UPDATE boards (no rev bump); audit board.sharing.updated | — |
| GET | /site-api/boards/:id/invites | board-members.ts:419 | requireAuth | inviteCtx | workspace_invites {workspaceId, boardId, unused, unexpired}; take 50 | — | items[{id,role,expiresAt,emailStatus,canRevoke}] (no address: only a hash is stored) | none | — |
| POST | /site-api/boards/:id/invites | board-members.ts:442 | requireAuth | inviteCtx; role admin only for board admins; the guest-invite path needs `viewer.emailVerified` | looks up `users.email = input AND active` together with their workspace role, seat and removal | email (normalizeEmail), role admin/member/viewer | `{result:'added'\|'already'}` (an existing workspace member is seated at once), or `{result:'invited',inviteId,emailStatus,link,emailPreview?}` 201. The answer shows whether the address belongs to a member of this workspace | audit board.invite.lookup (every call); INSERT board_members + notify + activity + audit (member path); or INSERT workspace_invites (role guest, tokenHash, HMAC emailHash, 14 days) + audit board.invite.created + `enqueueInviteEmails` (job: invite email through Resend). The emailPreview text holds the link | 30 address checks / inviter / hour (audit_events rows); guest cap = plan maxMembers (`guestCapReached`); 30 invites+links / workspace / hour (`createdRecently`); emails 30 / workspace / hour and 10 / inviter / hour (`emailLimited`) |
| DELETE | /site-api/boards/:id/invites/:inviteId | board-members.ts:564 | requireAuth | inviteCtx(revoking): board admin any; a member only their own | deleteMany {id, workspaceId, boardId, unused, [createdBy me]} | — | {revoked:true} | DELETE workspace_invites; audit board.invite.revoked | — |
| GET | /site-api/boards/:id/invite-link | board-members.ts:580 | requireAuth | inviteCtx (not revoking: 409 while archived or read-only) | board {id, workspaceId} | — | {active,role} | none | — |
| POST | /site-api/boards/:id/invite-link | board-members.ts:591 | requireAuth | inviteCtx; a non-admin only replaces their own link or makes a first one | updateMany {id, workspaceId, archived null, inboxOf null, [hash null OR inviteLinkBy me]} | role member/viewer | {url (shown once; `bl_` token, SHA-256 stored), role} 201 | UPDATE boards invite_link_hash/role/by; audit board.invite_link.created | 20 / user / hour (`softLimited 'board-link'`) |
| DELETE | /site-api/boards/:id/invite-link | board-members.ts:612 | requireAuth | inviteCtx(revoking); a non-admin only their own | updateMany {id, workspaceId, [inviteLinkBy me]} | — | {ok} | clears the link columns; audit | — |
| GET | /site-api/guest-boards | board-members.ts:628 | requireAuth | any signed-in | board_members.user_id = me, in workspaces where I am NOT a member; board open, not an Inbox; workspace live; LIMIT 100 | — | items[{id,name,visibility,bg*,bgImage,starred,workspaceName}] | none | — |

#### board-access-requests.ts (5 routes)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/boards/:id/access-request | board-access-requests.ts:64 | requireAuth | any signed-in | own row (boardId, userId = me) + boardAccess | — | {status: none/pending/member} (declined reads as pending) | none | — |
| POST | /site-api/boards/:id/access-request | board-access-requests.ts:78 | requireAuth | any signed-in | board must be open, not an Inbox, in a live workspace; otherwise nothing is stored | — | {status:'pending'} 202 or {status:'member'}; 429 | UPSERT board_access_requests (reopens an approved one, or one declined over 7 days ago); after the response: notify `access_request` to ≤20 approvers (workspace owners/admins + seated board admins) with the requester's name; audit board.access.requested | 10 new requests / user / hour (counted in the table) |
| GET | /site-api/boards/:id/access-requests | board-access-requests.ts:121 | requireAuth | boardFor read; canInvite, else empty | requests {board_id, pending}, active users; LIMIT 50 | — | {canAnswer, items[{id,userId,name,guest,requestedAt}]}. **Names, no email** | none | — |
| POST | /site-api/access-requests/:id/approve | board-access-requests.ts:145 | requireAuth | inviteCtx on the request's board (canInvite, not archived, not read-only); the request's workspace must match | request {id, pending, active user}; claimed by `UPDATE … WHERE id, board_id, pending` inside acceptSeat's transaction | role member/viewer | {ok,alreadyMember,guest}; 404/403/409 guest_limit_reached | `acceptSeat` (guest cap under the workspace `FOR UPDATE` lock): INSERT board_members; board_access_requests approved; after the response: notify access_granted, `enqueueAccessApprovedEmail` (job, email), audit board.access.approved. A board admin's approval lifts earlier board and workspace removals (madeAt = now) | guest cap = plan maxMembers |
| POST | /site-api/access-requests/:id/decline | board-access-requests.ts:201 | requireAuth | inviteCtx(revoking) | request {id, pending}; update {id, board_id, pending}; workspace must match | — | {ok} | board_access_requests declined; audit board.access.declined | — |

#### public-board.ts (1 route)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/public/boards/:token | public-board.ts:116 | none (no withViewer; no cookies read) | bearer token | board `share_token_hash = sha256(token)` AND (expires null OR > now) AND visibility public AND archived null AND inbox_of null AND workspace live. Every miss is the same 404 | token `^[A-Za-z0-9_-]{43}$` | board{name,workspaceName,bg,lanes[≤20]{name,color,cardCount,cards[≤30/lane, ≤300 total]{title,description ≤2000 chars of raw markdown,priority,dueDate,checklist*,labels[≤12],people[≤12 'First L.']}}}. **Shortened names only, no ids or emails.** Headers: `Cache-Control: private, no-cache`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex` | content cached in Site Cache `pubboard:<id>:<rev>` for 300 s; view counter written after the response | per hashed IP: 120 views / 60 s, then 20 misses / 10 min (Site Cache, approximate) |

**Route count, group A:**

| File | Routes |
|---|---|
| boards.ts | 20 |
| lane-actions.ts | 5 |
| board-extras.ts | 5 |
| board-background.ts | 4 |
| board-share.ts | 3 |
| board-stale.ts | 2 |
| board-people.ts | 1 |
| board-workload.ts | 1 |
| board-members.ts | 13 |
| board-access-requests.ts | 5 |
| public-board.ts | 1 |
| **Total** | **60** |


### Endpoints group B: cards, templates, fields, recurrence, cross-board, bulk, saved filters, import/export

Common to every row below: mounted at `/` under `/site-api`; global middleware `previewCookies → sameOrigin → csrf → bodyLimit 64 KB → syncPermissions` (app.ts); every route `withViewer, requireAuth, withDb` + `Cache-Control: private, no-store` (`noStore`). No route here needs a SITE permission (`requirePermission`); access is workspace/board role.

Access helpers (used in the "Permission / role" and "Ownership scope" columns):
- **cardCtx(need)** (`card-detail.ts:86`) = `cardWithAccess` (`board-access-via.ts`): ONE query `cards WHERE id AND board ∈ boardReachable(user)` (`boardReachable` = workspace not archived AND (user is workspace member OR has a `board_members` seat)) + `resolveAccess` (private board needs seat or ws owner/admin; another user's Inbox → null; guest = seat without membership, role capped at `member`). `read`: any role. `write`: `canWrite` (board role ≠ viewer) → 403; board archived → 409 `board_archived`; card archived → 404; workspace read-only (grace passed) → 409 `workspace_read_only`. `remove`: same as write but read-only workspace allowed.
- **viaCard** (`card-detail.ts:107`): child row (checklist / item / comment / attachment / label) first found with `boardReachable(user)` in its `where`, then cardCtx on its card, and `ctx.workspaceId === row.workspaceId`.
- **boardAccess / boardFor / boardWrite**: same rules for a board id.
- **membership()** (`workspaces.ts:50`): `workspace_members WHERE workspace_id, user_id AND workspace.archived_at IS NULL`; rank viewer 1 < member 2 < admin 3 < owner 4.
- **eligible()** (`card-detail.ts:521`): people a card may name = ACTIVE users in `workspace_members` of this workspace + `seatFilter` (private board / guest caller: seated or ws owner/admin; Inbox: owner only). Guests (no workspace membership) are never eligible.
- **bumpRev** = `UPDATE boards SET rev=rev+1 … WHERE id AND workspace_id RETURNING rev` (row lock, first statement of every board write transaction). **finish()** = stamps `cards.updated_rev`, counters, writes one `activity` row.
- Rate limits marked "soft" use the Site Cache read-then-write counter (`soft-limit.ts`): fails open, not atomic.

#### card-detail.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects (tables written, rev bump, activity, notifications, emails, jobs, files, audit) | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/cards/:id/detail | card-detail.ts:617 | requireAuth | cardCtx read (any board role incl. viewer, guest) | cardCtx; all 10 parallel reads carry `cardId`+`workspaceId` (+`boardId`) | `:id` int | card (title, desc, priority, estimate, dates, dueAt, remind, counters, cover, rev), `me`, watching, canWrite, canAdmin, labelIds, board labels (≤50), fields+values (≤20), members `{id,name}` (≤50), checklists (≤20×100) with assignee `{id,name}`, ready attachments (≤50; uploadedBy NAME, mine), 20 comments (authorId, authorName, mentions `{id,name}`, reactions counts+mine). PERSON: names + user ids, no email | none (read) | — |
| PATCH | /site-api/cards/:id/details | card-detail.ts:699 | requireAuth | cardCtx write | tx: bumpRev(board,ws); `cards WHERE id,boardId,workspaceId,archivedAt null` | title 1-200; descriptionMd ≤20000; priority enum; estimateMinutes CARD_ESTIMATE range/null; startDate/dueDate `YYYY-MM-DD`/null; dueAt ISO instant ≤40 (must fall on due day ±14h/50h); dueRemindMinutes ∈ {0,5,10,15,60,120,1440,2880}/null; completed bool; expectedRev `\d{1,18}` (409 stale) | `{card summary, rev}` | cards update; `due_reminders` deleted when time changed; rev bump; activity `card.updated`; after response: `scheduleTimedReminder` platform job (if not over budget) ; `notifyWatchers` card_done / card_due (notifications rows) | reminder jobs soft 120/user/h (job skipped past it; save still allowed) |
| PUT | /site-api/cards/:id/watch | card-detail.ts:771 | requireAuth | cardCtx read (viewer may follow) | card via cardCtx; row keyed (cardId, me) | — | `{watching:true}` | card_watchers insert (skipDuplicates); no rev, no activity | — |
| DELETE | /site-api/cards/:id/watch | card-detail.ts:778 | requireAuth | cardCtx read | `card_watchers WHERE cardId, userId=me` | — | `{watching:false}` | card_watchers delete | — |
| GET | /site-api/cards/:id/activity | card-detail.ts:785 | requireAuth | cardCtx read | `activity WHERE workspaceId, cardId` keyset `id<before` take 21 | `before` `\d{1,18}` | items {id, kind, meta (raw JSON), actorName, createdAt}, next. PERSON: actor name | none | — |
| GET | /site-api/cards/:id/people | card-detail.ts:805 | requireAuth | cardCtx read | raw SQL `workspace_members m JOIN users` `m.workspace_id=ctx.ws`, active, seatFilter, guest caller limited to seated/owner/admin | `q` ≤80 (ILIKE, escaped) | ≤20 `{id,name,assigned}`. PERSON: names; no email | none | — |
| POST | /site-api/boards/:id/labels | card-detail.ts:827 | requireAuth | boardAccess canWrite; board not archived; ws not read-only | tx label count/create `workspaceId, boardId` | name 0-40; colorHex `#RRGGBB` | 201 `{label{id,name,colorHex}, rev}` | labels insert (cap 50/board → 409); rev bump; activity `label.created` | — |
| PATCH | /site-api/labels/:id | card-detail.ts:849 (labelWrite :1446) | requireAuth | boardAccess canWrite, not archived, not read-only | label found with `board: boardReachable(user)`; update `id, boardId, workspaceId` | name 0-40 and/or colorHex | `{rev, label}` | labels update; `cards.updated_rev` restamped for ≤400 carrying cards; rev bump; activity `label.updated` | — |
| DELETE | /site-api/labels/:id | card-detail.ts:850 | requireAuth | boardAccess canWrite, not archived (read-only ws allowed) | same as above | — | `{rev, label:null}` | labels delete (card_labels cascade); restamp ≤400 cards; rev bump; activity `label.deleted` | — |
| PUT | /site-api/cards/:id/labels/:labelId | card-detail.ts:852 (cardLabel :1486) | requireAuth | cardCtx write | label must be `boardId=ctx.boardId, workspaceId=ctx.ws` | `:labelId` int | `{card, rev}` | card_labels insert; rev; activity `card.label_added` | — |
| DELETE | /site-api/cards/:id/labels/:labelId | card-detail.ts:853 | requireAuth | cardCtx write | same | — | `{card, rev}` | card_labels delete; rev; activity `card.label_removed` | — |
| PUT | /site-api/cards/:id/members/:userId | card-detail.ts:856 (assign :1513) | requireAuth | cardCtx write; target must be `eligible` (active ws member with seat; guests never) | card_members `cardId, workspaceId` | `:userId` int | `{card, rev}` | card_members insert (cap 50 → 409); rev; activity `card.member_added`; card_watchers (target); after response notification `assigned` to target + `card_member` to watchers | notify caps (per recipient/h) only |
| DELETE | /site-api/cards/:id/members/:userId | card-detail.ts:857 | requireAuth | cardCtx write (no eligibility needed) | `card_members WHERE cardId, userId, workspaceId` | — | `{card, rev}` | card_members delete; rev; activity `card.member_removed` | — |
| POST | /site-api/cards/:id/checklists | card-detail.ts:860 | requireAuth | cardCtx write | `checklists WHERE workspaceId, cardId` | title 1-100 | 201 `{card, rev, checklist}` | checklists insert (cap 20/card → 409); rev; activity `checklist.created` | — |
| PATCH | /site-api/checklists/:id | card-detail.ts:878 | requireAuth | viaCard write | row `card.board ∈ boardReachable`; update `id, cardId, workspaceId` | title 1-100 | `{card, rev}` | checklists update; rev; activity `checklist.renamed` | — |
| DELETE | /site-api/checklists/:id | card-detail.ts:897 | requireAuth | viaCard write (read-only ws refused) | same | — | `{card, rev}` | checklists delete (items cascade); card counters decremented; rev; activity `checklist.deleted` | — |
| POST | /site-api/checklists/:id/items | card-detail.ts:917 | requireAuth | viaCard write; assigneeId must be `eligible` | same + items `checklistId, workspaceId` | texts[] 1-20 each 1-300 (or text); assigneeId int/null; dueDate; dueAt (on due day); dueRemindMinutes enum | 201 `{card, rev, checklistId, items[] (assignee {id,name})}` | checklist_items createMany (cap 100/list → 409); card checklistTotal; rev; activity `checklist.item_added`; after response: card_watchers + notification `assigned` to assignee; `scheduleItemReminder` jobs | reminder jobs soft 120/user/h (softTake) |
| PATCH | /site-api/checklist-items/:id | card-detail.ts:970 | requireAuth | viaCard write; new assignee `eligible` | item `checklist.card.board ∈ boardReachable`; update `id, workspaceId` | text 1-300; done bool; assigneeId; dueDate; dueAt; dueRemindMinutes | `{card, rev}` | checklist_items update; conditional done flip → card checklistDone; rev; activity `checklist.item_updated`; notification `assigned` (new assignee) + watcher; reminder job | reminder jobs soft 120/user/h |
| DELETE | /site-api/checklist-items/:id | card-detail.ts:1049 | requireAuth | viaCard write | same | — | `{card, rev}` | checklist_items delete; counters; rev; activity `checklist.item_deleted` | — |
| GET | /site-api/cards/:id/comments | card-detail.ts:1069 | requireAuth | cardCtx read | `comments WHERE workspaceId, cardId` keyset id<before, 21 | `before` id | items {id, authorId, authorName, body, edited, createdAt, mine, mentions{id,name}, reactions{emoji,count,mine}}, next. PERSON: names, ids | none | — |
| POST | /site-api/cards/:id/comments | card-detail.ts:1089 | requireAuth | cardCtx write; mentions filtered by `eligible` | comment created with ctx workspace/card | body 1-5000; mentions ≤10 int ids | 201 `{card, rev, comment}` | comments + comment_mentions insert; card_watchers (author); commentCount; rev; activity `comment.created`; after response: notifications `mentioned` (mentioned) + `comment` (members+watchers re-checked by eligible, ≤150) | 20 comments/author/min (DB count on (author_id, created_at)) → 429; notify per-recipient caps |
| PATCH | /site-api/comments/:id | card-detail.ts:1138 | requireAuth | viaCard write, then author only (403) | comment `card.board ∈ boardReachable`; update `id, cardId, workspaceId, authorId=me` | body 1-5000; mentions ≤10 | `{card, rev, comment}` | comments update (editedAt); comment_mentions replaced; rev; activity `comment.edited`; notifications `mentioned` for newly added mentions | — (notify caps only) |
| DELETE | /site-api/comments/:id | card-detail.ts:1171 | requireAuth | viaCard remove; author or board admin (canAdmin) | delete `id, cardId, workspaceId` | — | `{card, rev}` | comments delete (mentions/reactions cascade); commentCount−1; rev; activity `comment.deleted` | — |
| PUT | /site-api/comments/:id/reactions | card-detail.ts:1190 | requireAuth | viaCard write | reaction keyed (commentId, me, emoji) | emoji (isEmoji) | `{reactions[]}` counts+mine only | comment_reactions insert (≤20 distinct emoji/comment → 409, check-then-insert); NO rev bump, no activity | — |
| DELETE | /site-api/comments/:id/reactions | card-detail.ts:1207 | requireAuth | viaCard remove | `comment_reactions WHERE commentId, userId=me, emoji` | emoji | `{reactions[]}` | comment_reactions delete | — |
| POST | /site-api/cards/:id/attachments/link | card-detail.ts:1220 | requireAuth | cardCtx write | attachment created with ctx ws/card | url https only, no userinfo, ≤500; name ≤200 (default hostname) | 201 `{card, rev, attachment}` | attachments insert (cap 50 ready/card → 409); attachmentCount; rev; activity `attachment.added` | — |
| POST | /site-api/cards/:id/attachments/upload | card-detail.ts:1241 | requireAuth | cardCtx write | attachment row with ctx ws/card, uploadedBy=me | name 1-200 (sanitised); contentType ∈ ALLOWED_FILE_TYPES minus BLOCKED (svg, html, xhtml, js, xml); size 1..250 MB and ≤ plan `maxFileBytes` (413) | 201 `{attachmentId, upload{…platform one-time URL}}` | platform `createUpload` (private file); attachments insert ready=false | ≤10 unfinished uploads/user/h (DB count) → 429; cap 50/card |
| POST | /site-api/attachments/:id/complete | card-detail.ts:1281 | requireAuth | uploader only (404 otherwise); viaCard write | row `card.board ∈ boardReachable`; flip `id, workspaceId, cardId, ready=false` | — | `{card, rev, coverAttachmentId, attachment}` or `{ok}` | platform `completeUpload`; attachments ready=true; `workspaces.storage_used_bytes += size`; attachmentCount; first image → `cards.cover_file_id`; rev; activity `attachment.added`; terminal platform error → row deleted; ws gone → platform `deleteFile` | — |
| GET | /site-api/attachments/:id/view | card-detail.ts:1329 | requireAuth | viaCard read | row `card.board ∈ boardReachable`, ready, fileId | `download=1` | 302 to 5-min platform link; inline only png/jpeg/gif/webp/avif/pdf; `Cache-Control: private, max-age=60` when inline | platform `fileUrl` | — |
| PATCH | /site-api/attachments/:id | card-detail.ts:1345 | requireAuth | viaCard write; uploader or board admin | update `id, cardId, workspaceId` | name 1-200 | `{card, rev, name}` | attachments rename; rev; activity `attachment.renamed` | — |
| DELETE | /site-api/attachments/:id | card-detail.ts:1364 | requireAuth | viaCard remove; uploader or board admin | delete `id, cardId, workspaceId` (re-read under lock) | — | `{card, rev}` | attachments delete (AFTER DELETE trigger returns storage_used_bytes; file_deletions outbox); cover cleared; attachmentCount; rev; activity `attachment.removed`; platform `deleteFile` after commit | — |
| PUT | /site-api/cards/:id/cover | card-detail.ts:1396 | requireAuth | cardCtx write | attachment `id, workspaceId, cardId, ready, fileId not null`, image type | attachmentId int/null | `{card, rev, coverAttachmentId}` | cards.cover_file_id; rev; activity `card.cover` | — |

#### card-templates.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/workspaces/:id/card-templates | card-templates.ts:135 | requireAuth | membership (viewer+; guests 404) | `card_templates WHERE workspaceId, kind='card'` take 50 | — | items {id, name, payload (title, description, priority, estimate, checklists, label names), mine, createdAt}, max, canManage. No person data | none | — |
| POST | /site-api/workspaces/:id/card-templates | card-templates.ts:144 | requireAuth | membership rank ≥ member; ws not read-only | create with workspaceId | name 1-80; payload strict (title ≤200, description ≤20000, priority enum, estimate range, ≤20 checklists × ≤100 items ≤300 chars, ≤200 items total, ≤20 labels ≤40) | 201 `{item}` | card_templates insert under advisory lock (ws, 7101); cap 50/ws → 409 | — |
| POST | /site-api/cards/:id/save-template | card-templates.ts:153 | requireAuth | cardCtx write + ws rank ≥ member (guest 403); private/Inbox card needs `sharePrivate:true` (409 `template_private_board`) | card read `id, boardId, workspaceId` | name 1-80; sharePrivate bool | 201 `{item}` | card_templates insert (cap 50) | — |
| POST | /site-api/cards/:id/apply-template | card-templates.ts:200 | requireAuth | cardCtx write; guest → 404 | template `id, workspaceId=ctx.ws, kind='card'`; labels matched on `boardId, workspaceId` | templateId int | `{card, rev}` | fills EMPTY desc/priority/estimate; checklists + items createMany (≤20 checklists/card → 409); card_labels; rev; activity `card.template_applied` | — |
| DELETE | /site-api/card-templates/:id | card-templates.ts:250 | requireAuth | author or ws admin+ (403); read-only ws allowed | template `workspace.archivedAt null AND workspace.members some me`; delete `id, workspaceId, kind` | — | `{ok}` | card_templates delete | — |

#### card-fields.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/boards/:id/field-values | card-fields.ts:134 | requireAuth | board read (accessSelect + resolveAccess) | board `boardReachable`; values `workspaceId, field.boardId, card.workspaceId/boardId, archivedAt null` | `after` card id; `since` `\d{1,15}` rev | fields[], values {cardId:{fieldId:value}}, rev, nextAfter / changed[] / reset. No person data | none; pages of ≤5000 values, delta ≤250 cards | — |
| POST | /site-api/boards/:id/fields | card-fields.ts:191 | requireAuth | boardWrite (canWrite, not archived, not read-only) | create with ctx ws/board | name 1-40; type ∈ FIELD_TYPES; options ≤30 (dropdown only) name 1-40 + hex | 201 `{field, rev}` | custom_fields (+options) insert (cap 20/board → 409); rev; activity `field.created` | — |
| PUT | /site-api/boards/:id/fields/order | card-fields.ts:219 | requireAuth | boardWrite | `custom_fields WHERE board_id, workspace_id`; full-list match else 409 stale | ids[] 1-20 unique | `{ids, rev}` | custom_fields.position; rev; activity `field.reordered` | — |
| PATCH | /site-api/fields/:id | card-fields.ts:240 | requireAuth | boardWrite on the field's board | field `board ∈ boardReachable`; update `id, boardId, workspaceId` | name 1-40 | `{field{id,name}, rev}` | rename; rev; activity `field.renamed` | — |
| DELETE | /site-api/fields/:id | card-fields.ts:255 | requireAuth | boardWrite (read-only ws REFUSED) | same | — | `{rev}` | custom_fields delete (values/options cascade); rev; activity `field.deleted` (no card restamp) | — |
| POST | /site-api/fields/:id/options | card-fields.ts:268 | requireAuth | boardWrite | field `id, boardId, workspaceId`, type dropdown | name 1-40; colorHex | 201 `{option, rev}` | custom_field_options insert (cap 30 → 409); rev | — |
| PATCH | /site-api/field-options/:id | card-fields.ts:287 (optionWrite :392) | requireAuth | boardWrite | option `field.board ∈ boardReachable`; update `id, fieldId, workspaceId` | name and/or colorHex | `{option, rev}` | update; rev (no activity) | — |
| DELETE | /site-api/field-options/:id | card-fields.ts:288 | requireAuth | boardWrite | same | — | `{rev}` | delete (card_field_values.option_id SET NULL); rev | — |
| POST | /site-api/cards/:id/copy | card-fields.ts:291 | requireAuth | cardCtx write | src `id, boardId, workspaceId`; lane `id, board_id, workspace_id, archived_at null, card_count+1 ≤ 500` | — | 201 `{cardId, rev}` | cards insert (title "(copy)", new number via reserveCardNumbers) + labels, members (copied as-is, not re-checked), field values, checklists/items; lanes.card_count; rev; activity `card.created` | — |
| PUT | /site-api/cards/:id/fields/:fieldId | card-fields.ts:343 | requireAuth | cardCtx write | field `id, boardId=ctx.board, workspaceId`; option `fieldId, workspaceId` | value by type: text ≤200, number finite \|x\|≤1e12, date, bool, option id; null clears | `{card, rev}` | card_field_values upsert/delete; rev; activity `card.field_set` | — |

#### card-recurrence.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/cards/:id/recurrence | card-recurrence.ts:60 | requireAuth | cardCtx read | `card_recurrences WHERE cardId, workspaceId` | — | `{recurrence: {frequency, interval, startOn, endsOn, nextRunOn, lastRunOn, enabled} \| null}` | none | — |
| PUT | /site-api/cards/:id/recurrence | card-recurrence.ts:68 | requireAuth | cardCtx write; Inbox card → 409 | upsert by cardId (ws, board from ctx) | frequency daily/weekly/monthly; interval 1-99; startOn ≥ today UTC; anchorOn ≤ startOn; endsOn ≥ start (lib/recurrence checkRule) | `{card, rev, recurrence}` | card_recurrences upsert (cap 200 enabled/ws under advisory lock (ws,7104) → 409); rev; activity `card.recurrence_set`; copies made later by `recurring-cards` job | — |
| DELETE | /site-api/cards/:id/recurrence | card-recurrence.ts:105 | requireAuth | cardCtx remove (allowed read-only) | delete `cardId, workspaceId` | — | `{card, rev, recurrence:null}` | delete; rev; activity `card.recurrence_removed` | — |

#### card-move-board.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| POST | /site-api/cards/:id/move-to-board | card-move-board.ts:104 | requireAuth | cardCtx write on source + `targetFor`: boardAccessGated canWrite on target, same workspace, not archived, not read-only, not an Inbox (404), open lane of target; same board → 422 | card update `id, boardId=src, laneId=from, workspaceId, archivedAt null`; both boards locked in id order | boardId, laneId ints; afterId int/null | `{ok, boardId, laneId, position, number, rev, sourceRev}` | cards (board, lane, position, new number, import ids cleared); lanes card_count both (cap 500 → 409); card_board_exits insert; card_field_values + card_recurrences deleted; card_labels remapped by name; card_members / card_watchers / checklist assignees / notifications of people with no seat on target removed; notifications.board_id updated; activity `card.moved` on both boards; 2 rev bumps; after response `notifyWatchers card_moved`. Flows NOT run | — |
| POST | /site-api/cards/:id/copy-to-board | card-move-board.ts:209 | requireAuth | cardCtx READ on source (private/Inbox source + different board needs canWrite → 403) + targetFor write on target | src `id, boardId, workspaceId, archivedAt null`; target as above | boardId, laneId | 201 `{cardId, number, boardId, laneId, rev}` | cards insert + labels by name + assignees with seat on target + checklists (unticked); card_watchers (actor); lanes.card_count (cap 500); rev on target; activity `card.created` | — |

#### card-bulk.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/boards/:id/labels | card-bulk.ts:229 | requireAuth | boardFor read | `labels WHERE boardId, workspaceId` take 50 | — | items {id, name, colorHex} | none | — |
| POST | /site-api/boards/:id/cards/bulk | card-bulk.ts:241 | requireAuth | boardFor write (canWrite, not archived, not read-only); assign target: active ws member with seat (seatFilter) | every id must be `id IN cardIds, boardId, workspaceId` read under the board lock (else 404 whole request); all writes carry `board_id, workspace_id` | cardIds 1-50 unique ints; action ∈ move(laneId) / archive / restore / label_add, label_remove(labelId) / assign, unassign(userId) / set_due(dueDate\|null) / set_priority(enum); ifUnchangedSince `\d{1,18}` (undo) | `{changed, rev, skipped?, undo?[] ≤8 steps}` | ONE statement per action: cards (lane/position/archived_at/due_date/priority/updated_rev), lanes.card_count (cap 500 → 409), card_labels, card_members + card_watchers (cap 50 assignees → 409); ONE activity `cards.bulk` (meta cardIds); rev; after response: one `assigned` notification; `runFlows` for moved cards (engine batch 20) | — |

#### saved-filters.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/boards/:id/saved-filters | saved-filters.ts:238 | requireAuth | boardAccess (any) | `saved_filters WHERE boardId, workspaceId AND (userId=me OR scope='board')` take 50 | — | items {id, name, filter (ids only), scope, mine, author{name} (shared only; current ws members only), createdAt}, max, maxShared, canShare, canAdmin. PERSON: author name | none | — |
| POST | /site-api/boards/:id/saved-filters | saved-filters.ts:255 | requireAuth | boardAccess; scope `board` needs canWrite; not archived; not read-only | create with ws/board; shared: label ids ∈ this board, member ids ∈ ws members | name 1-60; filter strict (text ≤80, labelIds/memberIds ≤20, dues enum, dueFrom/To dates, status, priority, match); scope private/board | 201 `{item}` | saved_filters insert under advisory locks (user,board) and (board,7101); caps 20 own/board, 30 shared/board → 409 | — |
| PATCH | /site-api/saved-filters/:id | saved-filters.ts:286 | requireAuth | visible (mine or shared) + boardAccess; author or board admin; sharing needs canWrite; not archived/read-only | `id, workspaceId, boardId, (userId=me OR scope=board)` | name 1-60; scope | `{item}` | update; shared cap 30 | — |
| DELETE | /site-api/saved-filters/:id | saved-filters.ts:321 | requireAuth | author or board admin (always allowed) | same | — | `{ok}` | delete | — |

#### import-export.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| POST | /site-api/workspaces/:id/import/trello/dry-run | import-export.ts:528 | requireAuth | membership rank ≥ member (viewer 403, guest 404) | membership | lanes, labels ≤1000; cards, maxLaneCards ≤100000; checklists, comments ≤1e6 (ints) | `{canImport, problems[], limits, counts}` | none (read) | reports board 20/user/ws/h |
| POST | /site-api/workspaces/:id/import/trello/start | import-export.ts:556 | requireAuth | membership rank ≥ member; ws not read-only; plan open-board limit (`boardLimitReached` under ws lock) | import record `audit_events WHERE actorUserId=me, action='board.import_started', targetId=importId` | importId `[A-Za-z0-9-]{8,40}`; name 1-80; lanes ≤50 (checkLanes); labels ≤50 (name ≤40, hex); totalCards ≤5000 | 201 `{board{id}, lanes map, labels map, resumed}` (200 on resume) | boards insert (private), board_members (importer admin), lanes, labels, audit_events `board.import_started` (meta id maps), activity `board.created`; idempotent per importId (advisory lock user+hashtext(importId)) | 20 boards created/user/ws/h (DB count) → 429 |
| POST | /site-api/boards/:id/import/trello/cards | import-export.ts:630 | requireAuth | boardAccess canWrite, not archived, not read-only; import record must be MINE and for this board/ws | cards `boardId, importId, externalId` (unique) | importId; cards 1-40 (≤48 KB) each checkCard: title ≤200, desc ≤10000, due date, labels ≤50 ext ids, ≤20 checklists × ≤100 items ≤300, ≤20 comments (by ≤80, text ≤2000, at parseable), ≤10 links https only ≤500 | `{created, skipped, rev}` | cards createMany (skipDuplicates), lanes.card_count (cap 500 → 409 rollback), card_labels, checklists+items, comments (author = importer, "Imported comment by <Trello name>"), link attachments, activity per card; rev; total ≤ announced totalCards | 300 card-creating chunks/user/h (soft, Site Cache) → 429 |
| GET | /site-api/boards/:id/export.json | import-export.ts:778 (exportResponse :476) | requireAuth | boardAccess canAdmin (board admin or ws owner/admin) else 403 | every read `workspace_id + board_id` (cards keyset per lane), children `workspace_id + card_id IN batch` | — | streamed JSON `lanefold.board.v1`: board name/visibility/archived, labels, lanes → cards (≤5000; incl. archived) with description, label names, assignee NAMES, checklists (assignee names), comments (≤200/card, author NAME, text), attachments {name, url (links only; file links never)}, truncated. PERSON: names only | audit_events `board.exported` | 20 exports/user/h (audit_events count) → 429 + Retry-After 600 |
| GET | /site-api/boards/:id/export.csv | import-export.ts:779 | requireAuth | same | same | — | streamed CSV (BOM, formula-safe `csvRow`), one row per card: lane, id, title, description, labels, priority, assignee names, dates, flags, checklist counts, comment count, attachment urls/names, createdAt, number | audit_events `board.exported` | same 20/user/h |

**Route count group B:** card-detail 32, card-templates 5, card-fields 10, card-recurrence 3, card-move-board 2, card-bulk 2, saved-filters 4, import-export 5 = **63**.

**Limits found in group B (file:line):** comments 20/author/min (card-detail.ts:51,1099); unfinished uploads 10/user/h (card-detail.ts:51,1254); reminder jobs 120/user/h soft (card-detail.ts:76); attachments 50/card, checklists 20/card, items 100/checklist, 20 items/request, assignees 50/card, labels 50/board, mentions 10/comment (card-detail.ts:51); reactions 20 distinct emoji/comment (card-detail.ts:575); file size ≤ plan maxFileBytes, ceiling 250 MB (card-detail.ts:476,1249; lib/file-limits.ts:7); no storage quota on any plan (storage_used_bytes counted only, entitlements.ts:13); card templates 50/ws (entitlements.ts:381); custom fields 20/board, 30 options/field (field-shapes.ts:6); repeating cards 200 enabled/ws (lib/recurrence.ts:14); cards per lane 500 (entitlements.ts MAX_CARDS_PER_LANE); bulk 50 cards, undo ≤8 steps (card-bulk.ts:59,65); saved filters 20 own + 30 shared per board (saved-filters.ts:33-35); import: 20 boards/user/ws/h, 300 chunks/user/h soft, 5000 cards, 50 lanes, 50 labels, 40 cards/chunk (import-export.ts:49,138; lib/trello-import.ts:12-38); export 20/user/h, ≤5000 cards, ≤200 comments/card (import-export.ts:50-55).


### Endpoints C: chat, search, notifications, mail settings, user search (40 routes)

Common: all mounted at `/site-api` root via `app.ts`; global `sameOrigin` + `csrf` on writes, `bodyLimit` 64 KB. `requireConversation(need)` (chat.ts:253) = `conversationAccess()` (chat.ts:167): ONE query INNER JOIN `workspace_members` (viewer) + `workspaces.archived_at IS NULL`; channel → any ws member reads, write rank>=member, moderate rank>=admin, archived channel read-only; dm/group → needs `conversation_members` row; board chat → `resolveBoardRole` (private needs seat or ws owner/admin; another's Inbox never; archived board read-only). Board guests (seat, no ws membership) never reach any chat (404). Missing/other tenant → 404. Read-only plan (`getEntitlements().readOnly`) → 409 `workspace_read_only` on writes. Soft limits = `softCheck` on Site Cache (non-atomic, fails open; src/server/soft-limit.ts). People are `{id,name}` only, never email, unless noted.

#### chat.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GET | /site-api/chat/pulse | chat.ts:822 | requireAuth | any user | `conversation_members.user_id=me` JOIN `workspace_members` me JOIN live ws; drops archived channels, Inbox board chats, private board chats w/o seat unless ws owner/admin (chat.ts:792) | — | items[{conversationId, workspaceId, lastSeq, editRev, lastReadSeq, unread, muted}] cap 200 | none (read) | — (polled ~2-3 s) |
| GET | /site-api/workspaces/:id/conversations | chat.ts:838 | requireAuth | ws role >= viewer | channels `workspaceId, kind=channel, archivedAt null`; mine: `conversation_members user=me, ws` (dm/group/board), board chats re-filtered by visibility (inbox_of null; private needs seat unless rank>=admin) | — | items[{id, kind, name, boardId, peer{id,name}, lastSeq, unread, joined, muted}] (peer name = person data) cap 100+100 | none | — |
| POST | /site-api/workspaces/:id/conversations | chat.ts:889 | requireAuth | ws >= viewer; channel/group need >= member (403) | userIds must all be `workspace_members` of `:id`; DM key `min:max` unique per ws | kind channel/group/dm; name 1-80 (not dm, control chars→space); userIds 1..40 ints (dm exactly 1) | conversation{id,kind,name,boardId,peer{id,name},lastSeq,unread,joined,muted}; 201 new / 200 existing | INSERT `conversations` + `conversation_members` (tx); #general via advisory lock 4001; existing DM re-adds both members (`skipDuplicates`, marker=lastSeq); audit `chat.channel_created` | DM+group: 30/h per user per ws (DB count, chat.ts:674); channels (non-admin): 5/h, 10 total per creator; 50 live channels per ws; read-only 409 |
| GET | /site-api/boards/:id/conversation | chat.ts:1015 | requireAuth | `boardAccess` (any board role), guest → 404 | board via `boardAccess`; conversation `boardId, kind=board` dropped unless same ws | — | conversation{…, canWrite} or null + canWrite | none (read only) | — |
| POST | /site-api/boards/:id/conversation | chat.ts:1030 | requireAuth | `boardAccess` (any role, viewer too), guest → 404 | as above; create `workspaceId=access.workspaceId` | — | conversation{…, canWrite}; 201 created / 200 | INSERT `conversations` kind=board (unique board_id; race → re-read); upsert `conversation_members` (marker 0) | — (idempotent) |
| GET | /site-api/conversations/:id/messages | chat.ts:1055 | requireAuth | requireConversation('read') | `conversationId, workspaceId, parentId (null or thread)` keyset on seq | query before/after (seq 1..15 digits), parent (bigint), limit 1..50 | items[{id, conversationId, seq, sender{id,name}, kind, body (''), parentId, replyCount, edited, deleted, pinned, mentions[ids], mentionNames[names], cardIds, files[{id,name,contentType,size}], numberRefs{n:{id,boardId,title}}, reactions[{emoji,count,mine}], createdAt}], nextBefore, more, lastSeq, editRev, lastReadSeq, canWrite, canModerate, archived. Person data: sender + mention names | none (read; no join) | — |
| POST | /site-api/conversations/:id/messages | chat.ts:1096 | requireAuth | requireConversation('send') (canWrite; read-only checked in route) | every write carries `conversation_id AND workspace_id`; parent must be top-level live msg of this conv; files must be `uploaded_by=me, ws, ready, card_id/message_id null, not a board bg`; mentions filtered by `mentionable()` + must appear as `@Name` in body; cardIds filtered by `linkableBoardWhere` | body 1..4000 (control chars stripped; may be '' with files), clientId `[A-Za-z0-9_-]{8,40}` required, parentId bigint?, mentions <=20, cardIds <=10, attachmentIds <=CHAT_FILES_PER_MESSAGE, lastSeenSeq int? | message{…as above} 201; replay of same clientId by same sender → 200 same message; other sender's key → 409 | ONE CTE: `conversations.last_seq++`/updated_at (+edit_rev on reply), INSERT `messages`, `message_mentions`, `message_card_refs`, UPDATE `attachments.message_id`, parent `reply_count++`, upsert sender `conversation_members` marker. After response: `notify()` kind `message_mention` (named + `@all` via `notifyEveryone`, <=200 read, notify caps 20/actor/h, 200/h, 100 recipients) | 20/min + 300/h per user across all convs (exact DB count on messages(sender_id, created_at)); 429 + Retry-After; read-only 409 |
| POST | /site-api/conversations/:id/read | chat.ts:1252 | requireAuth | requireConversation('read') | upsert own `conversation_members` (conv, me, ws), marker only moves forward, clamped to lastSeq | seq int >= 0 | {lastReadSeq, unread} | upsert `conversation_members` (joins channel/board chat) | soft 300/min (`chat-read`); over limit = silent no-op (200) |
| PUT | /site-api/conversations/:id/mute | chat.ts:1263 | requireAuth | requireConversation('read') | own row (conv, me, ws) | — | {muted:true} | upsert `conversation_members.muted_at` | soft 30/min (`chat-mute`) → 429 |
| DELETE | /site-api/conversations/:id/mute | chat.ts:1276 | requireAuth | requireConversation('read') | `conversationId, workspaceId, userId=me` | — | {muted:false} | UPDATE `conversation_members.muted_at=null` | soft 30/min |
| PUT | /site-api/conversations/:id/archive | chat.ts:1293 | requireAuth | read + ws rank >= admin; channel only (else 404) | `id, workspaceId, kind=channel, archivedAt null` | — | {archived:true} | UPDATE `conversations.archived_at`; audit `chat.channel_archived` | — (not read-only gated) |
| DELETE | /site-api/conversations/:id/archive | chat.ts:1305 | requireAuth | read + ws rank >= admin; channel only | same, `archivedAt not null` | — | {archived:false} | UPDATE archived_at=null; audit `chat.channel_restored` | 50 live channels cap; read-only 409 |
| GET | /site-api/conversations/:id/members | chat.ts:1329 | requireAuth | requireConversation('read') | dm/group: `conversation_members` (conv, ws) JOIN current `workspace_members`; channel/board → scope only | — | {scope, items[{id, name, role}]} <=41 (names = person data) | none | — |
| GET | /site-api/workspaces/:id/chat-people | chat.ts:1350 | requireAuth | ws >= viewer (guest 404) | `workspace_members.workspace_id=:id` | — | items[{userId, name, role, isMe}] <=500, truncated (names; includes non-active statuses) | none | — |
| PATCH | /site-api/messages/:id | chat.ts:1366 | requireAuth | own message (`sender_id=me`) + conversation canWrite (archived → 403) | msg by id+sender, then `conversationAccess`; UPDATE where `id, conversation_id, workspace_id, sender_id=me, deleted_at null, kind=user` | body 1..4000; mentions? <=20; cardIds? <=10 (absent=keep) | message{…} | UPDATE `messages.body_md, edited_at`; diff `message_mentions`, `message_card_refs`; `edit_rev++`; after response notify newly named (`message_mention`) | soft 60/min (`chat-edit`); read-only 409 |
| DELETE | /site-api/messages/:id | chat.ts:1434 | requireAuth | own (any time, even read-only ws) or canModerate (channel: ws admin+; board chat: board admin); system msgs 403; archived conv 403 | `id, conversation_id, workspace_id, deleted_at null` | — | {ok:true} | soft delete: body_md='', deleted_at, pinned_at null; DELETE `message_mentions`, `message_card_refs`, `message_reactions`, `attachments` (triggers return bytes, queue file deletion); `edit_rev++`; parent `reply_count--`; audit `chat.message_deleted` (moderator only, meta senderId) | soft 60/min (`chat-edit`); moderator delete read-only 409 |
| PUT | /site-api/messages/:id/reactions | chat.ts:1486 | requireAuth | conversation canWrite; live msg | `message_reactions` (message_id, user_id=me) | emoji: 1-16 chars, pictograph only | {reactions[{emoji,count,mine}]} | DELETE my other emoji + INSERT (skipDuplicates; PK message,user); `edit_rev++` | soft 120/min (`chat-react`); 20 distinct emoji/msg; read-only 409 |
| DELETE | /site-api/messages/:id/reactions | chat.ts:1514 | requireAuth | conversation canWrite | `messageId, userId=me, emoji` | emoji | {reactions[...]} | DELETE `message_reactions`; `edit_rev++` | soft 120/min; read-only 409 |
| PUT | /site-api/messages/:id/pin | chat.ts:1528 | requireAuth | dm/group: canWrite; channel/board: canModerate | `id, conversationId, workspaceId, deletedAt null` | — | {pinned:true} | UPDATE `messages.pinned_at`; `edit_rev++` | soft 60/min (`chat-pin`); read-only 409 |
| DELETE | /site-api/messages/:id/pin | chat.ts:1529 | requireAuth | same | same | — | {pinned:false} | UPDATE pinned_at=null; `edit_rev++` | soft 60/min; read-only 409 |

#### chat-extras.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GET | /site-api/conversations/:id | chat-extras.ts:60 | requireAuth | `conversationAccess` (read) | conv `id, workspace_id`; DM peer from dm_key | — | conversation{id, workspaceId, kind, name, boardId, peer{id,name}, lastSeq, unread, joined, muted, canWrite, canModerate, archived} | none (does not join) | — |
| GET | /site-api/workspaces/:id/members/search | chat-extras.ts:106 | requireAuth | ws >= viewer | `workspace_members.workspace_id`, `users.status='active'`, name prefix / word prefix ILIKE (escaped) | q <= 40 | items[{userId, name, isMe}] <= 20 (names) | none | — |
| GET | /site-api/cards/refs | chat-extras.ts:129 | requireAuth | ws membership in SQL | `cards` JOIN live ws JOIN `workspace_members` me; Inbox only own; private needs ws owner/admin or seat (archived cards/boards NOT excluded) | ids=1..20 card ids | items[{id, number, title, boardId, boardName, done}] | none | — |
| POST | /site-api/messages/:id/card | chat-extras.ts:152 | requireAuth | conversation canWrite + lane's `boardAccess` canWrite, board not archived | lane `id, archivedAt null` and same ws as conversation; tx writes carry `board_id, workspace_id` | laneId int; title? 1..CARD_TITLE_MAX | {card{id, boardId, laneId, title}, messageId, rev} 201 | tx: `boards.rev++`, lock message, `lanes.card_count++` (cap MAX_CARDS_PER_LANE), `reserveCardNumbers`, INSERT `cards` (desc from message + source label), `activity` card.created, `message_card_refs`, conv `edit_rev++` | 10 cards per message; lane cap; read-only 409; no per-user rate limit |

#### chat-files.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| POST | /site-api/conversations/:id/attachments | chat-files.ts:71 | requireAuth | requireConversation('send') | row stamped `workspaceId=access.workspaceId, uploadedBy=me` | name 1..200 (\\ / " ctrl → _), contentType in CHAT_FILE_TYPES, size 1..CHAT_FILE_MAX_BYTES and <= plan `maxFileBytes` (413) | {attachmentId, upload} 201 (one-time upload URL) | platform `createUpload` (private); INSERT `attachments` ready=false | 10 unconfirmed/h + 20 unsent per user (DB, 429); read-only 409; no storage quota (by design, entitlements.ts:13) |
| POST | /site-api/chat/attachments/:id/complete | chat-files.ts:109 | requireAuth | uploader only, still ws member | `id, uploaded_by=me, card_id/message_id null, file_id not null, not a board bg` | — | {attachment{id,name,contentType,size}} | platform `completeUpload`; UPDATE `attachments.ready=true`; `workspaces.storage_used_bytes += size` (tx, live ws); terminal errors / removed member → DELETE row (trigger queues file deletion); entitlements cache cleared | — (idempotent: second confirm no-op) |
| DELETE | /site-api/chat/attachments/:id | chat-files.ts:149 | requireAuth | uploader only, unsent | same as above | — | {ok:true} | DELETE `attachments` (triggers return bytes, queue file delete); entitlements cache cleared | — |
| GET | /site-api/chat/attachments/:id/view | chat-files.ts:161 | requireAuth | `conversationAccess` read of the message's conversation | attachment `ready, file_id, message_id not null, message.deleted_at null`, ws must match | ?download=1 | 302 to platform 5-min signed URL (inline only for CHAT_INLINE_TYPES) | platform `fileUrl` | — |

#### search.ts (no "inbox" routes here: Inbox is only a filter `boards.inbox_of` in the SQL)

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GET | /site-api/workspaces/:id/search | search.ts:111 | requireAuth | `membership()` (live ws, any role; guests 404) | cards/boards: `workspace_id=:id`, not archived (card, lane, board), Inbox only own, private only ws owner/admin or seat; people: `workspace_members` + `status=active` | q trimmed, <= 80, < 2 chars = empty unless card number; description ILIKE only q >= 3; before=card id keyset | {cards[{id, number, title, boardId, boardName, laneName, dueDate, completed, priority}] <=20, boards[{id,name,visibility}] <=8, people[{id,name,role}] <=8 (names), nextBefore} | none | soft 90/min per user (`search`) → 429 |
| GET | /site-api/my-day | search.ts:218 | requireAuth | any user | `card_members.user_id=me` JOIN `workspace_members` me, live ws, not archived, done <1 day, Inbox only own, private needs owner/admin or seat (cards on boards where I am only a GUEST are not listed) | today=YYYY-MM-DD within ±2 days | {today, truncated, items[{id, number, title, priority, dueDate, group, workspaceId, workspaceName, boardId, boardName, laneName, completed}]} <=200 | none | — |

#### notifications.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GET | /site-api/notifications | notifications.ts:123 | requireAuth | own rows | `user_id=me`, ws where I am member and ws live; per-row `visibleSql` (board: Inbox own, private needs seat/owner/admin; conv: channel ok, board chat follows board, dm/group need member row) | before=bigint cursor, unread=1, workspaceId? | items[{id, workspaceId, kind, actor{id,name}, boardId, cardId, conversationId, read, createdAt, digest{due,overdue,mentions}}] <=20 (scan 100), nextBefore | none | — |
| GET | /site-api/notifications/unread-count | notifications.ts:205 | requireAuth | own | `user_id=me, read_at null, id > notifications_seen_id`, scan 5000, visible, live ws | — | {count<=99, more} | none | — (polled ~30 s) |
| POST | /site-api/notifications/seen | notifications.ts:237 | requireAuth | own | `notifications.user_id=me` max(id); `user_profiles.user_id=me` | — | {ok} | upsert `user_profiles.notifications_seen_id` | — |
| POST | /site-api/notifications/read-all | notifications.ts:252 | requireAuth | own | `userId=me, readAt null, [workspaceId]` | workspaceId? (number) | {updated} | UPDATE `notifications.read_at` | — |
| POST | /site-api/notifications/:id/read | notifications.ts:273 | requireAuth | own (other's id → 404) | `id, userId=me, readAt null` | id bigint | {id, read:true} | UPDATE `notifications.read_at` | — |

#### notification-email.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GET | /site-api/notification-email | notification-email.ts:33 | requireAuth | own | `user_profiles.user_id=me` | — | {mode off/digest/immediate, available (RESEND configured)} | none | — |
| PATCH | /site-api/notification-email | notification-email.ts:37 | requireAuth | own | upsert `user_profiles` user=me | mode in off/digest/immediate | {mode, available} | upsert `user_profiles.email_notify_mode` (+ `email_notify_cursor` = newest notification when turning on; `emailNotifiedAt` kept) → feeds notification-email job | — |

#### morning-digest.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GET | /site-api/morning-digest | morning-digest.ts:37 | requireAuth | own | `user_profiles.user_id=me` | — | {hour, timezone, mailConfigured, emailOn} | none | — |
| PATCH | /site-api/morning-digest | morning-digest.ts:41 | requireAuth | own | upsert `user_profiles` user=me | hour MIN_HOUR..MAX_HOUR (5..12) or null; timezone? valid IANA | {hour, timezone, mailConfigured, emailOn} | upsert `user_profiles.digest_hour/digest_tz` → feeds morning-digest job (in-app digest row + email if notify mode on) | — |

#### user-search.ts

| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GET | /site-api/user-search | user-search.ts:49 | requireAuth | site permission `site:user:read` (CORE.USER_READ) | all users (site-wide admin list); q matches name; email substring match ONLY for site owner role (excludes owner placeholder) | before=id, q <= 254, status active/suspended | {users[{id, email (owner/self: full; other admins: masked `maskEmail`; site owner account ''), platformOwner, name, status, emailVerified, roles[slug], createdAt, lastLoginAt, twoFactor}] 25/page, nextBefore}. PERSON DATA: email, name, last login | none | — |

Route count: chat.ts 20, chat-extras.ts 4, chat-files.ts 4, search.ts 2, notifications.ts 5, notification-email.ts 2, morning-digest.ts 2, user-search.ts 1 = **40**.


### Endpoints D: workspace membership, settings, audit, billing, checkout, flows, misc

Scope: `src/server/routes/{members,workspace-settings,workspace-audit,billing,checkout,account-preflight,site,flows}.ts`, inline routes in `src/server/app.ts`, dev-file routes in `src/server/files.ts`. Every path is prefixed `/site-api`.
Middleware on every route except `/checkout/*` and `/dev-files/*` (`app.ts:73-84`): `previewCookies` → `sameOrigin` → `csrf` → `bodyLimit 64 KB` → `syncPermissions`. `/checkout/*` is mounted before `csrf`. It has its own `bodyLimit 8 KB` and `formCsrf` (`checkout.ts:148-149`). `/dev-files/*` sits after `sameOrigin` and has no csrf.
Workspace guard `requireWorkspaceRole(min)` (`workspaces.ts:76`): if the user is not a member, the workspace is archived or the id is bad, the route answers 404. If the role is below `min`, it answers 403. Membership is read per request (`workspaces.ts:50`, `archivedAt: null` in the where).
Cache: `members.ts:455-456` sets `private, no-store` on `/workspaces/*` and `/invites/*`. `workspace-settings.ts:95-96` does the same on `/workspaces/*` and `/preferences`. Flows use `noStore`. Other headers are listed per row.
Soft limits (`soft-limit.ts`) live in the Site Cache. The pattern is read-then-write, so it is not atomic and **fails open** when the cache is unreachable (`soft-limit.ts:7-10`).

**Route count: 44.** members 12, workspace-settings 7, workspace-audit 1, billing 9, checkout 3 + memberships 2, account-preflight 1, site 1, flows 4, app.ts inline 2, dev-files 2.

#### src/server/app.ts (inline)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/health | app.ts:87 | none | — | — | — | `{ok, preview, database, auth, siteKey}` booleans only. No Cache-Control header (measured on :4399) | none | — |
| GET | /site-api/me | app.ts:98 | none (`getViewer` and `getAccess` run; works signed out) | — | the session's own viewer | — | `{viewer, roles, abilities}`. The viewer includes the person's **own email and name**. `private, no-store` | none | — |

#### src/server/routes/members.ts
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/workspaces/:id/members | members.ts:459 | withViewer+requireAuth | ws **viewer**+ | raw SQL `m.workspace_id = ${workspaceId}`. Keyset on `user_id > after`, LIMIT 51 | query `after` (id) | `items[{userId, **name**, email?, maskedEmail?, role, joinedAt, isMe, canManage}]`, `nextAfter`, `me.role`. **Full email** only for the viewer's own row, or for every row when the viewer holds site `site:user:read` scope `all`. **Masked email** (`m•••@•••.tld`) for ws admin/owner. Names go to every member, viewers included | none | — |
| PATCH | /site-api/workspaces/:id/members/:userId | members.ts:530 | withViewer+requireAuth | ws **admin**+. `canManageMember(actor,target)`: owner is untouchable, an admin may manage only member/viewer. `canGrant`: never `owner`, never above the actor's own role. Cannot change own role (409) | the target is read with `membership(db, ws, target)`. The update is conditional `{workspaceId,userId,role:target.role}`, so a race gives 409 | json `{role}` ∈ viewer/member/admin | `{userId, role}` | `workspace_members.role`. When demoted to viewer, `board_members.role`→viewer in the same tx. Audit `workspace.member.role_changed` {userId,from,to} | — |
| DELETE | /site-api/workspaces/:id/members/:userId | members.ts:590 | withViewer+requireAuth | ws **admin**+ and `canManageMember`. Self → 409 `use_leave` | tx with `SELECT … FOR UPDATE` on the workspace row. Delete is scoped `{workspaceId,userId,role}` | — | `{removed:true}` | `removeFromWorkspace` (members.ts:187): delete `workspace_members`. `workspaces.member_count`−1. Upsert `workspace_removals`. Delete `board_members`, `card_members`, `conversation_members`, `notifications` (all scoped by workspaceId+userId). Entitlements memo cleared. Audit `workspace.member.removed` | — |
| POST | /site-api/workspaces/:id/leave | members.ts:625 | withViewer+requireAuth | ws **viewer**+ | same as removal, with the self id. If the role is owner and no owner remains, the tx rolls back with 409 `last_owner` | — | `{left:true}` | same as removal. Audit `workspace.member.left` | — |
| GET | /site-api/workspaces/:id/join-links | members.ts:669 | withViewer+requireAuth | ws **admin**+ | `{workspaceId}`, keyset `id<before`, 31 rows | query `before` | `items[{id, role, expiresAt, maxUses, uses, revoked, active, createdBy(user id), createdAt}]`. No token (only its hash is stored) | none | — |
| POST | /site-api/workspaces/:id/join-links | members.ts:716 | withViewer+requireAuth | ws **admin**+ and `canGrant` | workspace from the guard | json `{role=member (viewer/member/admin), expiresInDays 1-30 (7), maxUses 1-100 (10)}` | 201 `{id, role, expiresAt, maxUses, token}`. The `lj_` + 32B token is **shown once** | `workspace_join_links` insert (sha256 of the token). Audit `workspace.joinlink.created`. Refused when read-only (409), at the member limit (409), or over the hourly cap (429) | `createdRecently`: links+invites >30/h per workspace (members.ts:71,243). Read-then-write soft cap |
| DELETE | /site-api/workspaces/:id/join-links/:linkId | members.ts:772 | withViewer+requireAuth | ws **admin**+. An admin cannot revoke a link an owner made (`notOwnerMade`) | `{id, workspaceId, revokedAt:null, createdBy∉owners}` | — | `{revoked:true}` | `revokedAt=now`. Audit `workspace.joinlink.revoked` | — |
| GET | /site-api/workspaces/:id/invites | members.ts:803 | withViewer+requireAuth | ws **admin**+ | `{workspaceId, boardId:null}`, keyset, 31 rows | query `before` | `items[{id, role, boundToEmail, emailStatus, emailSentAt, emailResendable, expiresAt, used, active, createdBy, createdAt}]`. Addresses are never stored (HMAC only) | none | — |
| POST | /site-api/workspaces/:id/invites | members.ts:855 | withViewer+requireAuth | ws **admin**+ and `canGrant`. `sendEmail` also needs a **verified email** (403) | workspace from the guard | json `{role=member, expiresInDays 1-30, email? (normalizeEmail), sendEmail? bool, which needs email}` | 201 `{id, role, expiresAt, boundToEmail, token (iv_, shown once), emailStatus, emailPreview?{subject,text,configured}}`. The preview appears only when mail is not configured or in the Preview | `workspace_invites` insert: tokenHash, emailHash = HMAC(jwtSecret,`invite-email:`+addr), `emailStatus=queued`. Audit `workspace.invite.created`. **Job** `invite-emails` (key `invite-email-<id>-0`) with a sealed {address, token} payload. When enqueue fails, the row is marked `failed`. Email goes out through Resend in the job | `createdRecently` 30/h per workspace. `emailLimited`: emails queued per workspace ≥30/h, per inviter ≥10/h across all workspaces (members.ts:364-365,388). Soft read-then-write caps |
| DELETE | /site-api/workspaces/:id/invites/:inviteId | members.ts:960 | withViewer+requireAuth | ws **admin**+. An admin cannot revoke an owner's invite | `{id, workspaceId, usedAt:null, notOwnerMade}` | — | `{revoked:true}` | **hard delete** of the `workspace_invites` row. Audit `workspace.invite.revoked`. Board invites (boardId≠null) can also be deleted here (where has no `boardId:null`) | — |
| POST | /site-api/workspaces/:id/invites/:inviteId/email | members.ts:992 | withViewer+requireAuth | ws **admin**+, verified email. Someone who is not the inviter gets 404 unless the address matches and the invite is resendable | `{id, workspaceId, usedAt:null, expiresAt>now, notOwnerMade}`. The rotation is conditional on `resendableWhere()` | json `{email}` (must match the HMAC or legacy sha256) | `{id, emailStatus, token (rotated, new), emailPreview?}` | rotates `tokenHash` (the old link dies). `emailStatus=queued`, `emailQueuedAt`. Audit `workspace.invite.email_resent`. **Job** `invite-emails` (key `invite-email-<id>-<hash16>`) | `EMAIL_ATTEMPTS_MAX` 5 per invite (counted by the job). `emailLimited` 30/h per workspace, 10/h per inviter |
| POST | /site-api/invites/accept | members.ts:1123 | withViewer+requireAuth | any signed-in user. A token bound to an email needs that **verified** address. The link's maker must still be ws admin+ (`maker.rank`) | token lookup by `tokenHash` (unique). Archived ws → 404. Removed after the link was made → 404. Consumed in a tx: conditional `uses<maxUses` / `usedAt:null`, then a seat via `memberCount<maxMembers` | json `{token}` matching `^(lj\|iv\|bl)_[A-Za-z0-9_-]{43}$` | 201/200 `{workspaceId, role, alreadyMember}`. Board kinds add `boardId, guest` | `workspace_join_links.uses`+1 or `workspace_invites.usedAt`. `workspaces.member_count`+1. Insert `workspace_members`. Delete `workspace_removals`. Audit `workspace.member.joined`. `bl_` links and board invites go to `acceptSeat` (board-seats.ts:76): insert `board_members`, `activity board.member_joined`, audit `board.member.joined`, guest-cap check under the ws lock | 10 misses / 10 min per user (`softCount`/`softHit` key `invite-miss`, members.ts:1135). Successes are not counted |

#### src/server/routes/workspace-settings.ts
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| PATCH | /site-api/workspaces/:id | workspace-settings.ts:98 | withViewer+requireAuth | ws **admin**+ | `update where {id: workspaceId}` (the guard checked membership) | json `{name}` 1-80 chars | `{workspace:{id,name,slug}}` | `workspaces.name`. Audit `workspace.renamed`. Not refused when read-only | — |
| POST | /site-api/workspaces/:id/transfer | workspace-settings.ts:106 | withViewer+requireAuth | ws **owner** | tx with `FOR UPDATE` on the ws row. Target `updateMany {workspaceId,userId}`, any role, → owner. Self `{role:'owner'}` → admin. Either count=0 → 404/409 | json `{userId}` safe int ≠ self | `{workspaceId, ownerId, yourRole:'admin'}` | `workspace_members.role` ×2. Audit `workspace.ownership_transferred` {to}. The subscription stays with the workspace; the buyer ref is unchanged | — |
| GET | /site-api/workspaces/archived | workspace-settings.ts:128 | withViewer+requireAuth | own rows with `role:'owner'` | `{userId: viewer, role:'owner', workspace.archivedAt≠null}`, take 50 | — | `items[{id,name,archivedAt}]` | none | — |
| POST | /site-api/workspaces/:id/archive | workspace-settings.ts:138 | withViewer+requireAuth | ws **owner**. The owner check is also inside the update where | `updateMany {id, archivedAt:null, members.some{userId,role:'owner'}}` | json `{confirmName}` 1-80, must equal the name exactly | `{workspaceId, archived:true}` | `workspaces.archived_at`, `archived_by`. Audit `workspace.archived`. **The paid subscription is NOT cancelled** (MAP-D2). Nothing is deleted | — |
| POST | /site-api/workspaces/:id/restore | workspace-settings.ts:156 | withViewer+requireAuth | owner (inside the where). No guard, because the guard hides archived workspaces | `updateMany {id, archivedAt≠null, members.some{userId,role:'owner'}}` | path id | `{workspaceId, archived:false}` | clears `archived_at`/`archived_by`. Audit `workspace.restored`. No open-board or plan re-check | — |
| GET | /site-api/preferences | workspace-settings.ts:169 | withViewer+requireAuth | self | `userProfile {userId: viewer}` | — | `{preferences:{locale,themeMode,density,fontScale,radius,reduceMotion}}` | none | — |
| PATCH | /site-api/preferences | workspace-settings.ts:174 | withViewer+requireAuth | self | upsert `{userId: viewer}` | json, each optional, ≥1 required: locale∈LOCALES, themeMode∈4, density∈3, fontScale∈{100,112,125,150}, radius∈3, reduceMotion bool | `{preferences}` | `user_profiles` upsert | — |

#### src/server/routes/workspace-audit.ts
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/workspaces/:id/audit | workspace-audit.ts:51 | withViewer+requireAuth | ws **admin**+ and plan feature `auditLog` (otherwise 200 `{available:false}`) | 3-branch UNION: `target_type='workspace' AND target_id=ws`. Boards with `workspace_id=ws AND inbox_of IS NULL`, private boards included. `conversation/message/flow` with `meta->>'workspaceId'=ws`. Keyset `id<before`, 31 rows | query `before` (bigint regex) | `events[{id, at, action, actor{id,**name**}, subject{id,**name**}, target{type,name}, detail{from,to}}]`. Names only, no email. `private, no-store` | none | — |

#### src/server/routes/billing.ts
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/billing/public-plans | billing.ts:146 | none (withDb only) | — | — | — | `getPublicPricing` (plans, no price keys). **`Cache-Control: public, max-age=60`** (measured) | none (cached read) | — |
| GET | /site-api/workspaces/:id/billing | billing.ts:153 | withViewer+requireAuth | ws **viewer**+ | `workspace.findUnique {id}` after the guard. Boards and flow runs are counted per ws | — | `{workspace{id,name,plan}, entitlements{…, usage{members,boards,flowRuns}}, plans[], canManage (rank≥3), payments{ready,mode}\|null}`. `private, no-store` | may start or clear the grace clock (`getEntitlements` → `startGraceForOverLimit`) | — |
| POST | /site-api/workspaces/:id/billing/checkout | billing.ts:177 | withViewer+requireAuth | ws **admin**+. `upgradeUi` (PAID mode) is required | plan must outrank the current one. A running subscription of ≥ rank (status active/trialing/past_due, `access_ends_at IS NULL`, mode live in prod) blocks with 409 | json `{plan ^[a-z][a-z0-9-]{0,15}$, gateway? ^[a-z0-9_-]{1,40}$}` | `{choose:true, gateways}` or `{choose:false, redirectUrl:/checkout/?id=… or /thanks/?checkout=…, id, mode, embedded}` | platform `createCheckout` with the price key from `plan_limits`, **idempotency key** sha256(`plan-checkout:ws:plan:gateway:hour`)[:48], `customerRef "<userId>:<wsId>"`, metadata {workspaceId, plan}, the admin's email and name go to the platform. No DB write | `softLimited(user,'checkout',10,600s)` |
| GET | /site-api/billing/mine | billing.ts:243 | withViewer+requireAuth | own memberships with role owner/admin | `{userId: viewer, role in owner/admin, workspace.archivedAt:null}`, take 50 | — | `workspaces[{id,name,plan,role,memberCount,storageUsedBytes,graceUntil}]` | none | — |
| GET | /site-api/billing/settings | billing.ts:268 | withViewer+requireAuth | site `site:billing:manage` | singleton `app_settings` | — | `{billingMode, graceDays, payments}` | none | — |
| PUT | /site-api/billing/settings | billing.ts:274 | withViewer+requireAuth | site `site:billing:manage` | `app_settings id=1` upsert | json `{billingMode PAID\|FREE_FOR_ALL, graceDays 0-365}` | `{billingMode, graceDays}` | `app_settings` upsert. Cache `app:settings`/`app:config` deleted. On a mode change, `startGraceForOverLimit(all)`, a single UPDATE over every workspace. Audit `billing.mode_changed`. A graceDays change alone does not move clocks already running | — |
| GET | /site-api/billing/plans | billing.ts:297 | withViewer+requireAuth | site `site:plans:manage` | all `plan_limits` (≤10) | — | `plans[{plan,rank,maxMembers,maxBoards,maxFileBytes,flowRunsPerMonth,auditLog,purchasable,priceKey,updatedAt}]` | none | — |
| PATCH | /site-api/billing/plans/:plan | billing.ts:303 | withViewer+requireAuth | site `site:plans:manage` | `updateMany {plan}` (never creates a plan) | json `{maxMembers 1-499\|null, maxBoards 1-999\|null, maxFileMb 1-250, flowRunsPerMonth 0-1e6\|null, auditLog bool}` | `{plan{…,priceKey,updatedAt}}` | `plan_limits`. Cache `billing:plans:v2`, public plans and app settings deleted. `startGraceForOverLimit({plan})`. Audit `plan.limits_changed`. `workspaces.member_limit` is not updated (the column is unused, MAP-D6) | — |
| GET | /site-api/billing/workspaces | billing.ts:326 | withViewer+requireAuth | site `site:workspace:read` (default role admin) | all workspaces, keyset `id<before`, 21 rows | query `before` | `workspaces[{id,name,slug,plan,memberCount,storageUsedBytes,graceUntil,createdAt}]`. No people | audit `workspace.staff_list` on every page | — |

#### src/server/routes/checkout.ts (`/site-api/checkout`, before csrf, `formCsrf`, body ≤8 KB)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| POST | /site-api/checkout | checkout.ts:151 | withViewer (optional; guests allowed) | none. **Plan price keys are refused** (404 `e_price_not_found`, checkout.ts:173) | — | JSON or form: `price ^[a-z0-9][a-z0-9-]{0,62}$`, quantity 1-99, successPath/cancelPath must be site paths, email? (guest), gateway?, noTrial?, idempotencyKey? 16-64 (body or `Idempotency-Key`), metadata ≤20 pairs, k≤40, v≤500. `workspaceId`/`plan` keys are stripped | JSON `{redirectUrl, id, mode, embedded \| choose \| paid}`, or a form 303 | platform `createCheckout`. A signed-in user's customerRef is `String(viewer.id)` with their email and name. A guest's idempotency key comes from the CSRF cookie and the inputs | signed in: `softLimited(user,'checkout-start',20,600)`. Guest: `ipLimited(cf-ip,'checkout-start',20,600)` |
| GET | /site-api/checkout/gateways?price= | checkout.ts:229 | none | — | — | query `price` (same regex) | `{gateways}`. `private, no-store` | platform `listGateways` | — (no limit; each call reaches the platform) |
| GET | /site-api/checkout/:id | checkout.ts:238 | **none** (public; anyone with a `pcs_…` id) | — | id `^pcs_[A-Za-z0-9]{8,64}$` | path id | `{checkout{id,mode,status,price,quantity,amountCents,currency,paidAt,subscription{status,currentPeriodEnd,accessEndsAt},embedded}, recorded}`. No email, ref or metadata | on `paid`, runs the hooks as a "confirm" event: `orders` upsert, `memberships` upsert, `applyWorkspacePlan`, `cancelSupersededMemberships` | `ipLimited(cf-ip,'checkout-confirm',120,600)` |

#### src/server/routes/checkout.ts membershipRoutes (`/site-api/memberships`)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/memberships | checkout.ts:331 | withViewer+requireAuth | self | `visibility()`: OR of `{userId:self, workspaceId:null}`, `{email: verified self email, workspaceId:null}`, `{workspaceId in workspaces where self is owner/admin}` (an archived ws counts only for its owner), take 20 | — | `memberships[{subscriptionId, priceKey, mode, status, currentPeriodEnd, accessEndsAt, workspaceId, workspaceName, canCancel}]`. No buyer id or email | none | — |
| POST | /site-api/memberships/:id/cancel | checkout.ts:351 | withViewer+requireAuth | a workspace plan: ws owner, or ws admin+ who is the buyer. An archived ws: owner only. A non-workspace row: the buyer | `findFirst {subscriptionId, ...visibleTo}`, then a role re-check | json `{atPeriodEnd? (default true)}` | `{ok, accessEndsAt}` | platform `cancelMembership`. `recordMembership` (no eventAt). `applyWorkspacePlan`: with immediate cancel → free, and the grace clock starts if over the limit | — |

#### src/server/routes/account-preflight.ts
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/account/delete-preflight | account-preflight.ts:32 | withViewer+requireAuth | self | only `viewer.id`. Workspaces where self is the only owner (`NOT EXISTS other owner`) ≤50. Counts capped at 1000 | — | `{canDelete, blockers[{reason last_workspace_owner\|paid_workspace\|workspace_needs_action, workspaceId, name, plan, archived, otherMembers, candidates[{userId, **name**}] ≤5, actions[]}], summary{removed{…}, anonymised{…}, cap}}`. Names of fellow members only, no email. `private, no-store` | none | — |

#### src/server/routes/site.ts
| Method | Path | file:line | Auth | Permission / role | Ownership scope | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/site | site.ts:11 | none | — | — | — | `{site:{id,name,favIcon,logo}\|null}` from the platform public API (60 s isolate cache). No Cache-Control header (measured) | outbound `publicGet` | — |

#### src/server/routes/flows.ts
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/boards/:id/flows | flows.ts:165 | withViewer+requireAuth | site `board:flows` (default member, admin) and **board admin** (`boardAccess().canAdmin`; a guest is never one) | `boardAccess`: ws membership or a seat is inside the query. `flow {boardId, workspaceId}` take 30 | — | `items[{id,boardId,name,enabled,trigger,conditions,actions,createdAt,updatedAt,lastRunOn,problems}], limit{runsPerMonth,runsUsed,boardMax:30}, enabled`. Actions may hold user ids (assign/notify) but no names | none | — |
| POST | /site-api/boards/:id/flows | flows.ts:184 | withViewer+requireAuth | `board:flows` + board admin. Board not archived, ws not read-only, plan feature `flows` | refs checked against the board: lanes (live), labels, users (active ws members; seated or admin on a private board) | json: name ≤80, trigger (kind, laneId?, dueInDays 0-30), conditions{labelId?}, actions 1-3 (comment ≤500). No self-loop | 201 `{flow}` | tx with the board row `FOR UPDATE`, count <30 per board, insert `flows`. Audit `flow.create` {workspaceId,boardId,trigger} | — (the per-board cap is 30) |
| PATCH | /site-api/flows/:id | flows.ts:211 | withViewer+requireAuth | `board:flows` + board admin. Write checks as for POST. A plan check when the config changes or `enabled:true` | `findFlow`: `{id, board.workspace{archivedAt:null, members.some{userId}}}`, then `updateMany {id, boardId, workspaceId}` | partial of the same body, ≥1 field | `{flow}` | `flows` update. `lastRunOn=null` on a trigger change or enable. Audit `flow.update` | — |
| DELETE | /site-api/flows/:id | flows.ts:252 | withViewer+requireAuth | `board:flows` + board admin (allowed on an archived board or read-only ws) | as for PATCH | — | `{ok:true}` | hard delete of `flows`. Audit `flow.delete` | — |

#### src/server/files.ts devFileRoutes (`/site-api/dev-files`, before csrf; inert unless `import.meta.env.DEV && !config.siteKey`)
| Method | Path | file:line | Auth | Permission / role | Ownership scope | Input | Output | Side effects | Rate limit |
|---|---|---|---|---|---|---|---|---|---|
| PUT | /site-api/dev-files/:id | files.ts:55 | none. The unguessable file id is the secret | — | in-memory map entry that is pending | raw body, size must equal the declared size (the upload grant caps it at 25 MB). The 64 KB app limit does not apply because the mount comes before it | `{data:{file}}` | process-memory store only | — |
| GET | /site-api/dev-files/:id | files.ts:63 | none (id is the secret) | — | — | `?download=1` | the bytes. Content-Type is the uploader's, with `nosniff`, `private, no-store` and an inline/attachment disposition | none | — |


### Managed core endpoints (src/platform/**) — fork E

All are managed core (report upstream, do not edit). Global middleware for everything under `/site-api` except the two `_platform` deliveries: `previewCookies` → `sameOrigin` (non-GET with `Sec-Fetch-Site` cross-site → 403) → `csrf` (double-submit `site_csrf` cookie + `x-csrf-token`; `/checkout` and `/dev-files` are mounted BEFORE `csrf`) → `bodyLimit 64 KB` → `syncPermissions` (src/server/app.ts). `withAuthCore` = DB + `JWT_SECRET` present, else 503. "IP" below = `cf-connecting-ip` keyed hash (`keysFor`, kit.ts:63); "email" = keyed hash of the normalised address. Rate-limit policies: `src/platform/auth/rate-limit.ts:89-171` (`RATE_LIMITS`), stored in `login_attempts`, exponential backoff `base × 2^(n−free)`; 429 + `Retry-After`. Live check (audit server :4399, signed out): `GET /auth/csrf` 200 `no-store` + `site_csrf` cookie; `GET /auth/demo-login` 404; `GET /auth/owner?ticket=x` 303 → `/account/login/?notice=owner-link`; `GET /admin/users`, `/auth/sessions`, `/auth/two-factor` 401 `signed_out`; `POST /auth/login` without token 403 `csrf_failed`; `GET /_platform/jobs` 405; `POST /_platform/payments` 503 `no_secret` (no `SITE_JOBS_SECRET` locally).

Common output: `publicUser` = `{id, name, email, emailVerified}` (own account only). Session = `__Host-` access JWT (HS256, 600 s, jwt.ts:17) + opaque refresh (30 d sliding, 90 d absolute, reuse grace 10 s, refresh.ts:20-24) cookies; `startSession` writes `refresh_tokens` and a 180-day trusted-device cookie (kit.ts:100).

#### src/platform/auth/routes.ts (mounted `/site-api/auth`)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects (tables written, emails, audit, sessions revoked) | Rate limit (key, numbers, file:line) |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/auth/csrf | routes.ts:133 | none | – | – | – | `{ok}`; sets `site_csrf` cookie (csrf middleware) | – | none |
| GET | /site-api/auth/demo-login | routes.ts:141 | none | – | – | – | `{ok,email,password}` only when `SITE_DEMO_LOGIN` set (store previews); else 404 | – | none |
| POST | /site-api/auth/verify-email | routes.ts:148 | none (token) | – | `email_verifications.token_hash = sha256(token)`, unused, unexpired, `user.email = row.email`, user active | `token` `^[A-Za-z0-9_-]{43}$` | `{ok,message,setPassword?}` | `email_verifications.used_at` (conditional updateMany = lock); audit `email_verified`; if never verified: `claimUnconfirmed` (password → `!`, 2FA off, recovery codes deleted, `endAll`, other pending sign-ups closed) + new `password_resets` row + email `password_reset` | none on the route (token unguessable) |
| POST | /site-api/auth/resend-verification | routes.ts:196 | none | – | by email | `email` (normalizeEmail) | 202 `{ok,message}` identical for any address | background: re-mail pending sign-up (`sign_up_code`) for this browser, or new `email_verifications` + email `verify_email` (legacy unverified accounts) | `verify` ip 20/60 min (rate-limit.ts:111); mail per address `mail` 1/15 min (rate-limit.ts:120) |
| POST | /site-api/auth/login | routes.ts:225 | none | – | `users.email` | `email`, `password` (≤ 2×max), `next` (safeNext path) | 200 `{ok,user:publicUser,next}`; 202 `{twoFactor,challenge}` (5-min signed challenge, two-factor.ts:23); 401 generic; 403 `account_suspended` / `email_unverified` (+needsCode) only after the password is right | `users.last_login_at` (+rehash); audit `signed_in_with_password` / `sign_in_failed`; `refresh_tokens` insert; unverified: `pending_sign_ups` upsert + `sign_up_code` mail; `maybeSweep` (2 %) | `login`: pair 5 fail/15 min (reset on success), subject 20/15 min, ip 50/15 min; subject skipped for trusted device (rate-limit.ts:91-102) |
| POST | /site-api/auth/refresh | routes.ts:316 | refresh cookie | – | `refresh_tokens` family of the cookie | – | `{ok}` + new cookies; 409 `refresh_race`; 401 `signed_out` | rotates `refresh_tokens`; reuse → audit `refresh_reuse_detected` + family revoked; suspended/not-owner → family revoked; owner accounts re-checked with platform `/owner-current` (owner.ts:102) | none |
| POST | /site-api/auth/logout | routes.ts:365 | cookie | – | the cookie's token | – | `{ok}` | revokes this refresh token; clears cookies | none |
| POST | /site-api/auth/logout-all | routes.ts:372 | withViewer, requireAuth | any user | `viewer.id` | – | `{ok}` | `endAccess` (session_version+1, all refresh tokens, resets, verifications, email changes, sign-in codes ended); audit `logout_all` | none |
| GET | /site-api/auth/me | routes.ts:382 | withViewer, requireAuth | any user | `viewer.id` | – | `{user:viewer (own email), roles, permissions}` | – | none |
| PATCH | /site-api/auth/me | routes.ts:387 | withViewer, requireAuth | any user | `viewer.id` | `name` 1-80 | `{user:publicUser}` | `users.name` | none |
| POST | /site-api/auth/forgot-password | routes.ts:408 | none | – | by email | `email` | 202 generic | background: if active, new `password_resets` (30 min, kit.ts:199) + audit `password_reset_requested` + email `password_reset` | `reset` ip 10/60 min (rate-limit.ts:107); `mail` 1/15 min per address (separate key for unverified) |
| POST | /site-api/auth/reset-password | routes.ts:441 | none (token) | – | `password_resets.token_hash`, unused, unexpired, user active | `token` 43 chars; `password` (`passwordProblem`, incl. email check) | `{ok,message}` | `password_resets.used_at` (lock); verified: `endAccess('password', set passwordHash)`; unverified: `claimUnconfirmed`; `forgiveAddress` (clears email's failed attempts); audit `password_reset`; email `password_changed`; trusted-device cookie | none on the route (token unguessable) |
| POST | /site-api/auth/change-password | routes.ts:485 | withViewer, requireAuth, notForOwnerAccount | any non-owner user | `viewer.id` | `currentPassword`, `newPassword` (strength, ≠ current) | `{ok,message}` + new session | `endAccess('password')` + new session; audit `password_changed`; email `password_changed` | `password` subject(user) 5 fail/15 min (rate-limit.ts:161) |

#### src/platform/auth/sign-up.ts (mounted `/site-api/auth`)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects (tables written, emails, audit, sessions revoked) | Rate limit (key, numbers, file:line) |
|---|---|---|---|---|---|---|---|---|---|
| POST | /site-api/auth/register | sign-up.ts:166 | none | – (403 when `registration != open`; Lanefold: open, src/server/auth-settings.ts:13) | pending row per (email, browser cookie hash) | `email`, `name` 1-80, `password` (strength) | 202 `{ok,needsCode,message,next:/account/verify/}` same for taken addresses; 422 `EMAIL_NOT_REAL` (platform email check, after the limit) | sets HttpOnly sign-up browser cookie (24 h); background: taken+verified → email `account_exists` (notice 1/60 min); else `pending_sign_ups` upsert + email `sign_up_code` (HMAC code + link, 15-min windows, 30 min life) | `register` ip 5/60 min, all attempts (rate-limit.ts:104) |
| POST | /site-api/auth/register/verify | sign-up.ts:214 | none (+ same browser cookie) | – | `pending_sign_ups` where email + browserHash, unused, unexpired | `{email, code ^\d{6}$, next}` or `{token 43, next}` | 201 `{ok,user:publicUser,next}`; 401 `invalid_code`; 409 `email_taken`; 403 suspended/closed | pending row used (lock); `users` create with default role `member` (+`user_roles`) or `claimUnconfirmed`; all other pending rows for the email closed; audit `user_registered`; session | `codecheck`: subject `signup:<email>` 10 fail/15 min + 50/24 h, ip 50/15 min; link: keyed per browser (rate-limit.ts:133-145) |

#### src/platform/auth/code-routes.ts (mounted `/site-api/auth`)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects (tables written, emails, audit, sessions revoked) | Rate limit (key, numbers, file:line) |
|---|---|---|---|---|---|---|---|---|---|
| POST | /site-api/auth/code | code-routes.ts:84 | none | – | by email | `email`, `next` | 200 generic | background: active user → `sign_in_codes` (HMAC(userId:code), 30 min) + `password_resets` link + email `sign_in_code` | `code` ip 30/60 min (rate-limit.ts:129); `mail` 1/15 min per address |
| POST | /site-api/auth/code/verify | code-routes.ts:116 | none | – | `sign_in_codes` where user_id, unused, unexpired, newest 3 | `email`, `code ^\d{6}$`, `next` | 200 session `{ok,user,next}` / 202 two-factor challenge / 401 / 403 suspended | code used (lock) + all others ended; `forgiveAddress`; unverified → `claimUnconfirmed`; `users.last_login_at`; audit `signed_in_with_code` | `codecheck` subject 10 fail/15 min + 50/24 h, ip 50/15 min; trusted device gets its own key `<email>\|device` |

#### src/platform/auth/security-routes.ts (mounted `/site-api/auth`)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects (tables written, emails, audit, sessions revoked) | Rate limit (key, numbers, file:line) |
|---|---|---|---|---|---|---|---|---|---|
| POST | /site-api/auth/login/two-factor | security-routes.ts:144 | signed challenge (5 min, bound to session_version) | – | `users.id = challenge.u`, active, same session_version, TOTP on | `challenge`, `code` ≤ 40 (6 digits or recovery code), `next` | `{ok,user,next}` + session; 401 `challenge_expired`; 422 wrong code | `users.totp_last_step` (one use per step, conditional update) or `recovery_codes.used_at` + audit `recovery_code_used`; `last_login_at` | `mfa` subject(user) 5 fail/15 min, ip 30/15 min (rate-limit.ts:116) |
| GET | /site-api/auth/two-factor | security-routes.ts:214 | withViewer, requireAuth | any user | `viewer.id` | – | `{enabled, recoveryCodesLeft, hasPassword}` `no-store` | – | none |
| POST | /site-api/auth/two-factor/setup | security-routes.ts:228 | withViewer, requireAuth, notForOwnerAccount | any non-owner | `viewer.id` | `password` | `{secret, uri, qr}` `no-store` | `users.totp_pending_sealed` | `password` subject 5 fail/15 min (via confirmPassword) |
| POST | /site-api/auth/two-factor/enable | security-routes.ts:248 | withViewer, requireAuth, notForOwnerAccount | any non-owner | `viewer.id` | `code ^\d{6}$` | `{ok, recoveryCodes[10]}` (shown once) | `users.totp_*`; `recovery_codes` replaced (keyed hashes); audit `two_factor_enabled`; email `two_factor_on` | `mfa` subject 5/15 min, ip 30/15 min |
| POST | /site-api/auth/two-factor/disable | security-routes.ts:282 | withViewer, requireAuth, notForOwnerAccount | any non-owner | `viewer.id` | `password` | `{ok}` | `users.totp_*` = null; `recovery_codes` deleted; audit `two_factor_disabled`; email `two_factor_off` | `password` subject 5/15 min |
| POST | /site-api/auth/two-factor/recovery-codes | security-routes.ts:299 | withViewer, requireAuth, notForOwnerAccount | any non-owner | `viewer.id` | `password` | `{ok, recoveryCodes}` | `recovery_codes` replaced; audit `recovery_codes_renewed`; email `recovery_codes_new` | `password` subject 5/15 min |
| POST | /site-api/auth/email | security-routes.ts:313 | withViewer, requireAuth, notForOwnerAccount | any non-owner | `viewer.id` | `email` (≠ current), `password` | 202 `{ok,message}` (echoes the address the user typed) | earlier waiting `email_changes` closed; new `email_changes` (24 h); email `email_change_requested` (cancel link) to OLD address; email `confirm_email_change` to NEW only if not taken; audit `email_change_requested` | `password` subject 5 fail/15 min; `email` subject(user) 3/60 min (rate-limit.ts:148) |
| POST | /site-api/auth/email/confirm | security-routes.ts:375 | none (token) | – | `email_changes.token_hash`, unused, unexpired, user active | `token` 43 | `{ok,message}`; 409 `email_taken` | change used (lock); `endAccess('email', set email, email_verified_at)` — all devices out; audit `email_changed`; email `email_changed` to OLD | none (token unguessable) |
| POST | /site-api/auth/email/cancel | security-routes.ts:408 | none (HMAC proof) | – | `email_changes.id` + HMAC proof | `token ^\d{1,12}\.[0-9a-f]{64}$` | `{ok,message}` | `email_changes.used_at`; audit `email_change_cancelled` | none |
| GET | /site-api/auth/sessions | security-routes.ts:436 | withViewer, requireAuth | any user | `refresh_tokens.user_id = viewer.id`, not revoked, not absolutely expired (take 500 → ≤ 50 families) | – | `{sessions:[{id: familyId, device (UA-derived), lastActiveAt, current}]}` `no-store` | – | none |
| DELETE | /site-api/auth/sessions/:id | security-routes.ts:460 | withViewer, requireAuth | any user | `refresh_tokens.family_id = :id AND user_id = viewer.id` | `:id` uuid regex | `{ok}`; 404 when none | revokes the family (`revoked_reason 'device'`); audit `device_signed_out`; access JWT of that device stays valid ≤ 10 min | none |
| POST | /site-api/auth/delete-account | security-routes.ts:476 | withViewer, requireAuth, notForOwnerAccount | any non-owner | `users.id = viewer.id` | `password`, `confirm` = `DELETE` | `{ok,message}`; **blocked by the Lanefold trigger → generic 500 `internal_error`** (live, see Findings) | `auth_state.owner_user_id` cleared if self; `DELETE FROM users` → cascades + trigger `lanefold_before_user_delete` (below); `cache.delPrefix(user:<id>)`; audit `account_deleted` (actor null); cookies cleared | `delete` subject(user) 5 fail/15 min (rate-limit.ts:151) |

#### src/platform/auth/owner.ts (mounted `/site-api/auth`)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects (tables written, emails, audit, sessions revoked) | Rate limit (key, numbers, file:line) |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/auth/owner | owner.ts:156 | one-use 2-min platform ticket redeemed server-to-server with `SITE_KEY` (`/api/site/v1/owner-sign-in`) | becomes site `owner` | `users.platform_owner_id = ownerId` | `ticket` `^[A-Za-z0-9_-]{43}$`, `next` | 303 → `next` (safeNext; admins → `/dashboard/`) or `/account/login/?notice=owner-link`; in Preview always the login redirect; `no-store`, `Referrer-Policy: no-referrer` | creates owner `users` row (`owner-<hex>@owner.invalid`, password `!`) on first visit / reactivates; `auth_state.owner_user_id` seat (conditional update); new owner → `removeAdminRights` + audit `owner_transferred`; `user_roles` owner upsert; audit `owner_claimed`, `owner_signed_in`; session | `owner` ip 10 fail/15 min (rate-limit.ts:113) |
| POST | /site-api/auth/owner | owner.ts:163 | same, JSON body (editor Preview) | as above | as above | `{ticket, next}` (unvalidated JSON → typeof checks) | `{ok,next}` or 401/409/429 `owner_link` | as above | as above |

#### src/platform/auth/admin.ts (mounted `/site-api/admin`)
Anti-escalation helper `canDelegate(actorPerms, targetPerms)` (codenames.ts). Non-owner admins see other users' emails masked `m•••@domain` (`toAdminUser`, admin.ts:84-97); owner account's email is always `''`.
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects (tables written, emails, audit, sessions revoked) | Rate limit (key, numbers, file:line) |
|---|---|---|---|---|---|---|---|---|---|
| GET | /site-api/admin/users | admin.ts:190 | withViewer, requireAuth | `site:user:read` | all users (site-wide by design); email filter = owner only (403 otherwise), exact match | query `before` (id keyset), `email`, `status` active/suspended | `{users:[{id,email(masked unless owner/self),platformOwner,name,status,emailVerified,roles,createdAt,lastLoginAt,twoFactor}], nextBefore}` page 25 | – | none |
| GET | /site-api/admin/users/:id | admin.ts:229 | withViewer, requireAuth | `site:user:read` | any user | `:id` int | `{user}` as above | – | none |
| PATCH | /site-api/admin/users/:id | admin.ts:236 | withViewer, requireAuth | `site:user:update` + canDelegate over target; not self; not owner account | target id | `status` active/suspended | `{user}` | suspend → `endAccess('suspended')`; `users.status`; audit `user_suspended`/`user_reactivated` | none |
| PUT | /site-api/admin/users/:id/roles | admin.ts:272 | withViewer, requireAuth | `site:user:update`; canDelegate over target (skipped for self) and over every added/removed role; never `owner` | target id | `roles` ≤ 20 slugs `^[a-z][a-z0-9-]{1,47}$` | `{user}` | `user_roles` delete/create (tx); audit `user_roles_changed` {added,removed} | none |
| POST | /site-api/admin/users/:id/sessions/revoke | admin.ts:335 | withViewer, requireAuth | `site:user:update` + canDelegate (unless self); owner account only by self | target id | – | `{ok}` | `endAccess('admin')`; audit `user_sessions_revoked` | none |
| POST | /site-api/admin/users/:id/two-factor/disable | admin.ts:362 | withViewer, requireAuth | `site:user:update` + canDelegate (unless self) | target id | – | `{user}` | `users.totp_*` null; `recovery_codes` deleted; email `two_factor_off` to target; audit `user_two_factor_disabled` | none |
| GET | /site-api/admin/roles | admin.ts:397 | withViewer, requireAuth | `site:role:read` | all roles (≤ 100) | – | `{roles:[{slug,name,description,isSystem,permissions,members:{count≤100,more}}]}` | – | none |
| GET | /site-api/admin/permissions | admin.ts:415 | withViewer, requireAuth | `site:role:read` | catalogue (≤ 500) | – | `{permissions:[{codename,title,description,group}]}` | – | none |
| POST | /site-api/admin/roles | admin.ts:425 | withViewer, requireAuth | `site:role:update` + must hold every granted codename | – | `slug` regex, `name` 1-80, `description` ≤ 255, `permissions` ≤ 200 codenames | 201 `{role}` | `roles`, `role_permissions`; audit `role_created` | none |
| PATCH | /site-api/admin/roles/:slug | admin.ts:460 | withViewer, requireAuth | `site:role:update` + must hold before ∪ after codenames; `owner` role refused | role slug | `name`, `description`, `permissions` (same limits) | `{role}` | `roles` update; `role_permissions` replaced (tx); audit `role_updated` {before,after} | none |
| DELETE | /site-api/admin/roles/:slug | admin.ts:520 | withViewer, requireAuth | `site:role:update` + must hold its codenames; system roles refused | role slug | – | `{ok}` | `roles` delete (cascades `user_roles`, `role_permissions`); audit `role_deleted` | none |
| GET | /site-api/admin/audit | admin.ts:534 | withViewer, requireAuth | `site:audit:read` | all `audit_events` | query `before` bigint keyset | `{events:[{id,actor{id,name},action,target,targetName,meta,createdAt}], nextBefore}` page 25 (names, no emails) | – | none |

#### src/platform/background.ts (answered before the Site API, src/pages/site-api/[...path].ts:30)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects (tables written, emails, audit, sessions revoked) | Rate limit (key, numbers, file:line) |
|---|---|---|---|---|---|---|---|---|---|
| POST | /site-api/_platform/jobs | background.ts:356 | HMAC `x-site-signature` (`t=…,v1=…`, `SITE_JOBS_SECRET`, ±5 min tolerance, background.ts:280) — no cookie, no CSRF | platform only | – | body ≤ 64 KB (background.ts:91); `{id, list, attempt, maxAttempts, scheduledFor, group, data}` shape-checked | 200 / 200 `duplicate` / 404 `no_handler` / 422 `DontRetry` / 500 retry / 503 `no_secret` / 405 non-POST | `job_deliveries` (job_id, attempt) insert = replay nonce (swept > 24 h); runs the handler from `src/server/background.ts` | none (signature) |

#### src/platform/payments.ts (answered before the Site API, src/pages/site-api/[...path].ts:31)
| Method | Path | file:line | Auth | Permission / role | Ownership scope (where) | Input (validator fields, limits) | Output (fields; person data) | Side effects (tables written, emails, audit, sessions revoked) | Rate limit (key, numbers, file:line) |
|---|---|---|---|---|---|---|---|---|---|
| POST | /site-api/_platform/payments | payments.ts:539 | HMAC `x-site-signature` (same secret/tolerance as jobs) | platform only | – | body ≤ 64 KB; `{id ^[A-Za-z0-9_-]{1,128}$, type, mode test/live, data}`; `checkout.*` need `data.id`+`data.price`, `membership.*` need `id`+`status`, `payment.refunded` needs `checkoutId` | 200 ok / `duplicate` / `ignored` (no hook) / 409 in-flight in this isolate / 400 / 401 / 500 (retried 1 m, 2 m, 10 m, 1 h) / 503 | calls `src/server/payments-hooks.ts` `onCheckoutPaid`, `onCheckoutFailed`, `onMembershipChanged` (started/renewed/past_due/canceled), `onRefund`; then `payment_events` insert (kept 90 d) | none (signature) |

#### src/platform/files.ts, src/platform/payment-providers/*
No HTTP routes. `files.ts` is a server library (`createUpload`, `completeUpload`, `fileUrl`, `publicFileUrl`, `deleteFile`; `MAX_FILE_BYTES` = 5 GiB platform ceiling, files.ts:47; `ALLOWED_FILE_TYPES` files.ts:50) called by Lanefold routes. `payment-providers/*` (owner's own Stripe / PayPal / Ezypay: checkout, subscription, webhook verification helpers) is a library only: **no route in `src/server/` or `src/pages/` imports it** (grep for `payment-providers` / `webhook` in src/server, src/pages, src/portal: 0 hits), so Lanefold has no owner-provider checkout and no provider webhook endpoint; all selling goes through the platform payments above.


## 3. Data models

Sources: `prisma/schema.prisma` (72 models), 70 migrations in `prisma/migrations/` (all 70 applied on `audit_live`, none failed/rolled back), live DB `audit_live` (73 tables = 72 + `_prisma_migrations`). Extensions: `plpgsql`, `pg_trgm`. Model ↔ table set: identical (no extra or missing table).

### 3.1 Tables

FK to `users` exist in SQL only for Lanefold tables (see 3.3); "(SQL)" marks them. All other FKs below are in both schema and DB. All FKs are `ON UPDATE CASCADE`.

| Table | Model | Key columns | Relations → (onDelete) | Unique | Indexes (SQL-only marked *) | Soft/hard delete | PII columns | Managed? |
|---|---|---|---|---|---|---|---|---|
| users | User | id, email, status, session_version, totp_* | ← most user tables | email, platform_owner_id | (status,id); *users_name_trgm_idx GIN | hard (`DELETE` via `/auth/delete-account`); `status` suspended | email, name, password_hash, totp_secret_sealed, totp_pending_sealed, last_login_at | yes |
| roles | Role | slug, is_system | ← role_permissions, user_roles (Cascade) | slug | – | hard | – | yes |
| permissions | Permission | codename, group_name | ← role_permissions (Cascade) | codename | – | hard (migrations delete codenames) | – | yes |
| role_permissions | RolePermission | (role_id, permission_id), granted_by (no FK) | roles, permissions (Cascade) | PK | (permission_id) | hard | – | yes |
| user_roles | UserRole | (user_id, role_id), granted_by (no FK) | users, roles (Cascade) | PK | (role_id,user_id) | hard | – | yes |
| refresh_tokens | RefreshToken | family_id, token_hash, used/revoked/expires | users (Cascade) | token_hash | family_id; (user_id,revoked_at); expires_at | revoked_at (rows swept) | user_agent, ip_hash | yes |
| password_resets | PasswordReset | token_hash, expires/used | users (Cascade) | token_hash | (user_id,created_at); expires_at | used_at | ip_hash | yes |
| email_verifications | EmailVerification | email, token_hash | users (Cascade) | token_hash | (user_id,created_at); expires_at | used_at | email | yes |
| sign_in_codes | SignInCode | code_hash, tries | users (Cascade) | – | (user_id,created_at); expires_at | used_at | ip_hash | yes |
| pending_sign_ups | PendingSignUp | email, name, password_hash, browser_hash | – (no user yet) | (email, browser_hash) | browser_hash; expires_at | used_at/expiry sweep | email, name, password_hash, ip_hash | yes |
| login_attempts | LoginAttempt | kind, email_hash, ip_hash | – | – | (kind,email_hash,created_at); (kind,ip_hash,created_at); created_at | swept > 1 day | keyed hashes only | yes |
| email_changes | EmailChange | new_email, token_hash | users (Cascade) | token_hash | (user_id,created_at); expires_at | used_at (old_email column dropped in 20261103120000) | new_email | yes |
| recovery_codes | RecoveryCode | code_hash | users (Cascade) | (user_id, code_hash) | – | used_at | – | yes |
| audit_events | AuditEvent | actor_user_id (no FK), action, target, meta | – | – | (actor_user_id,id); (actor_user_id,action,id desc); (target_type,target_id,id); *audit_events_meta_workspace_id_idx ((meta->>'workspaceId'), id desc) WHERE target_type IN (conversation,message,flow) | append-only | ip_hash, actor id kept after deletion | yes |
| auth_state | AuthState | id=1, owner_user_id (no FK), owner_env_id | – | PK | – | – | – | yes |
| job_deliveries | JobDelivery | (job_id, attempt) | – | PK | seen_at | swept > 1 day | – | yes |
| payment_events | PaymentEvent | id (event id), type | – | PK | received_at | swept > 90 d | – | yes |
| idempotency_keys | IdempotencyKey | scope, key, fingerprint, response | – | (scope, key) | created_at | 7 days | response JSON may carry payload | yes |
| orders | Order | checkout_id, price_key, status, amount_cents, user_id | users (SET NULL, SQL) | checkout_id | (user_id,id); (email,id) | none (status paid/failed/refunded/partially_refunded) | email (nulled by user-delete trigger) | yes |
| memberships | Membership | subscription_id, status, current_period_end, access_ends_at, workspace_id (no FK), last_event_at | users (SET NULL, SQL) | subscription_id | (user_id,price_key); (email,price_key); (workspace_id,status) | none (status) | email (nulled by trigger) | yes |
| user_profiles | UserProfile | user_id, prefs, email_notify_mode/cursor, notifications_seen_id, digest_hour/tz/last_on/sent_at | users (Cascade, SQL) | user_id | (email_notify_mode,user_id); (digest_hour,user_id) | hard | timezone, digest_tz | no |
| workspaces | Workspace | slug, plan, member_limit, member_count, storage_used_bytes, grace_until, archived_at, archived_by (no FK), created_by | created_by→users (SET NULL, SQL); ← members/removals/invites/join links/boards/flow_run_counts/card_templates (Cascade) | slug | created_by; *workspaces_archived_idx (id) WHERE archived_at IS NOT NULL | soft (`archived_at`); hard only via user-delete trigger (solo empty workspace) | name | no |
| workspace_members | WorkspaceMember | (workspace_id,user_id), role | workspaces (Cascade); users (Cascade, SQL) | PK | (user_id,workspace_id) | hard (removal) + workspace_removals row | – | no |
| workspace_removals | WorkspaceRemoval | (workspace_id,user_id), removed_at | workspaces (Cascade); users (Cascade, SQL) | PK | user_id | hard (deleted on re-accept) | – | no |
| workspace_invites | WorkspaceInvite | token_hash, email_hash (HMAC with JWT_SECRET, members.ts:134), role, board_id/board_role, expires/used, email_status… | workspaces (Cascade), boards (Cascade); created_by→users (SET NULL, SQL) | token_hash | (workspace_id,id); created_by; (workspace_id,email_queued_at); (created_by,email_queued_at); board_id | used_at / expiry (hard delete on revoke) | email_hash (keyed) | no |
| workspace_join_links | WorkspaceJoinLink | token_hash, role, max_uses, uses, revoked_at | workspaces (Cascade); created_by (SET NULL, SQL) | token_hash | (workspace_id,id); created_by | revoked_at | – | no |
| boards | Board | workspace_id, visibility, bg_*, share_token_hash, share_expires_at, member_invites, self_join, invite_link_hash/role/by (no FK), rev, next_card_number, inbox_of (no FK), archived_at | workspaces (Cascade); created_by (SET NULL, SQL); ← lanes/cards/labels/fields/flows/members/stars/invites/removals/exits/access requests (Cascade) | share_token_hash, invite_link_hash; *boards_inbox_of_workspace_id_key UNIQUE (inbox_of,workspace_id) WHERE inbox_of IS NOT NULL | (workspace_id,archived_at,id); (inbox_of,workspace_id); created_by; invite_link_by; bg_file_id; *boards_name_trgm_idx GIN | soft (`archived_at`); hard only Inbox boards in user-delete trigger | name | no |
| board_members | BoardMember | (board_id,user_id), workspace_id, role | boards (Cascade); users (Cascade, SQL) | PK | (user_id,workspace_id); (workspace_id,user_id) | hard + board_removals row | – | no |
| card_board_exits | CardBoardExit | board_id, card_id (no FK), rev | boards (Cascade) | – | (board_id, rev) | append-only | – | no |
| board_removals | BoardRemoval | (board_id,user_id) | boards (Cascade); users (Cascade, SQL) | PK | user_id | hard | – | no |
| board_access_requests | BoardAccessRequest | board_id, user_id, status, requested_at, decided_by | boards (Cascade); user_id (Cascade, SQL); decided_by (SET NULL, SQL) | (board_id,user_id) | (board_id,status,id desc); (user_id,requested_at) | status (pending/approved/declined) | – | no |
| board_stars | BoardStar | (user_id,board_id) | boards (Cascade); users (Cascade, SQL) | PK | board_id | hard | – | no |
| lanes | Lane | board_id, position (COLLATE "C"), wip_limit, card_count, archived_at, updated_rev | boards (Cascade); ← cards, lane_prefs (Cascade) | – | (workspace_id,board_id,position,id); (board_id,updated_rev) | soft (`archived_at`), never hard-deleted by routes | – | no |
| lane_prefs | LanePref | (user_id,lane_id), board_id, pinned, watching | lanes (Cascade); **user_id: NO FK** | PK | lane_id; (user_id,board_id) | hard (row removed when both flags off) | – | no |
| cards | Card | board_id, lane_id, position (COLLATE "C"), number, due_date/due_at/due_remind_minutes, lane_entered_at, completed_at, archived_at, counters, import_id/external_id, created_by | boards, lanes (Cascade); created_by (SET NULL, SQL); ← all card children (Cascade) | (board_id,import_id,external_id); (board_id,number) | (workspace_id,lane_id,position,id); (board_id,updated_rev); (workspace_id,due_date,id); (workspace_id,id); (due_date,id); (board_id,lane_entered_at); created_by; *cards_board_id_lane_id_position_id_open_idx WHERE archived_at IS NULL; *cards_board_id_archived_id_idx WHERE archived_at IS NOT NULL; *cards_title_trgm_idx, *cards_description_md_trgm_idx GIN | soft (`archived_at`); no route hard-deletes cards | title, description_md (content) | no |
| card_members | CardMember | (card_id,user_id) | cards (Cascade); users (Cascade, SQL) | PK | (user_id,workspace_id,card_id) | hard | – | no |
| card_watchers | CardWatcher | (card_id,user_id) | cards (Cascade); users (Cascade, SQL) | PK | (user_id,card_id) | hard | – | no |
| stale_reminders | StaleReminder | (card_id,user_id,entered_at) | cards (Cascade); users (Cascade, SQL) | PK | user_id | hard | – | no |
| due_reminders | DueReminder | (card_id,user_id,due_on) | cards (Cascade); users (Cascade, SQL) | PK | due_on; user_id | swept a week after due day | – | no |
| labels | Label | board_id, name, color_hex | boards (Cascade); ← card_labels (Cascade) | – | (workspace_id,board_id,id) | hard | – | no |
| card_labels | CardLabel | (card_id,label_id) | cards, labels (Cascade) | PK | (label_id,card_id) | hard | – | no |
| checklists | Checklist | card_id, position (COLLATE "C") | cards (Cascade); ← items (Cascade) | – | (workspace_id,card_id,position,id) | hard | – | no |
| checklist_items | ChecklistItem | checklist_id, position (COLLATE "C"), done_at, assignee_id, due_date/due_at | checklists (Cascade); assignee_id (SET NULL, SQL); ← item_due_reminders (Cascade) | – | (workspace_id,checklist_id,position,id); checklist_id; assignee_id; due_at | hard | text | no |
| item_due_reminders | ItemDueReminder | (item_id,user_id,due_at) | checklist_items (Cascade); users (Cascade, SQL) | PK | due_at; user_id | hard | – | no |
| comments | Comment | card_id, author_id, body_md, edited_at | cards (Cascade); author_id (SET NULL, SQL) | – | (workspace_id,card_id,id); (author_id,created_at) | hard delete by author/admin | body_md | no |
| comment_reactions | CommentReaction | (comment_id,user_id,emoji) | comments (Cascade); users (Cascade, SQL) | PK | user_id | hard | – | no |
| comment_mentions | CommentMention | (comment_id,user_id) | comments (Cascade); users (Cascade, SQL) | PK | (user_id,comment_id) | hard | – | no |
| attachments | Attachment | workspace_id (no FK), card_id, message_id, file_id, url, size, ready, uploaded_by | cards (Cascade), messages (Cascade); uploaded_by (SET NULL, SQL) | file_id | (workspace_id,card_id,id); (message_id,id); (uploaded_by,created_at); *attachments_unready_idx (id) WHERE ready=false; *attachments_unsent_idx (uploaded_by,created_at) WHERE card_id IS NULL AND message_id IS NULL AND file_id IS NOT NULL | hard (triggers queue bytes + give back storage) | name, url | no |
| card_links | CardLink | card_id, linked_card_id, kind (**no FK to cards**) | – | (card_id,linked_card_id,kind) | (workspace_id,linked_card_id) | hard | – | no |
| activity | Activity | workspace_id, board_id, card_id (no FKs), actor_id, kind, meta | actor_id (SET NULL, SQL) | – | (workspace_id,board_id,id desc); (workspace_id,card_id,id desc); actor_id | append-only | meta may hold titles | no |
| notifications | Notification | user_id, workspace_id, kind, actor_id, board_id/card_id/conversation_id (no FKs), read_at | user_id (Cascade, SQL); actor_id (SET NULL, SQL); ← digests (Cascade) | – | (user_id,id desc); (user_id,read_at,id); (user_id,workspace_id,id desc); actor_id; card_id; *notifications_board_id_idx, *notifications_conversation_id_idx, *notifications_read_at_idx, *notifications_user_unread_idx (user_id,id desc) WHERE read_at IS NULL | hard (cleanup job, notification-cleanup.ts) | – | no |
| digests | Digest | notification_id, user_id (no FK), day, counts, card_ids int[] | notifications (Cascade) | (user_id, day) | – | via notification | – | no |
| saved_filters | SavedFilter | user_id, board_id (no FK), filter JSONB, scope | user_id (Cascade, SQL) | – | (user_id,board_id,id); (board_id,id); (board_id,scope,id) | hard | – | no |
| conversations | Conversation | workspace_id (no FK), board_id (no FK), kind, dm_key, last_seq, edit_rev, archived_at, created_by | created_by (SET NULL, SQL); ← members, messages (Cascade) | board_id; (workspace_id,dm_key) | (workspace_id,kind,id); created_by | soft for channels (`archived_at`); hard via trigger | name | no |
| conversation_members | ConversationMember | (conversation_id,user_id), last_read_seq, muted_at | conversations (Cascade); users (Cascade, SQL) | PK | (user_id,workspace_id,conversation_id) | hard | – | no |
| messages | Message | conversation_id, seq, sender_id, body_md, parent_id (no FK), client_id, kind, edited/deleted/pinned_at, reply_count | conversations (Cascade); sender_id (SET NULL, SQL); ← attachments/reactions/mentions/card_refs (Cascade) | (conversation_id,client_id); (conversation_id,seq) | (conversation_id,parent_id,seq); (sender_id,created_at) | soft (`deleted_at`) | body_md (private DMs) | no |
| message_reactions | MessageReaction | (message_id,user_id), emoji | messages (Cascade); users (Cascade, SQL) | PK (one per person, 20261118130000) | user_id | hard | – | no |
| message_mentions | MessageMention | (message_id,user_id) | messages (Cascade); users (Cascade, SQL) | PK | (user_id,message_id) | hard | – | no |
| message_card_refs | MessageCardRef | (message_id,card_id) (card_id no FK) | messages (Cascade) | PK | (card_id,message_id) | hard | – | no |
| app_settings | AppSettings | id=1, billing_mode, grace_days, maintenance_message, brand_color | – | PK | – | – | – | no |
| plan_limits | PlanLimit | plan, max_members, max_file_bytes, storage_quota_bytes (unused), max_flows (unused), max_boards, flow_runs_per_month, rank, price_key_monthly, audit_log | – | PK plan | – | – | – | no |
| file_deletions | FileDeletion | file_id, attempts, done_at | – (outbox filled by triggers) | file_id | (done_at,id) | done_at | – | no |
| custom_fields | CustomField | board_id, name, type, position | boards (Cascade); ← options, values (Cascade) | – | (workspace_id,board_id,id) | hard | – | no |
| custom_field_options | CustomFieldOption | field_id, name, color_hex | custom_fields (Cascade); ← values (SET NULL) | – | (workspace_id,field_id,id) | hard | – | no |
| card_field_values | CardFieldValue | (card_id,field_id), typed value columns, option_id | cards, custom_fields (Cascade); option (SET NULL) | PK | (field_id,card_id); option_id | hard | text_value | no |
| card_dependencies | CardDependency | (blocker_id,blocked_id), board_id | cards both sides (Cascade) | PK | blocked_id; (workspace_id,board_id) | hard | – | no |
| flow_run_counts | FlowRunCount | (workspace_id, month), runs | workspaces (Cascade) | PK | – | – | – | no |
| flows | Flow | board_id, trigger_kind, enabled, config JSONB, last_run_on, resume_after, created_by (**no FK**) | boards (Cascade) | – | (board_id,trigger_kind,enabled); (workspace_id,id); (trigger_kind,enabled,id) | hard | – | no |
| card_recurrences | CardRecurrence | card_id PK, frequency, interval_count, ends_on, anchor_on, next_run_on, enabled, created_by (**no FK**) | cards (Cascade) | PK | (enabled,next_run_on,card_id); workspace_id | hard / enabled=false | – | no |
| card_templates | CardTemplate | workspace_id, kind, name, payload JSON, created_by (**no FK**) | workspaces (Cascade) | – | (workspace_id,kind,id) | hard | – | no |
| time_entries | TimeEntry | card_id, board_id, user_id, minutes, spent_on, note | cards (Cascade); user_id (SET NULL, SQL) | – | (card_id,spent_on desc,id desc); (board_id,spent_on); (workspace_id,user_id,spent_on); user_id | hard | note | no |
| time_timers | TimeTimer | user_id PK, card_id | cards (Cascade); users (Cascade, SQL) | PK | card_id | hard | – | no |

### 3.2 SQL-only objects (not visible in schema.prisma)

| Object | Kind | Migration | Enforces |
|---|---|---|---|
| `lanefold_before_user_delete()` on `users` BEFORE DELETE | trigger + plpgsql | 20261103130000_account_deletion_cleanup (later revised) | Locks all the user's workspaces (id order); RAISE `last_workspace_owner` (sole owner of shared ws), `paid_workspace` (solo ws with plan ≠ free), `workspace_needs_action` (solo ws with cards/files/chat beyond untouched `general`); deletes solo empty workspaces (+ their conversations, activity, card_links, notifications, attachments); deletes Inbox boards (`inbox_of = OLD.id`) and their conversations/activity/links/notifications; decrements `workspaces.member_count`; nulls `orders.email`, `memberships.email` |
| `lanefold_enqueue_file(col)` on boards(bg_file_id), cards(cover_file_id), attachments(file_id) AFTER DELETE | trigger | 20261103130000 / 20261118150000 | Inserts file id into `file_deletions` outbox (ON CONFLICT DO NOTHING); `file-cleanup` job deletes bytes |
| `lanefold_attachment_storage()` attachments AFTER DELETE WHEN ready AND size>0 | trigger | 20261103130000 | `workspaces.storage_used_bytes -= size` (floored 0) |
| `cards_lane_entered()` BEFORE UPDATE OF lane_id, archived_at | trigger | 20261104230000_stale_cards | `lane_entered_at = now()` on lane change or restore |
| `cards_due_time()` BEFORE UPDATE OF due_date, due_at, due_remind_minutes | trigger | 20261105065115_card_due_time | clears due_at when due_date changes alone; clears due_remind_minutes when no due_at |
| `checklist_items_due_time()` | trigger | 20261105150000 | same rule for checklist items |
| ~43 FKs to `users` (list in 3.3) | FK | account_deletion_cleanup + each later feature migration | cascade personal rows / SET NULL authored columns |
| CHECKs | CHECK | various | user_profiles theme/radius/density/email_notify_mode/digest_hour 5–12; workspaces member_count≥0, storage_used_bytes≥0; workspace_members role ∈ owner/admin/member/viewer; workspace_invites role ∈ admin/member/viewer/guest (guest ⇒ board_id) + board_role; join_links role ∈ admin/member/viewer; boards visibility/bg_kind/stale_days ∈ {3,7,14,30}/invite_link_role ∈ member/viewer/member_invites; board_members role; lanes card_count≥0; cards priority, due_at ⇒ due_date, due_remind_minutes ∈ {0,5,10,15,60,120,1440,2880}; checklist_items same two; card_links kind; conversations kind; messages kind; app_settings id=1, billing_mode ∈ PAID/FREE_FOR_ALL, brand_color `^#[0-9a-f]{6}$`; plan_limits max_boards≥1, flow_runs≥0; custom_fields type; card_dependencies not self; card_recurrences frequency, interval 1–99; card_templates kind; flows trigger_kind; time_entries minutes 1–1440; comment_reactions emoji 1–16 chars; flow_run_counts runs≥0; board_access_requests status |
| Partial / expression / GIN indexes | index | see * in 3.1 | `boards_inbox_of_workspace_id_key` is the only SQL-only UNIQUE |
| `COLLATE "C"` on position columns (lanes, cards, checklists, checklist_items) | column collation | 20261102120928_lanefold_mvp:662-665 | byte-order sort of fractional keys |
| `pg_trgm` extension | extension | 20261103100000_search_trigram | trigram search indexes |

Notably NOT in SQL: no CHECK on `boards.visibility`/`role` beyond the above, no CHECK on `workspaces.plan`, `messages.body_md` lengths are VARCHAR-only, no FK from any `*.workspace_id` on attachments/activity/notifications/card_links/conversations/saved_filters/memberships to `workspaces`, no FK from `card_links`/`message_card_refs`/`activity`/`notifications`/`card_board_exits` card or board ids.

### 3.3 `users.id` references and account deletion

Deletion path: `POST /site-api/auth/delete-account` (src/platform/auth/security-routes.ts:476-503) → `db.user.delete` (:496) → trigger `lanefold_before_user_delete` → FK actions. Preflight: `GET /site-api/account/delete-preflight` (src/server/routes/account-preflight.ts:32) mirrors the trigger's 3 blockers.

| Column | FK action | Effect on delete |
|---|---|---|
| user_roles, refresh_tokens, password_resets, email_verifications, email_changes, recovery_codes, sign_in_codes `.user_id` | CASCADE | personal auth rows removed |
| orders.user_id, memberships.user_id | SET NULL | + trigger nulls `email`; payment history kept |
| user_profiles, workspace_members, workspace_removals, board_members, board_stars, board_removals, board_access_requests.user_id, card_members, card_watchers, stale_reminders, due_reminders, item_due_reminders, comment_mentions, comment_reactions, notifications.user_id, saved_filters, conversation_members, message_reactions, message_mentions, time_timers `.user_id` | CASCADE | personal rows removed; trigger first decrements `workspaces.member_count` |
| workspaces.created_by, workspace_invites.created_by, workspace_join_links.created_by, boards.created_by, cards.created_by, conversations.created_by, checklist_items.assignee_id, comments.author_id, attachments.uploaded_by, activity.actor_id, notifications.actor_id, messages.sender_id, time_entries.user_id, board_access_requests.decided_by | SET NULL | authored content kept as "Deleted user" |
| boards.inbox_of | no FK | trigger deletes those boards (0 rows on live: inboxes converted to private boards by 20261122110000) |
| **card_recurrences.created_by** | **no FK, not cleaned** | dangling id; used as `activity.actor_id` by recurring job → FK violation (MAP-F1) |
| **lane_prefs.user_id** | **no FK, not cleaned** | orphan rows (pinned/watching) stay forever (MAP-F2) |
| flows.created_by, card_templates.created_by | no FK, not cleaned | dangling id; only compared to viewer id (`mine`, card-templates.ts:128/258); ids never reused → harmless |
| workspaces.archived_by, boards.invite_link_by | no FK, not cleaned | invite link made by a deleted user: `boardAccess(db, board, inviteLinkBy)` fails → link stops working (board-seats.ts:150-153), acceptable |
| digests.user_id | no FK | removed via notifications cascade |
| audit_events.actor_user_id, auth_state.owner_user_id (managed), user_roles/role_permissions.granted_by | no FK | audit trail keeps the numeric id (no email); auth_state cleared by route (security-routes.ts:494) |

### 3.4 Drift (schema vs live `audit_live`)

`prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma` (run read-only from `$S/repo`): the ONLY differences are (a) DROP of 43 `*_fkey` constraints to `users` (SQL-only by design) and (b) DROP of the 4 GIN trigram indexes. Partial indexes, CHECKs and triggers are not reported by Prisma. So any future `migrate dev --create-only` emits 43 FK drops + 4 index drops that must be hand-deleted (MAP-F3). No missing/extra tables or columns.

### 3.5 Destructive / data-rewriting migrations

| Migration | What it destroys or rewrites |
|---|---|
| 20261103083657_drop_job_board | `DROP TABLE "jobs"` (template job board) |
| 20261103090000_remove_job_permission | deletes `site:job:manage`, rewrites roles |
| 20261103110000_sign_up_by_address | drops `pending_sign_ups.code_hash, tries` |
| 20261103120000_no_email_change_undo | drops `email_changes.old_email` |
| 20261103130000_account_deletion_cleanup | deletes orphan Inbox boards, orphan rows of 12 personal tables, orphan solo workspaces; nulls orphan authored ids; nulls orders/memberships email+user_id of missing users |
| 20261104210000_card_number | backfills `cards.number`, `boards.next_card_number` |
| 20261105120000_custom_field_position | backfills position |
| 20261113120000_member_permissions_out_of_site | deletes/renames permission codenames (`site:board:share`→`board:share`, `site:board:flows`→`board:flows`) |
| 20261118120000_plan_member_limits | rewrites plan_limits.max_members (10/50/500) |
| 20261118130000_message_reactions_one_per_user | deletes all but newest reaction per (message,user); PK changed |
| 20261118140000_chat_edit_rev_and_indexes | drops message_reactions PK/unique and an index |
| 20261118150000_chat_attachments | deletes attachments whose message no longer exists |
| 20261120090000_inbox_per_workspace | drops `boards_inbox_of_key` |
| 20261122100100_plan_file_size_ceiling | caps plan max_file_bytes |
| 20261122110000_trello_limits | rewrites all plan_limits (free 10 members/10 boards/10 MB/250 runs; pro 500/∞/250 MB/1000; team 500/∞/250 MB/∞), resets every `workspaces.member_limit`, seats each Inbox owner as board admin/viewer, ARCHIVES Inboxes whose owner left, converts all Inboxes to private boards (`inbox_of = NULL`) |


## 4. State machines

Roles: workspace rank viewer 1 < member 2 < admin 3 < owner 4 (`membership()`, src/server/workspaces.ts:50). Board role is derived (`resolveAccess`, src/server/board-access-via.ts): ws owner/admin → board admin; ws viewer → board viewer; ws member → their seat role or board default; guest (seat, no ws membership) → seat role capped at member. "RO" = workspace read-only (`getEntitlements().readOnly`); writes answer 409 `workspace_read_only`, "remove"/"revoke" actions stay allowed so a workspace can heal.

### 4.1 Workspace

| From → To | Who | Endpoint / job | What must happen (and does, per code) |
|---|---|---|---|
| ∅ → active | any signed-in user | `POST /workspaces` boards.ts:661 | one tx: `workspaces` (createdBy=me, memberCount 1, plan free), `workspace_members` owner, `#general` channel; cap 10 non-archived workspaces with `createdBy=me` (users row `FOR UPDATE`). Cap is not adjusted by transfer (MAP-17) |
| active → over limit (grace) | system | lazily in `getEntitlements` entitlements.ts:227; `grace-sweep` 04:20 UTC (sweeps.ts:85); plan change (payments-hooks.ts, sweeps.ts:57); `PUT /billing/settings` mode change; `PATCH /billing/plans/:plan` | PAID mode and `member_count > plan.max_members` → `grace_until = now()+grace_days` (default 14). Only MEMBERS trigger grace; boards/files/flows over limit only block new use |
| grace → read-only | time | computed: `grace_until ≤ now` (entitlements.ts:111) | every write route 409 `workspace_read_only`; timed reminders, recurring cards, flows skip frozen workspaces (`frozen()` due-reminders.ts) |
| grace / read-only → active | ws admin (removes members), buyer (upgrade), site owner (FREE_FOR_ALL / raises limit) | `DELETE /workspaces/:id/members/:u`, payment hooks, `PUT /billing/settings`, `PATCH /billing/plans/:plan`, `grace-sweep` | `grace_until = NULL` when back under or FREE_FOR_ALL (entitlements.ts:348-374). Changing `grace_days` alone does not move running clocks (MAP-13) |
| active → archived | ws owner | `POST /workspaces/:id/archive` workspace-settings.ts:138 | `archived_at`, `archived_by` (no FK); audit `workspace.archived`; `membership()` and `boardReachable` hide everything (all members lose access, chat included). **Paid subscription keeps billing** (MAP-5). Nothing deleted |
| archived → active | ws owner (owner check inside the `where`) | `POST /workspaces/:id/restore` workspace-settings.ts:156 | clears archive columns; audit; no board-cap / workspace-cap re-check |
| owner A → owner B | ws owner | `POST /workspaces/:id/transfer` workspace-settings.ts:106 | ws row `FOR UPDATE`; target (any role, must be a member) → owner; A → admin; audit `workspace.ownership_transferred`; subscription and `createdBy` unchanged |
| solo empty → deleted | account deletion only | DB trigger `lanefold_before_user_delete` (migration 20261103130000:170-262) | deletes empty solo workspaces; refuses (whole delete rolls back) when sole owner with members, paid solo, or solo with real content. No route hard-deletes a workspace |

### 4.2 Membership, invites, join links, board invites, access requests

| Object / transition | Who | Endpoint | What happens |
|---|---|---|---|
| Join link: created | ws admin+ (`canGrant`: role ≤ own, never owner) | `POST /workspaces/:id/join-links` members.ts:716 | token `lj_…` (sha256 stored), role, expiry 1-30 d, maxUses 1-100; refused RO / at member limit / >30 links+invites per ws per hour (Site Cache) |
| Join link: revoked | ws admin+ (admin cannot revoke owner-made) | `DELETE …/join-links/:linkId` members.ts:772 | `revoked_at`; audit |
| Join link: used | any signed-in (not already member, not removed after link made) | `POST /invites/accept` members.ts:1124 | tx: conditional `uses < max_uses`, not revoked/expired, maker still admin+; seat via `member_count < maxMembers` (conditional); `workspace_members` insert; audit; 10 bad tokens / 10 min / user → 429 |
| Email invite (ws): created | ws admin+, verified email for sending | `POST /workspaces/:id/invites` members.ts:856 | `workspace_invites` (token `iv_…` hashed, email, role, 1-30 d); optional email via `invite-emails` job (sealed address+token); caps 30/ws/h, 10/inviter/h, 5 sends/invite |
| Email invite: accepted | the holder of the token whose **verified** account email matches | `POST /invites/accept` | single use (`used_at` conditional); seat; for a board-guest invite (`board_id` set) → `board_members` seat via guest cap (= plan maxMembers) |
| Email invite: revoked / resent | ws admin+ | `DELETE …/invites/:inviteId` members.ts:961, `POST …/invites/:inviteId/email` members.ts:993 | hard delete / requeue email; `where` lacks `boardId: null` (MAP-6) |
| Board invite (guest or member) | board admin, or board member when `member_invites='members'` | `POST /boards/:id/invites` board-members.ts:442 | existing ws member → seated at once; else `workspace_invites` row with `board_id`, guest role, 14 d, email job |
| Board invite link | same (`canInvite`) | `POST/DELETE /boards/:id/invite-link` board-members.ts:591/612 | token `bl_…` hashed on `boards.invite_link_hash`; accept through `/invites/accept` (seat, guest cap); 20 links/user/h |
| Board self-join | ws member/viewer, board `self_join` on, non-private | `POST /boards/:id/join` board-members.ts:368 | `INSERT … SELECT` guarded; activity + audit |
| Access request: none → pending | any signed-in user | `POST /boards/:id/access-request` board-access-requests.ts:78 | upsert (reopens approved, or declined > 7 d ago); notifies ≤20 approvers; 10 new/user/h; board-existence oracle (MAP-9) |
| pending → approved | `canInvite` on the board | `POST /access-requests/:id/approve` :145 | claim `UPDATE … WHERE pending`; `acceptSeat` under ws `FOR UPDATE` (guest cap); lifts earlier removals; notify + `access-request-emails` job + audit |
| pending → declined | `canInvite` (revoking) | `POST /access-requests/:id/decline` :201 | status declined; audit |
| Role change | ws admin+; owner untouchable; admin manages only member/viewer; never grant above own / owner | `PATCH /workspaces/:id/members/:u` members.ts:531 | conditional on old role (race → 409); demote to viewer also sets board seats to viewer; audit |
| Removed | ws admin+ (`canManageMember`) | `DELETE /workspaces/:id/members/:u` members.ts:591 | ws row `FOR UPDATE`; delete membership, board seats, card members, conversation members, notifications; `member_count −1`; upsert `workspace_removals` (blocks old links); audit. Subscriptions bought by the removed person untouched (MAP-1) |
| Left | the member | `POST /workspaces/:id/leave` members.ts:626 | as removal; last owner → 409 `last_owner` |
| Board seat removed / left | board admin (`revoke`), self | `DELETE /boards/:id/members/:u` board-members.ts:319 | seat + card members/watchers/notifications for that board; `board_removals` |

### 4.3 Board, lane, card

| Entity: transition | Who | Endpoint | What happens |
|---|---|---|---|
| Board: ∅ → active | ws member+ (viewer 403, guest 404) | `POST /workspaces/:id/boards` boards.ts:713; `POST /boards/:id/duplicate` board-extras.ts:204; Trello import start | rev 1, creator seat admin; 20/user/ws/h (advisory lock 7102); plan `maxBoards` under ws lock |
| Board: active ↔ archived | board admin | `PATCH /boards/:id {archived}` boards.ts:874 | archive clears share token, public→workspace; restore counts against maxBoards; activity; rev |
| Board visibility private / workspace / public | board admin; public needs site permission `board:share` | `PATCH /boards/:id {visibility}`, `POST/DELETE /boards/:id/share` board-share.ts:66/115 | leaving public clears token; → private drops notifications of non-seated people; share token SHA-256, expiry 7/30/90/none, rotate on re-POST; public page `/b/<token>/` |
| Lane: open ↔ archived | board writer | `POST /lanes/:id/archive` boards.ts:1093, `POST /lanes/:id/restore` board-extras.ts:163 | rev + `updated_rev`; cards untouched; ≤50 open lanes |
| Lane: copy / move cards / sort / archive all cards | board writer | lane-actions.ts:98/176/242/272 | rev; lane cap 500 cards; lane copy 30/user/h |
| Card: create | board writer | `POST /lanes/:id/cards` boards.ts:1133 (≤20 per call), message → card chat-extras.ts:152, recurring job, import | `card_number` per board, lane `card_count` (cap 500), activity, rev |
| Card: move (same board) | board writer | `POST /cards/:id/move` boards.ts:1233 | fractional `position` COLLATE "C"; RO checked under the lock; one row updated |
| Card: move / copy to another board | writer on source (copy: read, but writer for private/Inbox source) + writer on target, same workspace, target not Inbox | `POST /cards/:id/move-to-board` / `copy-to-board` card-move-board.ts:104/209 | both boards rev; assignees re-filtered by target seat; card refs re-scoped |
| Card: active ↔ archived | board writer | `POST /cards/:id/archive` / `restore` boards.ts:1336-1337; bulk card-bulk.ts:241 | `archived_at`; lane count ±1; restore needs open lane under cap; no hard delete of cards anywhere |
| Card: copy (same board) | board writer | `POST /cards/:id/copy` card-fields.ts:291 | assignees copied verbatim (MAP-10) |

### 4.4 Conversation and message

| Transition | Who | Endpoint | What happens |
|---|---|---|---|
| Channel created / `#general` | ws member+ (channels: non-admin 5/h, 10 total; 50 live per ws); `#general` with each workspace | `POST /workspaces/:id/conversations` chat.ts | DM pair unique key; DM+group 30/user/ws/h |
| Board chat | any board role (guest → 404) | `POST /boards/:id/conversation` chat.ts:1030 | idempotent, one per board |
| Channel active ↔ archived | ws admin+ | `PUT/DELETE /conversations/:id/archive` chat.ts:1293/1305 | archived = read-only; audit |
| Message sent | conversation writer | `POST /conversations/:id/messages` | `unique(conversation_id, client_id)` retry → same message; `last_seq` bump; 20/min + 300/h per user exact |
| Message edited | sender only, conversation writable | `PATCH /messages/:id` chat.ts:1366 | `edited_at`; soft 60/min |
| Message deleted (soft) | sender any time; moderators (channel: ws admin+, board chat: board admin) | `DELETE /messages/:id` chat.ts:1434 | `deleted_at`, body cleared; system messages 403 |
| Pinned ↔ unpinned | DM/group: writer; channel/board: moderator | `PUT/DELETE /messages/:id/pin` chat.ts:1528 | `pinned_at` |
| Member loses access | removal from ws / board | members.ts:187, board-members.ts | `conversation_members` rows deleted; every chat query joins live `workspace_members` |

### 4.5 Plan / subscription / order (detail in §6)

| From → To | Trigger | Where | Effect |
|---|---|---|---|
| free → checkout started | ws admin+ in PAID mode | `POST /workspaces/:id/billing/checkout` billing.ts:177 | platform `createCheckout` (price key from `plan_limits`), no DB write |
| checkout → paid order | platform event `checkout.paid` or visitor confirm `GET /checkout/:id` | payments-hooks.ts:248 `recordOrder` | `orders` unique `checkout_id`; failed → paid allowed, paid never → failed |
| membership started / renewed / past_due | platform event | payments-hooks.ts:259 `recordMembership` + `applyWorkspacePlan` | `memberships` unique `subscription_id`, stale events ignored (`last_event_at`); ws plan = highest granting plan; superseded subs cancelled at period end (≤5) |
| paid → canceled (at period end) | ws owner, or buyer while still admin+ | `POST /memberships/:id/cancel` checkout.ts:351 | platform cancel; plan kept until `access_ends_at`; immediate cancel → free now |
| canceled / expired → free (or next granting plan) | daily `plan-sweep` 04:00 UTC | sweeps.ts:16 | conditional UPDATE on old plan; grace restarted; audit `workspace.plan_changed` (actor null) |
| refunded | platform event | payments-hooks.ts:278 | order `refunded` / `partially_refunded`; full refund cancels immediately only if exactly one matching active sub |
| PAID ↔ FREE_FOR_ALL | site owner (`site:billing:manage`) | `PUT /billing/settings` billing.ts:274 | caches dropped; `startGraceForOverLimit(all)`; audit `billing.mode_changed`; nothing deleted |

### 4.6 Account (managed auth) and account deletion
| State / transition | Trigger (who) | Endpoint / job | What happens |
|---|---|---|---|
| (none) → pending sign-up | anyone | POST /auth/register | `pending_sign_ups` row per (email, browser cookie hash), 24 h; nothing in `users`; code + link mailed (1 mail / 15 min / address); taken verified address → `account_exists` notice only |
| pending → verified account | same browser + inbox | POST /auth/register/verify (code or link) | `users` row (`email_verified_at` set, role `member`), pending rows for the address closed, session started, audit `user_registered`; lands on `/app` (or `/dashboard/` if admin, after-sign-in.ts) |
| legacy unverified account → claimed | whoever proves the inbox | /verify-email, /reset-password, /code/verify, /register/verify | `claimUnconfirmed`: password → `!` (or the prover's), 2FA + recovery codes wiped, `endAll` |
| signed out → signed in | user | /login, /code/verify, /login/two-factor, /owner | refresh family + 10-min access JWT; suspended → 403; unverified → re-enters pending flow |
| session refresh | browser | POST /auth/refresh | rotation; reuse outside 10 s grace → family revoked + audit; suspended/removed owner → family revoked |
| 2FA off → pending → on | user (password) | /two-factor/setup → /two-factor/enable | pending sealed secret, then enabled + 10 recovery codes; login now answers 202 challenge |
| 2FA on → off | user (password) or admin (`site:user:update`, canDelegate) | /two-factor/disable, /admin/users/:id/two-factor/disable | secrets + recovery codes wiped, email `two_factor_off` |
| email change requested → confirmed / cancelled / expired | user (password) / new inbox / old inbox | /auth/email → /email/confirm or /email/cancel | confirm: `endAccess('email')` all devices out, old address notified; cancel: HMAC link from the old address while still waiting |
| password change / reset | user / inbox | /change-password, /forgot-password → /reset-password | `endAccess('password')` (all sessions, links, codes); notice email |
| active → suspended → active | site admin with `site:user:update` + canDelegate (never owner, never self) | PATCH /admin/users/:id | suspend: `endAccess('suspended')`; login answers 403 after a correct password |
| any → signed out everywhere | user / admin | /logout-all, /admin/users/:id/sessions/revoke | `endAccess` |
| owner seat | platform "View as admin" only | GET/POST /auth/owner; `stillOwner` on each refresh | seat in `auth_state`; site changing hands strips the old owner's role + sessions |
| active → deleted | user (password or `DELETE` for passwordless; never the owner account) | POST /auth/delete-account (managed: only `DELETE FROM users`) | Lanefold rules live in DB trigger `lanefold_before_user_delete` (prisma/migrations/20261103130000_account_deletion_cleanup/migration.sql:170-262): locks all their workspaces; RAISES `last_workspace_owner` (sole owner with other members, archived too), `paid_workspace` (sole member of non-free), `workspace_needs_action` (sole member, workspace has cards outside their Inbox, files, non-default chat or messages) → whole delete rolls back, client gets generic 500; otherwise deletes their empty solo workspaces, their Inbox board(s) with cards/activity/links/notifications/conversations, decrements `member_count` everywhere, wipes `orders.email`/`memberships.email`. FKs then CASCADE personal rows (user_roles, refresh_tokens, password_resets, email_verifications, email_changes, recovery_codes, sign_in_codes, user_profiles, workspace_members, board_members, board_stars, card_members, card_watchers, comment_mentions, comment_reactions, conversation_members, message_reactions, message_mentions, notifications (→ digests), saved_filters, workspace_removals, board_removals, board_access_requests (as requester), due_reminders, stale_reminders, item_due_reminders, time_timers) and SET NULL authored rows (comments.author_id, messages.sender_id, activity.actor_id, cards/boards/conversations/workspaces.created_by, workspace_invites/join_links.created_by, attachments.uploaded_by, notifications.actor_id, checklist_items.assignee_id, time_entries.user_id, board_access_requests.decided_by, orders/memberships.user_id). AFTER DELETE triggers on attachments/cards/boards queue files in `file_deletions` and give storage bytes back. UI pre-checks with Lanefold `GET /site-api/account/delete-preflight` (src/server/routes/account-preflight.ts:32). Columns holding a user id with **no FK** (left dangling): `lane_prefs.user_id`, `card_recurrences.created_by`, `card_templates.created_by`, `flows.created_by`, `workspaces.archived_by`, `audit_events.actor_user_id`, `user_roles.granted_by`, `role_permissions.granted_by` (live `pg_constraint` on audit_live). |


## 5. Background jobs, integrations, configuration

Delivery: the platform POSTs `/site-api/_platform/jobs` (HMAC `x-site-signature` with `SITE_JOBS_SECRET`, src/platform/background.ts:356); handlers in src/server/background.ts; lists and schedules in background.json. Locally (no Site Key) jobs run in-process when sent. Platform quota (SPEC §4.2): 10 jobs added/min by default, 32 KB data, 60 s run, at-least-once. Every handler throws "Site Database is off" when `getDb()` is null (retry).

| List | Trigger / schedule | Retries / concurrency | Batch bound | Idempotency | What it does / sends |
|---|---|---|---|---|---|
| `invite-emails` | sent per invite request (`enqueueInviteEmails`, members.ts:927, 1091; board-members.ts:536), key `invite-email-<id>-<n>` | 4 / 2 | ≤5 items per job, 40 s budget (jobs/invite-email.ts:26-28) | job key; `email_status` conditional (`not 'sent'`); Resend `Idempotency-Key: invite-<id>-<hash16>`; re-checks inviter still may email | Resend email with the invite link to a non-user address; address + raw token sealed with `JWT_SECRET` in job data (never plain) |
| `access-request-emails` | sent on approve (board-access-requests.ts:194), key `access-approved-<id>-<decidedAt>` | 4 / 2 | 1 request | job key + Resend idempotency key; old jobs no-op after re-decision | "access granted" email to the requester (address read from `users` at send time) |
| `notification-emails` | cron `*/15 * * * *` | 3 / 1 | 50 people/run, 40 s (jobs/notification-email.ts:24) | per-user cursor claimed by compare-and-set before send; Resend key `notif-<user>-<maxId>` | immediate or digest email of mentions/assignments to users who opted in (`user_profiles.email_notify_mode`, default off); only active + verified users. No unsubscribe link / header (MAP-3) |
| `morning-digest` | every hour | 3 / 1 | 200 people/page, ≤5000 scanned, 50/batch, ≤2000 workspaces, 40 s (jobs/morning-digest.ts:40-49,126) | `ON CONFLICT (user_id, day) DO NOTHING` + key `digest-<user>-<day>` | daily digest email at the user's local hour 5-12 (latest 14) |
| `due-reminders` | every hour | 3 / 1 | 25 cards/page, 500/run, 40 s (due-reminders.ts:37-40) | claim rows `ON CONFLICT DO NOTHING RETURNING` in `due_reminders` / `item_due_reminders`; pruned after 7 d | in-app notifications (and so email via the job above) for cards/items due soon; skips frozen workspaces |
| `due-reminder-at` | **one job per card / checklist item** whose due time or reminder changed (card-detail.ts:757, 964, 1043), key `due-<card>-<minute>` / `item-due-<item>-<minute>` | 3 / 2 | 1 card | job key + claim table | precise-time reminder; soft budget 120 jobs/user/h; on `JobRejected` the hourly run covers it (MAP-7) |
| `stale-cards` | daily 05:00 UTC | 3 / 1 | 25/page, 500/run, prune 1000 (stale-cards.ts:28-33) | claim keys `ON CONFLICT DO NOTHING` | notify assignees/followers of cards idle past `boards.stale_days` |
| `recurring-cards` | every hour | 3 / 1 | 25 rules/page, 200/run, 40 s; copies ≤50 labels/members/fields, 20 checklists × 100 items (recurring-cards.ts:24-27,104-107) | rule row `FOR UPDATE` + `next_run_on` re-check in the same tx | creates the next card copy; writes `activity.actor_id = created_by` (fails forever after that user is deleted, MAP-4) |
| `flows-daily` | every hour | 3 / 1 | 20 flows/page, 10 pages, 200 cards/flow, 40 s (jobs/flows.ts:18-21) | `flows.last_run_on` claim once per UTC day + `resume_after` | runs `daily_due` Flows (comment, move, label, assign, notify actions) |
| `plan-sweep` | daily 04:00 UTC | 3 / 1 | 100/page × 40 pages (jobs/logic.ts:5-7) | conditional UPDATE on the old plan | ended subscriptions → highest still-granting plan or free; grace restart; audit `workspace.plan_changed` |
| `grace-sweep` | daily 04:20 UTC | 3 / 1 | 100 × 40 | idempotent set/clear | start/clear `grace_until` |
| `old-data-cleanup` | daily 04:40 UTC, data `{inviteDays:30, notificationDays:90}` | 3 / 1 | 500/delete batch × 20; uploads 25 × 4; sessions 5000 × 20 (sweeps.ts:7-10, logic.ts:8-9) | plain deletes by age | old invites, join links, read notifications (90 d), very old unread, stale unfinished uploads, expired `refresh_tokens`, old `login_attempts` |
| `file-cleanup` | every hour | 3 / 1 | 25/batch × 20, 5 parallel, give up after 20 attempts, keep done rows 7 d (jobs/files.ts:7-11) | `file_deletions.done_at` | deletes platform files queued by AFTER DELETE triggers / app code |

### Webhooks and outside services

| Direction | Endpoint / service | Auth | Notes |
|---|---|---|---|
| in | `POST /site-api/_platform/jobs` | HMAC `x-site-signature` (`SITE_JOBS_SECRET`), size-capped body, replay check | managed core |
| in | `POST /site-api/_platform/payments` | same HMAC; event-id dedup (`running` set + `alreadyHandled`/`markHandled`, check-then-run, MAP-18) | → `paymentHooks` (src/server/payments-hooks.ts) |
| in (visitor) | `GET /site-api/checkout/:id` | none (pcs id), 120/10 min/IP | also runs the hooks ("confirm") |
| out | platform API (`/api/site/v1/...` at `SITE_URL` origin) | `SITE_KEY` | files (`createUpload`/`completeUpload`/`fileUrl`/`deleteFile`: card attachments, chat files, board backgrounds), payments (`createCheckout`, `getCheckout`, `listGateways`, `cancelMembership`), jobs (`sendJob`), the 7 relayed account emails (managed auth). Video: not used |
| out | Resend `https://api.resend.com/emails` (fixed origin, `redirect: manual`, 8 s timeout; src/server/mail/send.ts:12-58) | owner secret `RESEND_API_KEY`, sender `MAIL_FROM` | invite, access-approved, notification, digest emails; header-injection guards on `to`/subject/from |
| out | owner's own Stripe / PayPal / Ezypay | — | kit present in `src/platform/payment-providers/` but **not wired** (no import in src/server, src/pages, src/portal) |

### Environment variable names (values never read)

`src/platform/config.ts`: `SITE_URL`, `SITE_PREVIEW`, `SITE_KEY`, `DATABASE_URL`, `SITE_DB_TRANSPORT`, `SITE_JOBS_SECRET`, `JWT_SECRET` (≥32 chars), `SITE_OWNER_ID`, `SITE_DEMO_LOGIN`; build flags `import.meta.env.PROD/DEV`, `process.env.NODE_ENV` (local-dev.ts:40). Owner secrets via `config.ownerSecret`: `RESEND_API_KEY`, `MAIL_FROM` (mail/send.ts:41-42). Locally the audit servers also honour `CLOUDFLARE_INCLUDE_PROCESS_ENV`.

### Settings and flags

| Setting | Where | Values / default | Who changes it |
|---|---|---|---|
| `app_settings.billing_mode` | table `app_settings` id=1 (CHECK) | `PAID` (default) / `FREE_FOR_ALL` | `PUT /billing/settings` (`site:billing:manage`, owners) |
| `app_settings.grace_days` | same | 0-365, default 14 | same |
| `app_settings.maintenance_message` | same | text | **no route**; catalogue codename `site:maintenance:manage` exists unused |
| `plan_limits` rows | table | free/pro/team: max_members, max_boards, max_file_bytes, flow_runs_per_month, audit_log, purchasable, price_key_monthly | `PATCH /billing/plans/:plan` (`site:plans:manage`) |
| auth settings | src/server/auth-settings.ts | `registration: 'open'`, `afterSignInPath: '/app'` | code |
| per-user mail | `user_profiles.email_notify_mode` off/digest/immediate (default off); `digest_hour`, `digest_tz` | user | `/notification-email`, `/morning-digest` routes |
| per-board | `boards.self_join`, `member_invites`, `stale_days`, `visibility`, share token | board admin | board routes |
| Site Cache keys | `app:settings`, `app:config` (1 h), `billing:plans:v2` (24 h), `pubboard:<id>:` | — | cleared by the routes that write them |
| Permission catalogue | src/server/permissions.ts | `site:billing:manage`, `site:plans:manage`, `site:workspace:read`, `site:maintenance:manage`, `board:share`, `board:flows`, plus managed `site:user:*`, `site:role:*` | `/dashboard` Roles |

## 6. Money and limited-resource flows

### 6.1 Money flow (checkout → hooks → plan)
| Step | Where | What happens |
|---|---|---|
| 1. Start | `POST /workspaces/:id/billing/checkout`, billing.ts:177-240 | Needs ws admin+ and PAID mode. The plan must outrank the current one. Blocked when a running sub of ≥ rank exists (billing.ts:198-206). The price comes from `plan_limits.price_key_monthly`, never from the client. Idempotency key sha256(`plan-checkout:<ws>:<plan>:<gateway>:<hour bucket>`)[:48] (billing.ts:217). `customerRef=<buyerUserId>:<wsId>`, metadata `{workspaceId, plan}` (billing.ts:225-226). The general `POST /checkout` refuses plan price keys (checkout.ts:173) and strips `workspaceId`/`plan` metadata (checkout.ts:101) |
| 2a. Event | `POST /site-api/_platform/payments` → `handlePaymentDelivery`, platform/payments.ts:539 | HMAC `x-site-signature` with `config.jobsSecret` (401 otherwise). Body is size-capped. Dedup by event id: `running` set in the isolate plus `alreadyHandled`/`markHandled`. A hook that throws → 500 → the platform retries (1 min, 2 min, 10 min, 1 h) |
| 2b. Confirm | `GET /checkout/:id`, checkout.ts:238-275 | Public, IP-limited 120/10 min. When paid, it runs `onCheckoutPaid` and `onMembershipChanged` with a synthetic event `confirm_<id>`, `createdAt=paidAt`. A failure → `recorded:false` |
| 3. onCheckoutPaid / Failed | payments-hooks.ts:248-257 → `recordOrder` :50 | `orders` keyed by unique `checkout_id`. paid never becomes failed; failed may become paid. P2002 race = already recorded. Stores email (lower-case), userId, amount, metadata |
| 4. onMembershipChanged (started/renewed/past_due/canceled) | payments-hooks.ts:259 | `recordMembership` :87: `memberships` keyed by unique `subscription_id`. Conditional update `lastEventAt ≤ eventAt`, so stale events change nothing. Writes priceKey, mode, status, currentPeriodEnd, accessEndsAt, workspaceId and userId from the ref. If not stale: `applyWorkspacePlan` :132 picks the highest-rank plan among granting memberships (this one, if `modeGrants && grantsAccess`, plus others with status active/trialing/past_due or access_ends_at>now; live only in prod). With none → `free`, and only if the ws is still on the event's plan. The update is conditional on the old plan (`workspaces.plan`, `member_limit`). Then `startGraceForOverLimit(restartExpired)` and audit `workspace.plan_changed`. Then `cancelSupersededMemberships` :181 keeps one running sub per ws (highest rank, then healthy, then oldest) and cancels the others **at period end** through the platform (≤5). For a confirm, errors are swallowed; for an event they throw and are retried |
| 5. onRefund | payments-hooks.ts:278 | Order missing → throw (retry). Full refund → `orders.status=refunded` (final). Partial refund → `partially_refunded` (only from paid). On a full refund, `cancelRefundedPlan` :219 cancels **immediately** only if exactly ONE active sub matches (ws, priceKey, userId). With 2 or more it only logs, and nothing is cancelled. Then `recordMembership` and `applyWorkspacePlan` |
| 6. User cancel | `POST /memberships/:id/cancel`, checkout.ts:351 | Allowed for the owner, or the buyer while still admin+ (owner only for an archived ws). `atPeriodEnd` defaults to true. Calls `recordMembership` (no eventAt), then `applyWorkspacePlan`. An immediate cancel drops to free at once |
| 7. Expiry | daily sweep `src/server/jobs/sweeps.ts:13-58` | Workspaces on a paid plan whose memberships no longer grant move to the highest plan still granted, else `free`, with a conditional UPDATE and a grace restart |
| 8. Over-limit | entitlements.ts:99-130, 337-378 | Only MEMBERS over the limit lead to grace (default `graceDays` 14) and then `readOnly`. Boards, files and flows over the limit only block new use. FREE_FOR_ALL caps at members 500, boards 1000, file 250 MB, unlimited flows. The clock starts lazily in `getEntitlements` (entitlements.ts:227) |


Live check impossible locally: `GET /checkout/gateways` and `GET /checkout/:id` answer 500 on :4399 because there is no Site Key (`SiteKeyMissing`, src/platform/payments.ts:193). The flow above is a code trace; it needs a sandbox Site Key to run.

### 6.2 Limits (numbers, file:line)

"soft" = Site Cache get-then-set counter (src/server/soft-limit.ts): not atomic, fails open when the cache is down. "DB" = exact bounded count on our own table.

| Limit | Value | file:line |
|---|---|---|
| Members page | 50 | members.ts:68 |
| Join-link / invite list page | 30 | members.ts:69 |
| Links + invites created per workspace | 30 / hour (soft) | members.ts:71, 243-261 |
| Grantable roles | viewer, member, admin (never owner) | members.ts:72, 96 |
| Join link expiry | 1-30 days, default 7 | members.ts:298 |
| Join link max uses | 1-100, default 10 | members.ts:300 |
| Invite expiry | 1-30 days, default 7 | members.ts:319 |
| Invite emails per workspace | 30 / hour | members.ts:364 |
| Invite emails per inviter (all workspaces) | 10 / hour | members.ts:365 |
| Email sends per invite | 5 | members.ts:367 |
| A queued invite email counts as lost after | 30 min | members.ts:373 |
| Invite email job batch | 5 items, 40 s run budget | jobs/invite-email.ts (MAX_BATCH, RUN_BUDGET_MS) |
| Invalid invite token attempts | 10 misses / 10 min per user → 429 | members.ts:1135 |
| Member seat | `member_count < limits.maxMembers`, conditional | members.ts:1355-1361 |
| Guest seats per workspace | = plan maxMembers (distinct non-member board seats), counted under the ws lock | board-seats.ts:41-57, 121-127 |
| Workspace name | 1-80 | workspace-settings.ts:43 |
| Archived workspaces listed | 50 | workspace-settings.ts:133 |
| Grace days | 0-365, default 14 | billing.ts:105, entitlements.ts:139 |
| Plan maxMembers | 1-499, null = unlimited (stored as 500) | billing.ts:113, lib/plan-limits.ts:6 |
| Plan maxBoards | 1-999, null = unlimited (cap 1000) | billing.ts:114, lib/plan-limits.ts:8 |
| Plan maxFileMb | 1-250 | billing.ts:115, lib/file-limits.ts:7 |
| Plan flowRunsPerMonth | 0-1,000,000, null = unlimited | billing.ts:116, lib/plan-limits.ts:10 |
| Fallback plan (plan row missing) | members 10, boards 10, file 10 MB, flows 0 | entitlements.ts:53-60 |
| Cards per lane (safety) | 500 | entitlements.ts:50 |
| Card templates per workspace | 50 | entitlements.ts:381 |
| Workspace checkout | 10 / 10 min per user | billing.ts:180 |
| Generic checkout start | 20 / 10 min per user or per IP | checkout.ts:162, 168 |
| Checkout confirm | 120 / 10 min per IP | checkout.ts:242 |
| Checkout body | 8 KB | checkout.ts:148 |
| Billing workspaces page | 20 | billing.ts:49 |
| Plans cache | 86,400 s; public plans `max-age=60` | billing.ts:53, 148 |
| App settings cache | 3,600 s | entitlements.ts:137 |
| Superseded subs cancelled per event | 5 | payments-hooks.ts:200 |
| Flows per board | 30 | flows/config.ts:31 |
| Flow actions | 1-3. Name ≤80, comment ≤500, dueInDays 0-30 | flows/config.ts:27-30 |
| Delete-preflight caps | 1000 counts, 50 blockers, 5 candidates | account-preflight.ts:24-26 |
| Workspace audit page | 30 | workspace-audit.ts:24 |
| Dev file stand-in | 25 MB, grant valid 15 min | files.ts:12, 28 |

| Workspaces you created (non-archived) | 10 (DB, under users-row lock) | boards.ts:57, 667 |
| Boards created per user per workspace | 20 / hour (DB, advisory lock 7102) | boards.ts:59, 435 |
| Plan boards | Free 10 (plan `max_boards`, under ws lock) | boards.ts `boardLimitReached` |
| Open lanes per board | 50 | boards.ts:54 |
| Cards per create call | 20 | boards.ts:55 |
| Board answer | 15 cards/lane first, 150 total; changes ≤300; lane page 30 | boards.ts:50-56 |
| Lane copy | 30 / user / hour (soft) | lane-actions.ts |
| Share link create/rotate | 10 / user / hour (soft) | board-share.ts |
| Share link expiry | 7 / 30 / 90 days / none | board-share.ts |
| Public board views | 120 / 60 s per hashed IP, then 20 misses / 10 min (soft) | public-board.ts |
| Board invite link | 20 / user / hour (soft) | board-members.ts |
| Board email-invite lookups | 30 / hour, audited | board-members.ts:442 |
| Board guest invite expiry | 14 days | board-members.ts |
| Access requests | 10 new / user / hour (DB); ≤20 approvers notified; re-request after decline 7 days | board-access-requests.ts |
| Comments | 20 / author / minute (DB) | card-detail.ts:51, 1099 |
| Unfinished uploads (card, background) | 10 / user / hour (DB) | card-detail.ts:51, 1254 |
| Timed reminder jobs | 120 / user / hour (soft; past it the job is skipped) | card-detail.ts:76 |
| Per card | 50 attachments, 20 checklists, 100 items/checklist, 20 items/request, 50 assignees, 10 mentions/comment, 20 distinct reactions/comment | card-detail.ts:51, 575 |
| Labels per board | 50 | card-detail.ts:51 |
| File size | plan `max_file_bytes` (Free 10 MB default), ceiling 250 MB; platform hard max 100 MB | card-detail.ts:476, 1249; lib/file-limits.ts:7 |
| Storage quota | **none enforced** (`storage_used_bytes` counted only; SPEC §9/§10 ask for a per-workspace quota) | entitlements.ts:13 |
| Custom fields | 20 / board, 30 options / field | field-shapes.ts:6 |
| Repeating cards | 200 enabled / workspace | lib/recurrence.ts:14 |
| Cards per lane | 500 | entitlements.ts:50 |
| Bulk actions | 50 cards, undo ≤8 steps | card-bulk.ts:59, 65 |
| Saved filters | 20 own + 30 shared per board | saved-filters.ts:33-35 |
| Trello import | 20 boards / user / ws / hour (DB); 300 chunks / user / hour (soft); 5000 cards, 50 lanes, 50 labels, 40 cards/chunk, ≤48 KB/chunk | import-export.ts:49, 138; lib/trello-import.ts:12-38 |
| Export | 20 / user / hour (audit_events count); ≤5000 cards, ≤200 comments/card | import-export.ts:50-55 |
| Chat messages | 20 / minute + 300 / hour per user (DB exact) | chat.ts |
| DM + group creation | 30 / user / ws / hour (DB) | chat.ts:674 |
| Channels | non-admin 5 / hour, 10 total per creator; 50 live per workspace | chat.ts |
| Chat edit / react / pin / read / mute | 60 / 120 / 60 / 300 / 30 per minute (soft) | chat.ts:232-236 |
| Chat attachments | 10 unconfirmed / hour + 20 unsent per user (DB); no storage quota | chat-files.ts |
| Message → cards | 10 cards per message | chat-extras.ts:152 |
| Search | 90 / minute / user (soft) | search.ts:29 |
| Sign-in / codes / sign-up (managed) | see §2 managed-core rate-limit column (e.g. code verify 10 fails / 15 min + 50 / 24 h per subject, 50 / 15 min per IP; sign-up 5 / IP / hour) | src/platform/auth/rate-limit.ts |
| Request body | 64 KB (Site API), 8 KB (checkout) | app.ts bodyLimit; checkout.ts:148 |


## 7. Findings noticed while mapping

These defects were spotted while building the map. Area reviewers should prove each one again and own the fix. There are 19: 1 High, 7 Medium, 11 Low.

| id | severity | title | location | evidence + label | failure scenario | impact | recommended fix | regression test | effort |
|---|---|---|---|---|---|---|---|---|---|
| MAP-1 | High | A buyer who is removed or demoted from a workspace keeps paying for its plan and cannot see or cancel it | src/server/routes/checkout.ts:306-312, 322-326, 360-372; members.ts:187 (`removeFromWorkspace` leaves memberships); account-preflight.ts:38-59 (blocks only sole owners) | **Likely**: code trace. Payments cannot run locally because there is no Site Key. The comment at checkout.ts:308-309 says this behaviour is intended | Admin A buys Team with their own card (customerRef `A:ws`). The owner removes A or demotes A to member. A's `GET /memberships` has no row, and `POST /memberships/<sub>/cancel` → 404. Renewals keep charging A's card for a workspace A cannot open. Deleting the account does not help, because the preflight lets admins delete | Money is charged to someone with no access and no in-app way to stop it, which leads to chargebacks (brief §2.3) | The buyer (`memberships.user_id = viewer`) can always see and cancel their own subscription, whatever their role. Or, when the buyer leaves, is removed, is demoted below admin or deletes the account, cancel at period end and tell the owner. Add a delete-preflight blocker: "you pay for workspace X" | Integration: fixture membership with userId=A, workspaceId=W; the owner removes A; A's `GET /memberships` lists it and `POST cancel` → 200 | M |
| MAP-2 | Medium | Board guests can never be assigned, @mentioned or notified, though they can comment on and follow cards | card-detail.ts:521-528 (`eligible`), :512 (`seatFilter`); card-watch.ts:38-52; notifications.ts:64-74; card-bulk.ts:216 | **Likely**: code trace, not reproduced live. Every query that decides who a card may name or who hears about it requires a `workspace_members` row. A guest has only a `board_members` seat | Guest G has a seat on board B. `PUT /cards/:id/members/<G>` → 404 `person`. A comment mentioning G drops the mention without any error. G comments (and so auto-follows), M replies, and G gets no notification | The outside collaborators the guest feature exists for cannot be given work or pinged, and they miss replies without knowing it | Decide the rule in SPEC. If guests collaborate, accept a seat on THIS board (never across the workspace) in `eligible`, `seatFilter`, `watchersToTell` and `notify` | Integration: assigning a guest → 200; mentioning a guest → a notification row; a reply on a guest-followed card → a notification; a guest of another board → 404 | M |
| MAP-3 | Medium | Notification and digest emails have no unsubscribe link and no `List-Unsubscribe` header | src/server/mail/send.ts:57-67; mail/notification-templates.ts:311; SPEC.md:227 | **Likely**: a grep for unsubscribe in mail, jobs and routes finds nothing. Not sent live (no `RESEND_API_KEY`) | A user opts into email, then loses access to the account. The mail keeps coming, and the footer link needs sign-in | Breaks SPEC's "unsubscribe" and the one-step opt-out that bulk-sender rules and GDPR expect. Hurts the reputation of the owner's sending domain | A signed per-user token URL that turns email off without sign-in (RFC 8058), plus `List-Unsubscribe` and `List-Unsubscribe-Post` headers | Unit test on the headers; integration: the token turns email off, a foreign token → 404 | M |
| MAP-4 | Medium | The recurring-card job fails on every run after the rule's creator deletes their account | jobs/recurring-cards.ts:80, 151; `card_recurrences.created_by` has no FK and the delete trigger does not clear it | **Likely**: code trace plus a live check: an `activity` insert with a missing actor raises `activity_actor_id_fkey` | A sets a repeat on a shared card, then deletes the account. On each run the activity insert violates the FK, the transaction rolls back and the rule stays due, forever | Teams silently stop getting their recurring cards | FK `created_by → users ON DELETE SET NULL` on `card_recurrences`, `flows` and `card_templates`, or `actorId: null` in the job | Integration: create a recurrence as A, delete A, run the job → the copy is created | S |
| MAP-5 | Medium | Archiving a workspace leaves its paid subscription billing | workspace-settings.ts:138-153 | **Likely**: code trace. Also listed as open item #13 in docs/product/owner-actions.md | The owner archives a Team workspace, and the subscription keeps renewing every month | Paying for a workspace nobody can use. Archive is the product's "delete", so this will happen often | Cancel granting subscriptions at period end on archive (or answer 409) and say so in the dialog | Integration: archiving with an active fixture membership → cancel is called, or 409 | S |
| MAP-6 | Medium | The workspace invite delete and resend routes also reach board invites | members.ts:960-987, 1004 (the list at :815 does filter `boardId: null`) | **Likely**: code trace | A workspace admin sends `DELETE /workspaces/:id/invites/<boardInviteId>` with a sequential id, and the board invite is hard-deleted | Board and workspace invite permissions bleed into each other | Add `boardId: null` to both `where`s | Integration: a board invite id sent to the workspace delete route → 404 | S |
| MAP-7 | Medium | Each card or checklist-item reminder is its own platform job (SPEC §4.2 says never one job per card). Bursts can use up the site's job quota, and invite and access emails then fail to queue | card-detail.ts:757, 964, 1043 → jobs/due-reminders.ts:243-256, 326-339; these share the quota with members.ts:927/1091 and board-access-requests.ts:194 | **Likely**: code trace. The platform's 10 jobs/min quota can't be reproduced locally | 20 people set due times with reminders on 40 cards in one minute → 40 jobs (the budget is 120 per user per hour, with no site-wide cap). In that minute an invite email is rejected and marked failed | Invite and access emails fail at busy times, and timed reminders quietly fall back to the hourly run | Drop the per-card jobs: run due-reminders every 15 minutes, or queue one batched job per minute window | Unit: N edits within a minute produce at most 1 `sendJob` | M |
| MAP-8 | Medium | There is no privacy policy or terms page | src/pages/ has neither. `GET /privacy/` and `/terms/` → 404 on :4399 | **Confirmed**: grep, plus a live 404 | The site stores emails and names and the addresses of invited non-users, and sends mail through Resend. Nothing tells people what is kept, for how long, which processors see it, or how to have it erased | GDPR Art. 13 duty to inform people; payment gateways and store listings require these pages | Add `/privacy/` and `/terms/` (text from the owner) and link them from the footer, register and pricing pages | Build test: the pages exist and are linked from `/account/register/` | S |
| MAP-9 | Low | The access-request routes reveal whether a board id exists | `POST`/`GET /site-api/boards/:id/access-request` (board-access-requests.ts:64, 78) | **Confirmed** live: `docs/audit/evidence/map/access-request-oracle.mjs` | A stranger POSTs then GETs a board id. A real private board answers `pending`/`pending`; a missing id answers `pending`/`none`. Each try also notifies the board's admins | Lets anyone list board ids in every tenant, and spams up to 20 admins per try | Answer the same for missing, archived and Inbox boards | Integration: identical answers for a missing board and a real one | S |
| MAP-10 | Low | Copying a card on the same board copies its assignees without checking they can still see the board | card-fields.ts:301, 333 → card-copy.ts:20 | **Suspected**: code trace. The cross-board copy does filter assignees | A deactivated user who is still on a card is put on its copy | A ghost assignee on a new card | Filter the assignees through `eligible()` first | Integration: deactivate an assignee, copy the card → the copy has no members | S |
| MAP-11 | Low | The limits on chat edits, reactions, pins, read markers and mute, and on search, are not atomic and stop working when the cache is down | soft-limit.ts:1-30; chat.ts:232-236; search.ts:29 | **Likely**: code trace (read then write on the Site Cache) | A burst of 200 parallel requests gets past the per-minute caps | More billed queries and more poll traffic; not a security boundary | Accept as documented, or count in the database like message sending does | Burst test | S |
| MAP-12 | Low | The limits on creating invites and join links, on invite emails and on bad tokens live in the Site Cache (SPEC §7 asks for our own tables) | members.ts:239-261, 1135 | **Likely**: code trace | Bursts go over the caps, and the bad-token limit disappears when the cache is down. Tokens are 256-bit, so guessing them stays impractical | Hardening only | Count in a table | Unit: parallel bad tokens → at most 10 answers that are not 429 | M |
| MAP-13 | Low | Changing the grace days does not change grace clocks already running | billing.ts:274-294 | **Likely**: code trace | The owner lowers grace from 14 to 3 days, and workspaces already in grace keep 14 | The setting silently applies only to new overages | Recompute running clocks, or say so in the UI | Integration on `PUT /billing/settings` | S |
| MAP-14 | Low | `workspaces.member_limit` is written but never read, and goes stale | payments-hooks.ts:162; jobs/sweeps.ts:43 | **Confirmed**: grep | After a plan-limit edit the column keeps the old value | Any future code that reads it would enforce the wrong limit | Drop the column, or stop writing it | none | S |
| MAP-15 | Low | A blocked account deletion answers a generic 500 | `POST /site-api/auth/delete-account` (security-routes.ts:476, managed core — report upstream, do not edit), trigger in migration 20261103130000:170, `onError` in src/server/app.ts | **Confirmed** live: `docs/audit/evidence/system-map/delete-account-blocked-500.mjs` | A client that skips or races the preflight gets `500 internal_error` | Confusing for users, and noisy 500s in the logs | Map the trigger's `P0001` errors to a 409 with the reason code in `onError` | Integration: a blocked delete → 409 | S |
| MAP-16 | Low | `lane_prefs.user_id` has no FK, so a deleted person's lane pins and watches stay forever | migration 20261104100000_lane_prefs:4-20; schema.prisma:768 | **Confirmed**: live `pg_constraint` | Delete an account and its `lane_prefs` rows remain | Personal data kept after deletion | Delete the orphans, then add the FK with ON DELETE CASCADE | Integration: delete an account → no `lane_prefs` rows left | S |
| MAP-17 | Low | The 10-workspace cap still counts workspaces you created and then transferred away | boards.ts:57, 667; workspace-settings.ts:106 | **Likely**: code trace | Someone creates 10 workspaces and transfers them all. `POST /workspaces` → 409, though they own none | Legitimate users are blocked, and the cap does not limit what a person actually owns | Count owner memberships instead of `createdBy` | Integration: create, transfer, create again → 201 | S |
| MAP-18 | Low | Payment event de-duplication checks first and records later, so two isolates can both run an event | src/platform/payments.ts:588-600 (managed core — report upstream, do not edit) | **Suspected**: code trace | A retried event lands on a second isolate while the first is still running, and the hook runs twice | Harmless only if every hook is idempotent; the payments reviewer should check the superseded-subscription and refund paths | Claim the event id first (`INSERT … ON CONFLICT DO NOTHING RETURNING`) | Run the same event twice concurrently → one plan change | S |
| MAP-19 | Low | `schema.prisma` leaves out 43 user FKs and 4 trigram indexes, so the next `--create-only` migration proposes dropping them | prisma/schema.prisma:39-41, 422-424 | **Confirmed**: `prisma migrate diff` | A developer misses one of about 50 DROP lines, and account deletion starts leaving orphaned rows, or search loses its indexes | Data kept after deletion, or slow search | A CI check that the diff contains only the known allow-list | CI script | S |
