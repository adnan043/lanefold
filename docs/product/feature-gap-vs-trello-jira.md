# Lanefold feature gaps compared with Trello, Jira and open-source kanban tools

Research date: 2026-12-18. Lanefold evidence comes from branch `fix/ui-overlay-dismiss` at commit `f519342`, template 0.10.36. This is a research document only: no code was changed.

---

## 1. Summary: the 10 most valuable missing features, ranked

Value means how often competitors ship the feature, how much daily use depends on it, and how much Lanefold already has to build on. Features the owner removed on purpose (time tracking, blocking dependencies, the personal Inbox; `docs/product/HANDOFF.md:79-87`) are left out of this ranking. See section 6.

| # | Gap | Why it matters |
|---|---|---|
| 1 | **Table / list view** | Trello (Premium), Jira (all plans) and 5 of the 6 OSS tools have it. The kit's virtualized `DataTable` is already in the repo (`src/portal/ui/table.tsx:37`), so it is cheap to add. |
| 2 | **Broader Flows (automation)**: card and board buttons, more triggers, conditions and actions | Trello's Butler is on every plan, Free included. Flows has 3 triggers, 1 condition and 5 action types (`src/server/flows/config.ts:8-31`). |
| 3 | **Outgoing webhooks and a public REST API** | Trello, Jira and all 6 OSS tools have both. Without them there are no integrations. SPEC V2 already lists them. |
| 4 | **Timeline / Gantt view** | Trello (Premium), Jira (Timeline on all plans), Wekan and Plane have it. Cards already store start and due dates (`prisma/schema.prisma:904-905`). |
| 5 | **Advanced search**: operators, comments and checklists, across workspaces | Trello has search operators and Jira has JQL. Lanefold searches only card title and description with ILIKE, in one workspace (`src/server/routes/search.ts:1-40`). |
| 6 | **Swimlanes** | Jira, Wekan, Kanboard, Plane and Taiga have them. Lanefold built a prototype, never wired it in, and deleted it (`docs/product/STATUS.md:6`). |
| 7 | **Non-blocking card relationships**: related links, mirror cards, parent/child | Trello has connect-cards and mirror cards; Jira has issue links and subtasks. The `card_links` table already exists but nothing uses it (`prisma/schema.prisma:1208-1214`). |
| 8 | **iCal calendar feed** | Trello (Calendar Power-Up), Wekan and Kanboard have one. SPEC V2 lists it. A small token route is enough. |
| 9 | **Flow metrics**: cumulative flow, cycle and lead time | Jira (CFD, control chart), Kanboard and Plane have them. Lanefold already writes a `card.moved` activity row with from and to lanes (`src/server/routes/boards.ts:1314-1316`) and keeps `lane_entered_at` (`prisma/schema.prisma:914`). |
| 10 | **Broader import (CSV, Jira) and workspace-wide export** | Jira imports CSV, Trello and Asana. Wekan, Taiga and Focalboard import from Jira or CSV. Lanefold imports Trello JSON only and exports one board at a time. |

Runners-up: native mobile apps, Slack and GitHub add-ons, a board activity feed, colour card covers, more custom field types, card-level keyboard shortcuts (promised in SPEC, not built), voting, and sprints and epics (only if Lanefold wants Jira users).

---

## 2. Methodology and sources

- **Lanefold:** inventoried from the code: `prisma/schema.prisma`, `src/server/routes/*.ts`, `src/server/flows/`, `src/server/jobs/`, `background.json`, the board app in `src/app/` (the product SPA at `/app/*`, hosted by `src/pages/app/[...path].astro`) and `src/portal/ui/`. Product docs (`docs/product/SPEC.md`, `STATUS.md`, `HANDOFF.md`, `ARCHITECTURE.md`, `flows-api.md`) were used for intended scope. Where docs and code differ, **code wins**. Example: `STATUS.md` (2026-11-04) says timeline and swimlane views were built, but the code offers only board, calendar, dashboard and workload (`src/app/boards/views/view-logic.ts:7`), and the 2026-11-30 note in `STATUS.md:6` confirms those files were deleted. Evidence is `path:line` from the repo root. No browser check was done; the project's own docs say none has ever been recorded for `/app` (`docs/product/STATUS.md:13`).
- **Trello is closed source.** There is no Trello code to read. Trello claims come from the official REST API reference (developer.atlassian.com/cloud/trello), trello.com product and pricing pages, and support.atlassian.com/trello help articles. A **†** after a Trello reference means it was confirmed from the official page's search-result snippet, not a full page read. Two Atlassian blog posts are marked as blog posts. Where no official page says Trello lacks a feature (swimlanes, backlog, chat, custom roles, native time tracking), the "No" comes from the documented workarounds and the pricing matrix, and is noted as such.
- **Jira Cloud:** the Jira Cloud platform REST v3 and Jira Software (Agile) REST OpenAPI specs, the support.atlassian.com articles for Jira Software, Jira Cloud administration and Cloud automation, and the Jira pricing page. Atlassian's docs now say "space" for project and "work item" for issue; this document keeps "project" and "issue".
- **Open source:** read from each repo's source at default-branch HEAD (December 2026), shallow-cloned without checkout. **No code was run.** Projects: Wekan (`main`), Planka (`master`), Plane (`preview`, community edition), Focalboard (`main`; last commit June 2025, no longer maintained), Kanboard (`main`), Taiga (`taigaio/taiga-back` `main`; backend only, so its view rows are "?"). Every OSS "Y" has a file URL in Appendix A.
- **"unverified"** means no primary source confirmed it. Plan tiers (Free / Standard / Premium / Enterprise) come from each vendor's pricing page unless the cited page says otherwise.

---

## 3. Terminology map

| Lanefold (UI / code) | Trello | Jira | Notes |
|---|---|---|---|
| Workspace (`workspaces`) | Workspace (formerly Organization) | Site / project ("space") | Lanefold plans and limits are per workspace (`docs/product/HANDOFF.md:14`) |
| Board (`boards`) | Board | Board (a view over a project's issues, filtered by JQL) | In Jira a board is a saved query; in Lanefold and Trello it owns its cards |
| **Lane** (`lanes`) | List | Board column (mapped to one or more workflow statuses) | Lanefold has no separate status concept |
| Card (`cards`), with number `#42` | Card (short id / `idShort`) | Issue / work item (`KEY-42`) | `cards.number` (`prisma/schema.prisma:916`) is like Jira's key, but per board |
| **Flow** (`flows`) | Butler rule / automation | Automation rule | |
| Add-ons (planned, SPEC V2) | Power-Ups | Marketplace apps / Forge | None built |
| Checklist / item | Checklist / item (advanced checklist) | Subtask, or "action items" in the description | |
| Label | Label | Label (also Components) | |
| Card members | Members | Assignee (one) + custom multi-user fields | |
| Priority (`none` to `urgent`) | (custom field) | Priority | |
| Estimate (minutes) | (custom field / Power-Up) | Original estimate / story points | |
| Viewer role | Observer | Browse-only permission | |
| Board guest (board member outside the workspace) | Guest | (no direct equivalent; project role) | |
| Public share link `/b/<token>/` | Public board | Public project (anonymous browse) | |
| My Day | Inbox + Planner / "My cards" | "For you" / Assigned to me | |
| Chat (DM, group, channel, board chat) | none (Slack app) | none (Slack/Teams apps) | Lanefold only |
| Saved filter (private / board) | Saved search (Premium) | Saved filter | |
| Workload view | (Dashboard tiles per member) | Workload/team gadgets | |

---

## 4. Comparison matrix

Legend: **Have** = works end to end, **Partial** = exists with major limits (details in section 5), **Missing** = not in code. Trello and Jira cells give the plan tier where known (F/S/P/E). OSS cells list the projects whose source has the feature; evidence is in Appendix A under the same ID. Reference keys like `[t-pricing]` link to section 7.

### 4.1 Boards, lists (lanes), cards: basics

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| B1 Multiple workspaces and boards | **Have**: `src/server/routes/boards.ts:671` (workspaces), `:721` (boards); Free plan limited to 10 open boards (`docs/product/HANDOFF.md:14`) | Yes; Free 10 boards per workspace | Yes (projects) | all | [t-pricing], [j-spaces] |
| B2 Add, rename, reorder, colour and collapse lanes | **Have**: `boards.ts:1013`, `:1046`, `:1068`; `prisma/schema.prisma:848-851` | Yes; collapsible lists and list colours S+ | Yes (column config) | all | [t-move]†, [j-columns] |
| B3 Drag-drop cards (mouse, touch, keyboard) | **Have**: `boards.ts:1253`; keyboard moves `src/app/boards/keyboard-dnd.ts:31` | Yes | Yes (rank) | all | [t-move]†, [j-rank] |
| B4 Archive and restore cards, lanes, boards | **Have**: `boards.ts:1097`, `:1352-1353`; `src/server/routes/board-extras.ts:63`, `:110`, `:136`, `:165` | Yes | Yes (archiving projects is P/E) | Wekan, Planka, Plane, Kanboard, Taiga | [t-move]†, [j-archive], [j-archive-proj] |
| B5 Move or copy cards and lanes across boards | **Have**: `src/server/routes/card-move-board.ts:104`, `:208`; lane copy `src/server/routes/lane-actions.ts:98`; card copy `src/server/routes/card-fields.ts:211` | Yes | Yes (bulk move) | Wekan, Planka, Kanboard, Taiga | [t-copy]†, [j-move] |
| B6 WIP limits | **Have** (warns, doesn't block): `prisma/schema.prisma:849`, `boards.ts:326-331`, meter `src/app/boards/lane.tsx:172` | Power-Up only (List Limits, warns) | Yes (column min/max, warns) | Wekan, Kanboard, Taiga | [t-powerups], [j-columns] |
| B7 Swimlanes | **Missing** (prototype deleted: `docs/product/STATUS.md:6`) | No native | Yes | Wekan, Plane, Kanboard, Taiga | [t-pricing], [j-swimlanes] |
| B8 Board backgrounds | **Have**: colour, gradient, pattern or image (`prisma/schema.prisma:664`; `src/server/routes/board-background.ts:46`) | Yes | n/a | n/a | [t-bg]† |
| B9 Starred boards | **Have**: `boards.ts:928`, `:937` | Yes | Yes (starred/favourites; unverified for boards) | n/a | [t-star]† |
| B10 Board collections / folders | **Missing** | Yes (P/E) | n/a | none checked | [t-collections] |
| B11 Bulk edit (multi-select) | **Have**: move, archive, restore, labels, assign, due, priority, with undo (`src/server/routes/card-bulk.ts:65-73`, `:239`) | Partial (bulk via Butler and copy) | Yes (bulk ops) | unverified | [j-bulk] |
| B12 Lane actions: sort, move all, archive all | **Have**: `lane-actions.ts:174`, `:239`, `:269` | Yes (list actions) | n/a | unverified | [t-move]† |
| B13 Duplicate board | **Have**: `board-extras.ts:202` | Yes (copy board) | n/a | unverified | [t-copy]† |

### 4.2 Card details

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| C1 Markdown description | **Have**: `prisma/schema.prisma:899` (`description_md`), renderer `src/lib/markdown.tsx` | Yes | Yes (rich text) | all | [t-format]†, [j-markdown] |
| C2 Checklists, item assignee and item due date | **Have**: `src/server/routes/card-detail.ts:901`, `:958`, `:1003`; item assignee, due date and reminder `prisma/schema.prisma:1083-1089` | Yes; advanced checklists S+ | Partial (description action items + subtasks) | Wekan, Planka, Focalboard, Kanboard | [t-advcheck], [j-markdown] |
| C3 Due date and time | **Have**: `prisma/schema.prisma:905`, `:908` | Yes | Yes | all | [t-dates], [j-due] |
| C4 Start date | **Have**: `prisma/schema.prisma:904` | Yes | Yes | Wekan, Plane, Focalboard, Kanboard | [t-dates], [j-calendar-sched] |
| C5 Due reminders | **Have**: `prisma/schema.prisma:911`; `background.json:29` (every 5 min) | Yes | Via notifications/automation (unverified as a native reminder) | Wekan, Kanboard | [t-dates] |
| C6 Labels | **Have**: `card-detail.ts:868-894` | Yes | Yes | all | [t-api-cards], [j-labels-api] |
| C7 Members / assignees | **Have** (several per card): `card-detail.ts:897-898` | Yes | Partial (one assignee) | all | [t-pricing], [j-issues-api], [j-multi-assignee] |
| C8 Attachments (files and links) | **Have** (files need the platform Storage add-on): `card-detail.ts:1300`, `:1321`, `:1361` | Yes; 10 MB Free / 250 MB S | Yes | all | [t-pricing], [j-attach] |
| C9 Card covers | **Partial**: image attachment only, no colour covers (`card-detail.ts:1489`; `prisma/schema.prisma:917`) | Yes (colour or image) | Yes (colour, gradient, image) | Wekan, Planka | [t-api-cards], [j-covers] |
| C10 Custom fields | **Have**: dropdown, text, number, date, checkbox (`src/server/field-shapes.ts:4`; `card-fields.ts:111`) | Yes S+ (same 5 types) | Yes (many types) | Wekan, Planka, Focalboard, Taiga | [t-cf]†, [t-api-cf], [j-cf] |
| C11 Dependencies / issue links | **Missing**. Blocking dependencies were removed by the owner (`docs/product/HANDOFF.md:79-83`); `card_dependencies` and `card_links` tables remain unused (`prisma/schema.prisma:1208`, `:1536`) | Partial (connect cards, no blocking) | Yes (blocks, relates, duplicates…) | Wekan, Plane, Kanboard | [t-related]† (blog), [j-links], [j-links-api] |
| C12 Subtasks / parent-child | **Missing** | No native | Yes (epic > story > subtask) | Wekan, Planka, Plane, Kanboard, Taiga | [t-powerups], [j-subtask], [j-hierarchy] |
| C13 Priority | **Have**: `prisma/schema.prisma:902` | No native (custom field) | Yes | Plane, Kanboard, Taiga | [t-cf-working]†, [j-priorities] |
| C14 Recurring cards | **Have**: daily, weekly or monthly with an interval and an end date (`src/server/routes/card-recurrence.ts:68`; `prisma/schema.prisma:1600-1604`; `background.json:27`) | Yes (native recurring dates) | Via automation | Wekan, Kanboard | [t-dates], [t-made-by-trello], [j-recur] |
| C15 Card templates | **Have** (shared across the workspace): `src/server/routes/card-templates.ts:136-251` | Yes (per board) | Partial (block templates) | Wekan, Focalboard, Kanboard | [t-template-cards], [j-block-tpl] |
| C16 Mirror cards | **Missing** | Yes S+ | n/a | none | [t-mirror] |
| C17 Location / map | **Missing** | Yes (Map view P/E) | n/a | Wekan | [t-map]† |
| C18 Card aging / stale cards | **Partial**: stale-card reminders, no visual ageing (`prisma/schema.prisma:674`; `background.json:30`) | Power-Up | n/a | unverified | [t-aging] |
| C19 Voting | **Missing** | Power-Up | Yes (votes) | Wekan, Plane, Taiga | [t-made-by-trello], [j-votes] |
| C20 Estimates / story points | **Partial**: an estimate in minutes, no points (`prisma/schema.prisma:903`) | No native | Yes | Wekan, Plane, Kanboard, Taiga | [t-cf]†, [j-points] |
| C21 Mark card complete | **Have**: `prisma/schema.prisma:912` (`completed_at`) | Yes (due complete) | Yes (resolution/done status) | n/a | [t-dates] |

### 4.3 Views

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| V1 Board | **Have**: `src/app/boards/views/view-logic.ts:7` | Yes | Yes | all | [t-pricing], [j-boards] |
| V2 Table / list | **Missing** (deleted 2026-11-30: `docs/product/STATUS.md:6`; kit `DataTable` ready: `src/portal/ui/table.tsx:37`) | Yes P/E (board and workspace) | Yes | Wekan, Planka, Plane, Focalboard, Kanboard | [t-wsviews], [j-list] |
| V3 Calendar | **Have**: month view by due date, drag to reschedule (`src/app/boards/views/calendar-view.tsx:70`, `:110`) | Yes P/E | Yes | Wekan, Plane, Focalboard | [t-views], [j-calendar] |
| V4 Timeline / Gantt | **Missing** | Yes P/E | Yes (Plans P/E) | Wekan, Plane | [t-views], [j-timeline], [j-plans-api] |
| V5 Dashboard / charts | **Partial**: per-board lane and assignee counts plus an 8-week due chart (`src/app/boards/views/dashboard-logic.ts:12-36`) | Yes P/E | Yes (gadgets) | Wekan, Plane, Kanboard, Taiga | [t-dashboard], [j-gadgets] |
| V6 Map | **Missing** | Yes P/E | n/a | Wekan (map) | [t-views] |
| V7 Backlog | **Missing** | No | Yes | Wekan, Plane, Taiga | [j-backlog] |
| V8 Personal cross-board view | **Have**: My Day (`src/server/routes/search.ts:224`); the personal Inbox was removed by the owner (`docs/product/HANDOFF.md:85-86`) | Yes (Inbox, Planner) | Yes ("For you") | n/a | [t-inbox], [t-planner]†, [j-foryou] |
| V9 Workload by person | **Have**: `src/server/routes/board-workload.ts:74`; `src/app/boards/views/workload-logic.ts:4` | Partial (dashboard tile per member) | Partial (gadgets) | unverified | [t-dashboard] |
| V10 Workspace-wide (multi-board) views | **Missing** (My Day only) | Yes P/E (workspace table and calendar) | Yes (filters across projects) | Plane (workspace views) | [t-wsviews], [j-filters] |

### 4.4 Automation

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| A1 Rule-based automation | **Partial**: triggers `card_created`, `card_moved`, `daily_due`; one label condition; actions assign, add label, move, comment, notify; at most 3 actions and 30 flows per board (`src/server/flows/config.ts:8-31`; `src/server/routes/flows.ts:167-257`) | Yes, all plans | Yes | Wekan, Kanboard (about 50 actions), Plane (auto-archive and auto-close only) | [t-butler], [j-triggers] |
| A2 Card buttons | **Missing** | Yes (20) | Yes (manual trigger) | unverified | [t-butler], [j-manual] |
| A3 Board buttons | **Missing** | Yes (20) | n/a | unverified | [t-butler] |
| A4 Scheduled (calendar) commands | **Partial**: daily due-date flows only (`background.json:22`) | Yes | Yes (cron) | Kanboard (unverified detail) | [t-butler], [j-triggers] |
| A5 Due-date commands | **Have** (`daily_due`, 0 to 30 days ahead: `config.ts:8`) | Yes | Yes | Wekan | [t-butler] |
| A6 Email action | **Missing** (only in-app `notify`) | Yes (counts against a quota) | Yes | unverified | [t-butler-quotas] |
| A7 HTTP / webhook action | **Missing** | Yes (GET, POST, PUT) | Yes ("Send web request") | unverified | [t-http], [j-webreq] |
| A8 Run quotas by plan | **Have**: Free 250 / Pro 1,000 / Team unlimited per month (`docs/product/HANDOFF.md:14`; `src/server/flows/runs.ts:19`) | Yes: 250 / 1,000 / unlimited | Yes (steps per user) | n/a | [t-butler-quotas], [j-auto-usage] |

### 4.5 Agile

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| G1 Sprints / cycles | **Missing** | No (Power-Ups) | Yes | Wekan, Plane, Taiga | [j-sprints] |
| G2 Epics / modules | **Missing** | No | Yes | Plane, Taiga | [j-epic] |
| G3 Story points | **Missing** (minutes estimate only, see C20) | No | Yes | Wekan, Plane, Kanboard, Taiga | [j-points] |
| G4 Velocity | **Missing** | No | Yes | unverified | [j-velocity] |
| G5 Burndown / burnup | **Missing** | No | Yes | Taiga, Plane (analytics; detail unverified) | [j-burndown] |
| G6 Releases / versions | **Missing** | No | Yes | Wekan | [j-version] |
| G7 Components | **Missing** (labels serve) | No | Yes | n/a | [j-components] |
| G8 Issue types | **Missing** | No | Yes | Taiga (stories, tasks, issues; unverified detail) | [j-issuetypes] |
| G9 Custom workflow states and transitions | **Missing** (lanes only) | No | Yes (validators, conditions) | Plane, Kanboard (move restrictions), Taiga | [j-workflows] |
| G10 Roadmap / plans | **Missing** | Timeline only (P/E) | Yes (Plans P/E) | Plane (Gantt) | [j-timeline], [j-plans-api] |

### 4.6 Search, filters, query language

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| S1 Full-text search | **Partial**: one workspace; card title and description, board names, people (`src/server/routes/search.ts:119`); not comments, checklists or chat | Yes (name, description, checklists, comments) | Yes | all | [t-search], [t-api-search], [j-advsearch] |
| S2 Board filter | **Have**: text, labels, no label, members, no member, due states and range, priority (`src/app/boards/filter-logic.ts:10-28`) | Yes (unverified page) | Yes (quick filters) | all | [j-quickfilters] |
| S3 Saved filters | **Have**: private or shared with the board (`src/server/routes/saved-filters.ts:37`, `:240-323`) | Yes P (unnamed) | Yes (shared, subscriptions) | Wekan, Plane, Focalboard, Kanboard | [t-search], [j-filters] |
| S4 Query language / operators | **Missing** | Yes (operators) | Yes (JQL) | Wekan, Plane, Focalboard, Kanboard, Taiga | [t-search], [j-jql] |
| S5 Command palette (Cmd/Ctrl+K) | **Have**: `src/app/palette/palette.tsx:25-29` | unverified | Yes | unverified | [j-shortcuts] |

### 4.7 Collaboration

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| K1 Comments (edit, delete) | **Have**: `card-detail.ts:1113`, `:1202`, `:1237` | Yes | Yes | all | [t-api-cards], [j-comment] |
| K2 @mentions | **Have**: in comments and chat (`prisma/schema.prisma:1163`; `notifications.ts:13` kinds `mentioned`, `message_mention`) | Yes | Yes | all | [t-notif]†, [j-comment] |
| K3 Reactions | **Have**: comments `card-detail.ts:1256`; chat `src/server/routes/chat.ts:1530` | Yes | Yes | Wekan, Plane | [t-api-actions], [j-comment] |
| K4 Watching | **Partial**: cards (`card-detail.ts:814`) and lanes (`prisma/schema.prisma:874`); no board watch | Yes (card, list, board) | Yes (issue) | Wekan, Planka, Plane, Focalboard, Taiga | [t-watch], [j-comment] |
| K5 In-app notifications | **Have**: 12 kinds (`src/server/notifications.ts:13`); routes `src/server/routes/notifications.ts:140-286` | Yes | Yes | all | [t-notif]† |
| K6 Email notifications | **Have** (opt-in; mentions and assignments every 5 min, plus a morning digest): `background.json:21`, `:28`; `src/server/routes/notification-email.ts:43`; `src/server/routes/morning-digest.ts:39` | Yes (frequency settings) | Yes (schemes) | unverified | [t-notif]†, [j-notif-schemes] |
| K7 Real-time updates | **Have**: platform realtime with polling as backup (`src/app/live.ts:19-27`; `src/lib/live-channels.ts:36-43`; `src/server/routes/realtime.ts:29`) | Yes in practice (unverified primary doc) | Partial (collaborative mode) | Wekan, Planka, Plane (pages), Focalboard, Taiga | [j-realtime] |
| K8 Activity log | **Partial**: per-card feed (`card-detail.ts:828`); workspace audit on Team plan (`src/server/routes/workspace-audit.ts:10-15`); no board activity feed | Yes (unlimited) | Yes (history) | all | [t-pricing], [j-activity] |
| K9 Chat (DM, group, channel, board) | **Have**, Lanefold only: `chat.ts:864-1573`; threads `prisma/schema.prisma:1362`; create a card from a message `src/server/routes/chat-extras.ts:151` | No | No | No | n/a |

### 4.8 Permissions, sharing, guests, public boards

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| P1 Workspace roles | **Have**: owner, admin, member, viewer (`src/server/workspaces.ts:25`) | Yes | Yes (S+) | all | [t-ws-admin]†, [j-roles] |
| P2 Board roles (admin, member, observer) | **Have**: per-board override (`prisma/schema.prisma:726`; `src/server/routes/board-members.ts:251`) | Yes; Observer P/E | Yes (permission schemes, S+) | Planka, Wekan, Focalboard | [t-board-perms], [j-perm-scheme] |
| P3 Guests | **Have**: board members from outside the workspace (`board-members.ts:454`, `:661`) | Yes S+ | n/a | all | [t-add-people] |
| P4 Public read-only boards | **Have**: hashed token, optional expiry, plain-text descriptions (`src/server/routes/board-share.ts:68`; `src/server/routes/public-board.ts:117`; `prisma/schema.prisma:670-672`) | Yes | Yes S+ (public project) | Wekan, Plane, Focalboard, Kanboard, Taiga | [t-visibility]†, [j-public] |
| P5 Invite links | **Have**: workspace join links (`src/server/routes/members.ts:827`), board invite link (`board-members.ts:624`), email invites (`members.ts:972`) | Yes | n/a | unverified | [t-add-people] |
| P6 Join and access requests | **Have**: `src/server/routes/board-access-requests.ts:94`, `:181`, `:237`; self-join `board-members.ts:373` | Yes | n/a | unverified | [t-add-people] |
| P7 Custom roles / permission schemes | **Missing** | No | Yes | Wekan, Kanboard, Taiga | [t-board-perms], [j-perm-scheme] |
| P8 Issue-level security | **Missing** (board-level privacy only) | No | Yes S+ | n/a | [j-security] |

### 4.9 Templates

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| T1 Board templates | **Partial**: 4 built-in starters and workspace-saved board templates, lane names only (`src/app/templates.ts:1-11`; `prisma/schema.prisma:1623-1626`) | Yes (any board; workspace templates P/E) | Yes (project templates) | Wekan, Focalboard, Taiga | [t-template-boards]†, [j-templates] |
| T2 Card templates | **Have**: see C15 | Yes | Partial | Wekan, Focalboard, Kanboard | [t-template-cards] |
| T3 Public template gallery | **Missing** (SPEC §2 lists it; no page in `src/pages/`) | Yes | Yes (library) | unverified | [t-gallery]†, [j-templates] |

### 4.10 Import, export and integrations

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| I1 Export | **Partial**: one board as JSON or CSV (`src/server/routes/import-export.ts:862-863`); personal account export (`src/server/routes/account-export.ts:363`); no workspace-wide export | Yes (JSON all plans; CSV P) | Yes (CSV, Excel…) | Wekan, Plane, Focalboard, Kanboard, Taiga | [t-export], [j-export] |
| I2 Import | **Partial**: Trello JSON only, at workspace or board level; members not mapped, files kept as links (`import-export.ts:612-714`; `src/lib/trello-import.ts:1-8`) | Partial (no generic importer) | Yes (CSV, Trello, Asana) | all (Trello in Wekan, Planka, Focalboard, Taiga; CSV in Wekan, Kanboard; Jira in Wekan, Taiga) | [t-import], [j-csv] |
| I4 Outgoing webhooks | **Missing** (`src/server/routes/resend-webhook.ts` is an inbound email-provider callback) | Yes (HMAC-signed) | Yes | all 6 | [t-webhooks], [j-webhooks] |
| I5 Public REST API with tokens | **Missing** (mobile API v1 has only `/status` and `/me`: `src/server/mobile/v1/index.ts:14-22`) | Yes (key + token, OAuth 2) | Yes (API token, OAuth 2) | all 6 | [t-api-intro], [j-basic-auth] |
| I6 Integrations marketplace | **Missing** (Add-ons planned in SPEC V2) | Yes (Power-Ups) | Yes (Marketplace, Forge) | n/a | [t-powerups], [j-apps] |
| I7 Email-to-board | **Missing**, and ruled out: the platform has no inbound email (`docs/product/SPEC.md` §4.9) | Yes | Yes | Wekan | [t-email-cards]†, [j-email] |
| I8 iCal feed | **Missing** (SPEC V2) | Yes (Calendar Power-Up) | unverified, probably No | Wekan, Kanboard | [t-calendar-pu] |
| I9 Slack, GitHub and similar | **Missing** | Yes (Power-Ups) | Yes | unverified | [t-github]†, [j-github] |

### 4.11 Time tracking

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| TT1 Time logging | **Missing**: removed by the owner, "do not rebuild" (`docs/product/HANDOFF.md:79-83`); tables `time_entries` and `time_timers` remain (`prisma/schema.prisma:1641`, `:1663`) | No native (Power-Ups) | Yes (worklogs) | Wekan, Planka (stopwatch), Kanboard | [j-worklog] |
| TT2 Original / remaining estimate | **Partial**: one estimate in minutes (C20) | No | Yes | Kanboard | [j-worklog] |
| TT3 Timer | **Missing** (removed, as above) | No | unverified, likely No | Planka | n/a |

### 4.12 Reporting

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| R1 Dashboard charts | **Partial**: see V5 and V9 | Yes P/E | Yes | Wekan, Plane, Kanboard, Taiga | [t-dashboard], [j-gadgets] |
| R2 Cumulative flow | **Missing** (data foundation: `card.moved` activity rows at `src/server/routes/boards.ts:1314-1316`) | No | Yes | Kanboard (unverified chart type), Taiga | [t-dashboard], [j-cfd] |
| R3 Cycle / lead time, control chart | **Missing** (`lane_entered_at` exists: `prisma/schema.prisma:914`) | No | Yes | Kanboard | [j-control] |

### 4.13 Mobile and offline

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| M1 Native iOS and Android apps | **Missing** (only the mobile API scaffold: `src/server/mobile/v1/index.ts:14-22`) | Yes | Yes | unverified for all (Focalboard desktop only) | [t-pricing], [j-mobile] |
| M2 Responsive web / installable PWA | **Partial**: responsive CSS (`src/app/responsive.css`), PWA manifest (`public/manifest.webmanifest:1-5`), no service worker by design (`docs/product/HANDOFF.md:68`) | n/a | n/a | n/a | n/a |
| M3 Offline | **Partial**: offline banner (`src/app/offline-banner.tsx:7`) and local unsent drafts (`src/app/draft-store.ts:3-16`); no offline editing | Partial (mobile apps only; 2017 blog) | unverified | none verified | [t-offline] (blog) |

### 4.14 Admin, audit, enterprise

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| AD1 Audit log | **Have** (workspace, Team plan): `src/server/routes/workspace-audit.ts:10-15` | Partial E (admin actions) | Yes (S+; user activity E) | Wekan, Focalboard | [t-ent-admin], [j-audit] |
| AD2 SSO / SAML / OIDC | **Missing**, and ruled out: auth is managed by the platform (`docs/product/SPEC.md` §4.9) | Yes (Guard) | Yes (Guard) | Wekan (OIDC, LDAP, SAML, CAS), Kanboard (LDAP) | [t-sso], [j-saml] |
| AD3 Two-step sign-in | **Have** (platform-managed TOTP): `prisma/schema.prisma:57-64` | Yes | Yes (Atlassian account) | unverified | [t-2fa]† |
| AD4 Personal data export and account delete | **Have**: `account-export.ts:363`; preflight `src/server/routes/account-preflight.ts:78` | Yes (export) | unverified | unverified | [t-export] |
| AD5 Plans and billing | **Have**: Free / Pro / Team, flat per workspace (`src/server/routes/billing.ts:214-502`; `docs/product/HANDOFF.md:14`) | Yes | Yes | n/a | [t-pricing], [j-pricing] |
| AD6 Attachment and upload policy | **Partial**: per-plan file size limit (`docs/product/HANDOFF.md:14`); no admin allow or block list | Yes E | unverified | n/a | [t-ent-admin] |
| AD7 Deprovisioning / transfer | **Partial**: remove member, transfer ownership, archive workspace (`members.ts:701`; `src/server/routes/workspace-settings.ts:139`, `:181`); no SCIM | Partial (P/E; SCIM through Guard) | Yes (Guard) | n/a | [t-pricing], [t-sso] |

### 4.15 Accessibility and i18n

| Feature | Lanefold | Trello | Jira | OSS | Sources |
|---|---|---|---|---|---|
| X1 Keyboard shortcuts | **Partial**: `?`, `/`, Ctrl+K, `g b` / `g m` / `g c`, `n`, `x` (`src/app/shortcuts-dialog.tsx:6-24`); the card-level keys in SPEC §5 item 7 (E, L, M, D, Space, 1-4, [ ]) are not in the cheat sheet | Yes | Yes | unverified | [t-shortcuts]†, [j-shortcuts] |
| X2 Screen reader / WCAG | **Partial**: keyboard drag (`keyboard-dnd.ts:31`), a11y audits in `docs/product/reviews/a11y-audit*.md`; no browser or screen-reader check recorded | Yes (ACR, WCAG 2.2 AA) | unverified | unverified | [t-acr]† |
| X3 Languages | **Have**: 20 locales including RTL (ar, fa, ur) (`src/i18n/locales.ts:14-36`); 19 are machine-translated and awaiting native review (`docs/product/HANDOFF.md:76`) | Yes (20+) | Yes | all | [t-lang]†, [j-settings] |
| X4 Dark mode and high contrast | **Have**: light, dark and high contrast (`src/app/settings/theme-toggle.tsx:9-14`) | Yes (dark) | Yes (dark) | unverified | [t-dark]†, [j-dark] |

### 4.16 Where Lanefold is ahead (for positioning)

- **Built-in chat** with threads, pins, reactions, card chips (`#42`) and create-card-from-message. Neither Trello nor Jira has native chat. (`src/server/routes/chat.ts`, `src/server/routes/chat-extras.ts:151`, `src/lib/card-number-refs.ts:1-8`)
- **Free plan:** Trello's Free plan includes no custom fields, checklist-item assignees or recurring cards ([t-pricing]). Lanefold's Free plan includes all three. Lanefold's view gating per plan was not checked (unverified).
- **Workload view** and **stale-card reminders** are built in. Trello needs Power-Ups or Premium for these.
- **My Day** plus an opt-in **morning digest email** (`background.json:28`).
- **Bulk edit with undo** (`src/server/routes/card-bulk.ts:62-73`).
- **20 languages including RTL**, and a high-contrast theme.

---

## 5. Notes on each "Partial" item

| Item | What exists | What's missing |
|---|---|---|
| **C9 Covers** | `PUT /cards/:id/cover` takes an image attachment that is ready on the same card (`card-detail.ts:1489-1500`). Stored as `cover_file_id` (`schema.prisma:917`). | Colour covers and full-card ("full cover") layout. Trello and Jira both offer colour covers. A colour column on `cards` is a small migration. |
| **C18 Card aging** | Board setting `stale_days` of 3, 7, 14 or 30 (`schema.prisma:674`). A daily job reminds assignees and followers (`background.json:30`, `src/server/jobs/stale-cards.ts`). | No visual fading on the board. `lane_entered_at` (`schema.prisma:914`) is already on each card, so it could be added in the client with no server change. |
| **C20 Estimates** | `estimate_minutes` on cards (`schema.prisma:903`), used by the workload view (`workload-logic.ts:4`, `:21`). | Story points, a choice of estimation unit per board, remaining estimate. |
| **V5 Dashboard** | Client-side stats per board: total, done, overdue, due soon, counts by lane and assignee, and 8 weeks bucketed by DUE week (`dashboard-logic.ts:6-36`). The weekly chart uses due week because there was no completion timestamp at the time (`STATUS.md` 2026-11-04 round 2); `completed_at` now exists (`schema.prisma:912`). | Server-side aggregates, cross-board or workspace dashboards, configurable tiles, label and due-date tiles (Trello has them), CFD, cycle time. |
| **A1 / A4 Flows** | Event flows run inline with the change; daily due flows run from an hourly job (`background.json:22`). Runs are reserved atomically against the monthly quota (`runs.ts:19`). Limits: 3 actions, 30 flows per board, a 500-character comment (`config.ts:27-31`). Conditions are a single label filter (`config.ts:16`). | Triggers: label added, member added, checklist done, card completed, due set, comment posted, card archived. Conditions: member, priority, field value, "not". Actions: set or clear due, set priority, mark complete, archive, add checklist, copy or move to another board, set a custom field, send email, HTTP request. Card and board buttons. Weekly or monthly schedules. A run log for each flow. |
| **S1 Search** | `GET /workspaces/:id/search` uses bounded ILIKE on card title and description, board names and people names. It is backed by trigram indexes when `pg_trgm` is allowed, limited to 90 searches a minute per user, and keyset-paged at 20 cards (`search.ts:1-40`, `:119`). | Comments, checklist items, attachment names and chat in one search. Search across workspaces. Operators (`label:`, `member:`, `due:`, `is:archived`, `has:attachments`), sorting, and saved workspace-wide searches. |
| **K4 Watching** | Card watchers (`card-detail.ts:814-821`) and lane watching ("tell me about new cards"; `schema.prisma:874`; `lane-actions.ts:289`). | Board watching. Per-kind notification settings for each watch. |
| **K8 Activity** | Card activity feed (`card-detail.ts:828`) from `activity` rows (`schema.prisma:1223-1230`). Workspace audit log for owners and admins on the Team plan (`workspace-audit.ts:10-15`). | A board-level activity sidebar. The `activity` table already has `board_id`, so this is a read route plus a UI panel. |
| **T1 Board templates** | Built-in starters `blank`, `sprint`, `content`, `personal` (`src/app/templates.ts:4-11`). Workspace-saved `kind: board` templates store lane names only (`schema.prisma:1623-1626`). | Templates that carry cards, labels, custom fields, flows and backgrounds. A public gallery (SPEC §2 lists "templates gallery" under marketing, but no such page exists in `src/pages/`). |
| **I1 Export** | Board JSON and a streamed, formula-safe CSV for board or workspace admins (`import-export.ts:30-36`, `:862-863`). Personal GDPR-style export (`account-export.ts:363-408`). | Workspace-wide export and scheduled backups. |
| **I2 Import** | Trello JSON: dry run, chunked start, re-run safe through `import_id`/`external_id` (`schema.prisma:928-929`, `import-export.ts:612-714`). Brings lanes, labels, cards, checklists, comments and link attachments. | Member mapping (deliberately left out so no other people's emails are needed: `trello-import.ts:8`), file attachments, custom fields and Butler rules. CSV, Jira, Asana and Planka imports. |
| **TT2 Estimate** | See C20. | Remaining estimate and logged time. Time logging was removed by the owner. |
| **R1 Reporting** | See V5 and the workload view. | See R2 and R3. |
| **M2 PWA** | Manifest and icons; responsive CSS; no service worker on purpose. | Install prompt UX, push notifications (no platform push documented: unverified), offline shell. |
| **M3 Offline** | Offline banner; unsent drafts kept in local storage for 24 h (`draft-store.ts:3`); mutations never retry automatically (`STATUS.md` resilience note). | Offline reads and queued writes. These would need a service worker and conflict handling against the board `rev` sync. |
| **AD6 Upload policy** | Per-plan file size limit (10 MB Free, 250 MB Pro/Team). The platform's file-type allow-list applies (`SPEC.md` §4.5). | An admin allow or block list per workspace. |
| **AD7 Deprovisioning** | Remove a member, transfer ownership, archive a workspace, and an account-deletion preflight. | SCIM and domain-restricted invites (Trello P/E has these). |
| **X1 Shortcuts** | Global navigation, palette, new item, select card. | The card-level shortcuts promised in SPEC §5 MVP item 7. |
| **X2 Accessibility** | Keyboard drag and drop, aria fixes recorded in audits, `noValidate` forms with field errors. | A recorded screen-reader or browser pass, and an accessibility conformance statement. |

---

## 6. Suggested roadmap

### 6.1 Platform constraints that shape every item (from `AGENTS.md` and `docs/product/SPEC.md` §4)

- **One Worker, 128 MB, short CPU, about 5 database round trips per request, keyset paging, no `count()` per request.** Reports and exports have to be bounded queries or background jobs.
- **No own WebSockets.** Live updates go through the platform realtime (`publish()` / `useChannel()`), which Lanefold already uses (`src/app/live.ts`). New views must subscribe to the existing `board.changed` event, not open new channels for each view.
- **Later and scheduled work goes through platform background jobs only** (`src/server/background.ts`, `background.json`, `sendJob()`). The default is 10 jobs per minute, 32 KB of data and 60 s per run (`SPEC.md` §4.2): never one job per card. Webhook delivery, iCal precompute, scheduled Flows and email actions must batch with a cursor.
- **Email uses the platform's `sendEmail()` (`src/platform/email.ts`) under current rules.** Invite and notification emails currently go through a third-party mail API with an owner secret (`src/server/mail/send.ts:75`). Only billing alerts use the platform helper (`src/server/jobs/billing-alert-email.ts`). Any new email feature (such as a Flow email action) should use the platform helper. Moving the existing senders over is a separate decision, noted here and not addressed.
- **Files use the platform storage only.** The owner's Storage add-on must be on.
- **No inbound email and no SSO** (`SPEC.md` §4.9): email-to-board and SAML are off the roadmap unless the platform adds them.
- **Never write auth, token, cookie or password code** (`AGENTS.md` "Never"). Personal API tokens (SPEC V2) therefore conflict with the current rules. A third-party REST API should go through the platform's bearer flow (`docs/agent/mobile-api.md`) or a platform-provided mechanism. This needs an owner or platform decision before anything is built.
- **Outbound calls:** public HTTPS only, with a timeout, from a job, keys only from `config.ownerSecret`. No calls to internal networks.
- **Owner decisions:** time tracking, blocking dependencies and the personal Inbox are "do not rebuild" (`docs/product/HANDOFF.md:79-87`).

### 6.2 Quick wins (about 0.5 to 3 days each)

| Gap | Effort | How, given the constraints |
|---|---|---|
| **Table view** (V2) | 2 to 3 d | A new `BoardView` value (`view-logic.ts:7`) rendering the kit's `DataTable` with `virtualize` (`src/portal/ui/table.tsx:37`) over the board state already loaded. No new route. Inline edit uses the existing `PATCH /cards/:id`. |
| **iCal feed** (I8) | 2 d | A per-user hashed-token route (pattern of `boards.share_token_hash`) answering `text/calendar` for cards the user may see, keyset-bounded and cached with the Site Cache (`cache.md`; clear on due changes). The token is a capability link, not an auth session, so it needs a security review against the "no token code" rule. |
| **Board activity feed** (K8) | 1 to 2 d | `GET /boards/:id/activity?before=` keyset over `activity (board_id, id DESC)`, with names only, plus a side panel. |
| **Colour covers** (C9) | 1 d | One nullable `cover_color` column (migration), with validation like label colours. |
| **Card ageing visual** (C18) | 0.5 d | Client-only fade from `lane_entered_at`, turned on by the existing `stale_days` setting. |
| **Card-level shortcuts** (X1) | 1 to 2 d | Add to `src/app/shortcuts.tsx` and the cheat sheet. SPEC already lists the keys. |
| **More custom field types** (C10) | 1 to 2 d | Multi-select, URL, person. These need new typed columns or a join table: no Json values (`schema.prisma` CardFieldValue comment). |
| **Board watch** (K4) | 1 d | A `board_watchers` table, fanned out in the existing notification batch. |
| **Voting** (C19) | 1 d | A `card_votes (card_id, user_id)` table and a counter column. |

### 6.3 Medium (about 1 to 3 weeks each)

| Gap | Effort | How |
|---|---|---|
| **Flows expansion** (A1 to A7) | 2 to 3 w | Extend `TRIGGER_KINDS` and `FlowAction` (`src/server/flows/config.ts`). Inline triggers stay inside the change's transaction. Card and board buttons are a new trigger kind run from one route. Email actions go through the platform `sendEmail()` from the `flow-events` job list. HTTP actions run from a job with a timeout and public addresses only. Keep runs counted through `reserveFlowRuns`. Add a run log table (bounded and cleaned by `old-data-cleanup`). |
| **Outgoing webhooks** (I4) | 1 to 2 w | A `webhooks` table (board or workspace, URL, signing secret generated and kept like `app_secrets`), and an outbox table filled inside the change's transaction. A scheduled job delivers batches with HMAC signatures, retries and auto-disable. Delivery happens only from the job, never inside the request. |
| **Timeline view** (V4) | 1 to 2 w | Start and due dates exist. Client-side bars over the loaded board, with drag that writes through `PATCH /cards/:id`. No dependency arrows, since dependencies are owner-removed. |
| **Swimlanes** (B7) | 1 w | A group-by in the client (assignee, label or priority, as in the deleted prototype). Decide whether dragging across rows changes the field: the prototype did not (`STATUS.md` round 2). |
| **Advanced search** (S1, S4) | 1 to 2 w | A small operator grammar parsed on the server into a fixed map of conditions (never string-built SQL). Add comment and checklist text through trigram indexes. Keep workspace scope and the rate limit. |
| **Non-blocking card links and mirrors** (C11, C16) | 1 w | Use the unused `card_links` table (`schema.prisma:1208`) with `relates` / `duplicates` kinds only. Check visibility on read: a link must not reveal cards on private boards, as chat card refs already do. Keep it clearly separate from the owner-removed blocking feature. |
| **Flow metrics** (R2, R3) | 1 to 2 w | Daily snapshot rows per lane, written by a scheduled job (bounded by board), plus cycle time from `card.moved` activity. Check first that bulk and Flow moves also write `card.moved` (unverified). |
| **CSV / Jira import, workspace export** (I1, I2) | 1 to 2 w | Same parse-in-browser, chunked, `import_id`-safe design as the Trello import. Workspace export runs as a background job that writes a file to platform storage and sends a link through the platform email. |
| **Board templates with content** (T1, T3) | 1 w | Extend the `kind: board` payload to cards, labels, fields and flows (validated shapes). Add a prerendered gallery page for SEO (`seo.md`). |
| **Sub-cards (parent/child)** (C12) | 1 to 2 w | A `parent_card_id` on cards (same board), with progress shown on the parent. Kept separate from blocking dependencies. |

### 6.4 Large (a month or more)

| Gap | Effort | How |
|---|---|---|
| **Public REST API for third parties** (I5) | 4+ w | Blocked by a decision first (see the "no token code" rule). After that: versioned routes under `src/server/` with the same guards, plus docs and rate limits. Webhooks (medium) give most integration value without this. |
| **Add-ons: Slack, GitHub, Google Calendar** (I6, I9) | 4+ w | Owner secrets through `config.ownerSecret`, calls from jobs only, and an inbound webhook route per provider with signature checks. Builds on webhooks and Flows. |
| **Native mobile apps** (M1) | 2 to 3 months | The platform mobile API (`src/server/mobile/v1/`, `docs/agent/mobile-api.md`) is the sanctioned backend. Add features as `./<name>.ts` modules reusing services. Push notifications are not documented for the platform (unverified). |
| **Agile layer: sprints, epics, points, burndown, velocity** (G1 to G5) | 2+ months | Only if Lanefold targets Jira users. It conflicts with the calm, Trello-like positioning in `SPEC.md` §1. |
| **Offline-first** (M3) | 1 to 2 months | A service worker (the project has avoided one on purpose), a queued-mutation log and conflict resolution against board `rev`. |
| **Custom roles / permission schemes** (P7) | 3 to 4 w | Within the workspace only. Site-level `/dashboard` roles are platform-managed and must not be reused for workspace roles. |

### 6.5 Not recommended or blocked

- **Time tracking and blocking dependencies:** removed by the owner, "do not rebuild" (`HANDOFF.md:79-83`). Their tables still hold data. Reopen only if the owner reverses the decision.
- **Personal Inbox:** removed by the owner (`HANDOFF.md:85-86`). My Day covers the cross-board need.
- **Email-to-board, SSO/SAML:** not possible on the platform (`SPEC.md` §4.9).

---

## 7. References

### Trello (official; † = confirmed from the official page's search-result snippet)
[t-pricing]: https://trello.com/pricing
[t-api-cards]: https://developer.atlassian.com/cloud/trello/rest/api-group-cards/
[t-api-cf]: https://developer.atlassian.com/cloud/trello/rest/api-group-customfields/
[t-api-actions]: https://developer.atlassian.com/cloud/trello/rest/api-group-actions/
[t-api-search]: https://developer.atlassian.com/cloud/trello/rest/api-group-search/
[t-webhooks]: https://developer.atlassian.com/cloud/trello/guides/rest-api/webhooks/
[t-api-intro]: https://developer.atlassian.com/cloud/trello/guides/rest-api/api-introduction/
[t-move]: https://support.atlassian.com/trello/docs/moving-cards-or-lists
[t-copy]: https://support.atlassian.com/trello/docs/copying-cards-lists-or-boards
[t-powerups]: https://trello.com/power-ups
[t-bg]: https://support.atlassian.com/trello/docs/changing-board-backgrounds/
[t-star]: https://support.atlassian.com/trello/docs/starring-a-board
[t-collections]: https://support.atlassian.com/trello/docs/creating-collections-for-premium-workspaces
[t-format]: https://support.atlassian.com/trello/docs/how-to-format-your-text-in-trello/
[t-advcheck]: https://support.atlassian.com/trello/docs/how-to-use-advanced-checklists-to-set-due-dates/
[t-dates]: https://support.atlassian.com/trello/docs/adding-dates-to-cards/
[t-cf]: https://support.atlassian.com/trello/docs/using-custom-fields/
[t-cf-working]: https://support.atlassian.com/trello/docs/working-with-custom-fields/
[t-related]: https://www.atlassian.com/blog/trello/related-cards-related-boards
[t-made-by-trello]: https://support.atlassian.com/trello/docs/power-ups-made-by-trello/
[t-template-cards]: https://support.atlassian.com/trello/docs/creating-template-cards
[t-mirror]: https://support.atlassian.com/trello/docs/mirroring-cards/
[t-map]: https://support.atlassian.com/trello/docs/map-view
[t-aging]: https://support.atlassian.com/trello/docs/using-the-card-aging-power-up
[t-wsviews]: https://support.atlassian.com/trello/docs/workspace-views
[t-views]: https://support.atlassian.com/trello/docs/trello-views
[t-dashboard]: https://support.atlassian.com/trello/docs/dashboard-view/
[t-inbox]: https://support.atlassian.com/trello/docs/trello-inbox/
[t-planner]: https://support.atlassian.com/trello/docs/trello-planner/
[t-butler]: https://support.atlassian.com/trello/docs/creating-and-managing-butler-commands/
[t-butler-quotas]: https://support.atlassian.com/trello/docs/butler-quotas-and-limits/
[t-http]: https://support.atlassian.com/trello/docs/issuing-http-requests
[t-search]: https://support.atlassian.com/trello/docs/searching-for-cards-all-boards/
[t-notif]: https://support.atlassian.com/trello/docs/receiving-trello-notifications/
[t-watch]: https://support.atlassian.com/trello/docs/watching-cards-lists-and-boards/
[t-ws-admin]: https://support.atlassian.com/trello/docs/workspace-admin-capabilities
[t-board-perms]: https://support.atlassian.com/trello/docs/changing-permissions-on-a-board
[t-add-people]: https://support.atlassian.com/trello/docs/adding-people-to-a-board/
[t-visibility]: https://support.atlassian.com/trello/docs/changing-the-visibility-of-a-board
[t-ent-admin]: https://support.atlassian.com/trello/docs/enterprise-admin-dashboard
[t-template-boards]: https://support.atlassian.com/trello/docs/creating-template-boards/
[t-gallery]: https://support.atlassian.com/trello/docs/community-template-gallery
[t-export]: https://support.atlassian.com/trello/docs/exporting-data-from-trello/
[t-import]: https://support.atlassian.com/trello/docs/importing-data-into-trello/
[t-email-cards]: https://support.atlassian.com/trello/docs/creating-cards-by-email/
[t-calendar-pu]: https://support.atlassian.com/trello/docs/using-the-calendar-power-up/
[t-github]: https://support.atlassian.com/trello/docs/using-the-github-power-up
[t-offline]: https://www.atlassian.com/blog/trello/trello-mobile-offline
[t-sso]: https://support.atlassian.com/trello/docs/configure-sso-for-trello-with-atlassian-guard/
[t-2fa]: https://support.atlassian.com/trello/docs/enabling-two-factor-authentication-for-your-trello-account/
[t-shortcuts]: https://support.atlassian.com/trello/docs/keyboard-shortcuts-in-trello/
[t-acr]: https://www.atlassian.com/accessibility-conformance-reports
[t-lang]: https://support.atlassian.com/trello/docs/changing-your-language-in-trello/
[t-dark]: https://www.atlassian.com/blog/trello/introducing-trello-dark-mode

- Trello pages: [pricing][t-pricing] · [cards API][t-api-cards] · [custom fields API][t-api-cf] · [actions API][t-api-actions] · [search API][t-api-search] · [webhooks guide][t-webhooks] · [API intro][t-api-intro] · [move cards/lists][t-move]† · [copy][t-copy]† · [Power-Ups][t-powerups] · [backgrounds][t-bg]† · [starring][t-star]† · [collections][t-collections] · [formatting][t-format]† · [advanced checklists][t-advcheck] · [dates][t-dates] · [custom fields][t-cf]† · [working with custom fields][t-cf-working]† · [related cards (blog)][t-related]† · [Power-Ups made by Trello][t-made-by-trello] · [template cards][t-template-cards] · [mirroring][t-mirror] · [map view][t-map]† · [card aging][t-aging] · [workspace views][t-wsviews] · [views][t-views] · [dashboard view][t-dashboard] · [Inbox][t-inbox] · [Planner][t-planner]† · [Butler commands][t-butler] · [Butler quotas][t-butler-quotas] · [HTTP requests][t-http] · [search][t-search] · [notifications][t-notif]† · [watching][t-watch] · [workspace admin][t-ws-admin]† · [board permissions][t-board-perms] · [adding people][t-add-people] · [visibility][t-visibility]† · [enterprise admin][t-ent-admin] · [template boards][t-template-boards]† · [template gallery][t-gallery]† · [export][t-export] · [import][t-import] · [email to board][t-email-cards]† · [Calendar Power-Up][t-calendar-pu] · [GitHub Power-Up][t-github]† · [mobile offline (blog, 2017)][t-offline] · [SSO][t-sso] · [2FA][t-2fa]† · [shortcuts][t-shortcuts]† · [ACRs][t-acr]† · [language][t-lang]† · [dark mode (blog)][t-dark]†

### Jira Cloud (official)
[j-pricing]: https://www.atlassian.com/software/jira/pricing
[j-spaces]: https://support.atlassian.com/jira-software-cloud/docs/what-are-team-managed-and-company-managed-spaces/
[j-columns]: https://support.atlassian.com/jira-software-cloud/docs/configure-columns/
[j-rank]: https://support.atlassian.com/jira-software-cloud/docs/rank-an-issue/
[j-archive]: https://support.atlassian.com/jira-software-cloud/docs/archive-an-issue/
[j-archive-proj]: https://support.atlassian.com/jira-cloud-administration/docs/archive-a-project/
[j-move]: https://support.atlassian.com/jira-software-cloud/docs/move-multiple-issues/
[j-swimlanes]: https://support.atlassian.com/jira-software-cloud/docs/configure-swimlanes/
[j-markdown]: https://support.atlassian.com/jira-software-cloud/docs/markdown-and-keyboard-shortcuts/
[j-due]: https://support.atlassian.com/jira-software-cloud/docs/add-the-due-date-field-to-your-issues/
[j-calendar-sched]: https://support.atlassian.com/jira-software-cloud/docs/schedule-work-in-your-calendar/
[j-labels-api]: https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-labels/
[j-issues-api]: https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/
[j-multi-assignee]: https://jira.atlassian.com/browse/JRACLOUD-61588
[j-attach]: https://support.atlassian.com/jira-software-cloud/docs/add-an-attachment-to-an-issue/
[j-covers]: https://support.atlassian.com/jira-software-cloud/docs/customize-card-covers/
[j-cf]: https://support.atlassian.com/jira-software-cloud/docs/add-custom-fields-to-your-project/
[j-links]: https://support.atlassian.com/jira-software-cloud/docs/link-issues/
[j-links-api]: https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-links/
[j-subtask]: https://support.atlassian.com/jira-software-cloud/docs/create-a-work-item-and-a-subtask/
[j-hierarchy]: https://support.atlassian.com/jira-cloud-administration/docs/configure-the-issue-type-hierarchy/
[j-priorities]: https://support.atlassian.com/jira-cloud-administration/docs/manage-priorities/
[j-recur]: https://support.atlassian.com/cloud-automation/docs/automatically-clone-an-issue-when-done/
[j-block-tpl]: https://support.atlassian.com/jira-software-cloud/docs/use-block-templates-in-jira/
[j-points]: https://support.atlassian.com/jira-software-cloud/docs/what-are-story-points/
[j-boards]: https://support.atlassian.com/jira-cloud-administration/docs/configure-boards/
[j-list]: https://support.atlassian.com/jira-software-cloud/docs/what-is-the-list-view/
[j-calendar]: https://support.atlassian.com/jira-software-cloud/docs/what-is-the-calendar/
[j-timeline]: https://support.atlassian.com/jira-software-cloud/docs/what-is-the-timeline-and-how-do-i-use-it/
[j-plans-api]: https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-plans/
[j-gadgets]: https://support.atlassian.com/jira-cloud-administration/docs/use-dashboard-gadgets/
[j-backlog]: https://support.atlassian.com/jira-software-cloud/docs/use-your-scrum-backlog/
[j-foryou]: https://support.atlassian.com/jira-software-cloud/docs/what-is-the-for-you-page/
[j-triggers]: https://support.atlassian.com/cloud-automation/docs/jira-automation-triggers/
[j-manual]: https://support.atlassian.com/cloud-automation/docs/test-a-jira-automation-rule-using-the-manual-trigger/
[j-webreq]: https://support.atlassian.com/cloud-automation/docs/issue-data-automation-format-payload-for-send-web-request/
[j-auto-usage]: https://support.atlassian.com/cloud-automation/docs/how-is-my-usage-calculated/
[j-sprints]: https://support.atlassian.com/jira-software-cloud/docs/enable-sprints/
[j-epic]: https://support.atlassian.com/jira-software-cloud/docs/what-is-an-epic/
[j-velocity]: https://support.atlassian.com/jira-software-cloud/docs/view-and-understand-the-velocity-chart/
[j-burndown]: https://support.atlassian.com/jira-software-cloud/docs/view-and-understand-the-burndown-chart/
[j-version]: https://support.atlassian.com/jira-software-cloud/docs/what-is-a-version/
[j-components]: https://support.atlassian.com/jira-software-cloud/docs/group-and-track-work-with-components/
[j-issuetypes]: https://support.atlassian.com/jira-cloud-administration/docs/what-are-issue-types/
[j-workflows]: https://support.atlassian.com/jira-cloud-administration/docs/configure-advanced-issue-workflows/
[j-advsearch]: https://support.atlassian.com/jira-software-cloud/docs/what-is-advanced-search-in-jira-cloud/
[j-quickfilters]: https://support.atlassian.com/jira-software-cloud/docs/configure-quick-filters/
[j-filters]: https://support.atlassian.com/jira-software-cloud/docs/save-your-search-as-a-filter/
[j-jql]: https://support.atlassian.com/jira-software-cloud/docs/use-advanced-search-with-jira-query-language-jql/
[j-comment]: https://support.atlassian.com/jira-software-cloud/docs/watch-share-and-comment-on-a-work-item/
[j-notif-schemes]: https://support.atlassian.com/jira-cloud-administration/docs/configure-notification-schemes/
[j-realtime]: https://support.atlassian.com/jira-software-cloud/docs/collaborate-in-real-time/
[j-activity]: https://support.atlassian.com/jira-software-cloud/docs/what-are-the-different-types-of-activity-on-an-issue/
[j-roles]: https://support.atlassian.com/jira-software-cloud/docs/understand-project-permissions-and-roles/
[j-perm-scheme]: https://support.atlassian.com/jira-cloud-administration/docs/create-a-new-permission-scheme/
[j-public]: https://support.atlassian.com/jira-cloud-administration/docs/use-permissions-to-make-a-space-publicly-visible/
[j-security]: https://support.atlassian.com/jira-cloud-administration/docs/what-are-work-item-security-schemes/
[j-templates]: https://support.atlassian.com/jira-software-cloud/docs/what-are-the-project-templates/
[j-export]: https://support.atlassian.com/jira-software-cloud/docs/export-search-results/
[j-csv]: https://support.atlassian.com/jira-cloud-administration/docs/import-data-from-a-csv-file/
[j-webhooks]: https://support.atlassian.com/jira-cloud-administration/docs/manage-webhooks/
[j-basic-auth]: https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/
[j-apps]: https://support.atlassian.com/jira-cloud-administration/docs/integrate-apps/
[j-email]: https://support.atlassian.com/jira-cloud-administration/docs/create-issues-and-comments-from-email/
[j-github]: https://support.atlassian.com/jira-cloud-administration/docs/integrate-jira-software-with-github/
[j-worklog]: https://support.atlassian.com/jira-software-cloud/docs/log-time-on-an-issue/
[j-cfd]: https://support.atlassian.com/jira-software-cloud/docs/view-and-understand-the-cumulative-flow-diagram/
[j-control]: https://support.atlassian.com/jira-software-cloud/docs/view-and-understand-the-control-chart/
[j-mobile]: https://support.atlassian.com/jira-software-cloud/docs/use-jira-cloud-on-apple-and-android-devices/
[j-audit]: https://support.atlassian.com/jira-cloud-administration/docs/audit-activities-in-jira-applications/
[j-saml]: https://support.atlassian.com/security-and-access-policies/docs/configure-saml-single-sign-on/
[j-shortcuts]: https://support.atlassian.com/jira-software-cloud/docs/use-keyboard-shortcuts/
[j-settings]: https://support.atlassian.com/jira-software-cloud/docs/manage-your-jira-personal-settings/
[j-dark]: https://jira.atlassian.com/browse/JRACLOUD-63150
[j-votes]: https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-votes/
[j-bulk]: https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-bulk-operations/

- Jira pages: [pricing][j-pricing] · [spaces][j-spaces] · [columns][j-columns] · [rank][j-rank] · [archive issue][j-archive] · [archive project][j-archive-proj] · [bulk move][j-move] · [swimlanes][j-swimlanes] · [markdown][j-markdown] · [due date][j-due] · [calendar scheduling][j-calendar-sched] · [labels API][j-labels-api] · [issues API][j-issues-api] · [JRACLOUD-61588][j-multi-assignee] · [attachments][j-attach] · [card covers][j-covers] · [custom fields][j-cf] · [link issues][j-links] · [issue links API][j-links-api] · [subtasks][j-subtask] · [hierarchy][j-hierarchy] · [priorities][j-priorities] · [recurring via automation][j-recur] · [block templates][j-block-tpl] · [story points][j-points] · [boards][j-boards] · [list view][j-list] · [calendar][j-calendar] · [timeline][j-timeline] · [plans API][j-plans-api] · [dashboard gadgets][j-gadgets] · [backlog][j-backlog] · [For you][j-foryou] · [automation triggers][j-triggers] · [manual trigger][j-manual] · [send web request][j-webreq] · [automation usage][j-auto-usage] · [sprints][j-sprints] · [epics][j-epic] · [velocity][j-velocity] · [burndown][j-burndown] · [versions][j-version] · [components][j-components] · [issue types][j-issuetypes] · [workflows][j-workflows] · [advanced search][j-advsearch] · [quick filters][j-quickfilters] · [saved filters][j-filters] · [JQL][j-jql] · [comment/watch][j-comment] · [notification schemes][j-notif-schemes] · [real-time][j-realtime] · [activity][j-activity] · [roles][j-roles] · [permission schemes][j-perm-scheme] · [public spaces][j-public] · [security schemes][j-security] · [project templates][j-templates] · [export][j-export] · [CSV import][j-csv] · [webhooks][j-webhooks] · [basic auth][j-basic-auth] · [apps][j-apps] · [email to issue][j-email] · [GitHub][j-github] · [worklogs][j-worklog] · [CFD][j-cfd] · [control chart][j-control] · [mobile][j-mobile] · [audit][j-audit] · [SAML][j-saml] · [shortcuts][j-shortcuts] · [personal settings][j-settings] · [JRACLOUD-63150 dark theme][j-dark] · [votes API][j-votes] · [bulk ops API][j-bulk]

---

## Appendix A: OSS evidence (one source file per "Y")

Repos: Wekan `github.com/wekan/wekan` (main), Planka `github.com/plankanban/planka` (master), Plane `github.com/makeplane/plane` (preview), Focalboard `github.com/mattermost/focalboard` (main, unmaintained since June 2025), Kanboard `github.com/kanboard/kanboard` (main), Taiga `github.com/taigaio/taiga-back` (main, backend only).

**How to read the "Y" claims:**
- **Kanboard:** custom fields, calendar and Gantt are plugins, not core. Its "checklists" are subtasks.
- **Plane** (community edition): custom properties, worklogs, releases, epics, templates, OIDC/SAML and custom roles are not included. Its automation is only auto-archive and auto-close. Its real-time covers collaborative pages only.
- **Planka:** sub-items are checklist tasks linked to cards. Recent releases advertised OIDC, but no OIDC file is on `master`.
- **Focalboard:** dates, labels, assignees and custom fields are typed card properties.

| ID | Files |
|---|---|
| B4 | [Wekan cards.js](https://github.com/wekan/wekan/blob/main/models/cards.js) · [Planka List.js](https://github.com/plankanban/planka/blob/master/server/api/models/List.js) · [Plane archive.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/app/views/issue/archive.py) · [Kanboard TaskStatusModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/TaskStatusModel.php) · [Taiga projects/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/models.py) |
| B5 | [Wekan cards.js](https://github.com/wekan/wekan/blob/main/models/cards.js) · [Planka cards/update.js](https://github.com/plankanban/planka/blob/master/server/api/controllers/cards/update.js) · [Kanboard TaskProjectMoveModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/TaskProjectMoveModel.php) · [Taiga userstories/api.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/userstories/api.py) |
| B6 | [Wekan lists.js](https://github.com/wekan/wekan/blob/main/models/lists.js) · [Kanboard ColumnModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/ColumnModel.php) · [Taiga projects/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/models.py) |
| B7 | [Wekan swimlanes.js](https://github.com/wekan/wekan/blob/main/models/swimlanes.js) · [Plane swimlanes.tsx](https://github.com/makeplane/plane/blob/preview/apps/web/components/issues/issue-layouts/kanban/swimlanes.tsx) · [Kanboard SwimlaneModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/SwimlaneModel.php) · [Taiga projects/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/models.py) |
| C2 | [Wekan checklists.js](https://github.com/wekan/wekan/blob/main/models/checklists.js) · [Planka TaskList.js](https://github.com/plankanban/planka/blob/master/server/api/models/TaskList.js) · [Focalboard checkboxBlock.ts](https://github.com/mattermost/focalboard/blob/main/webapp/src/blocks/checkboxBlock.ts) · [Kanboard SubtaskModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/SubtaskModel.php) |
| C3 | [Wekan cards.js](https://github.com/wekan/wekan/blob/main/models/cards.js) · [Planka Card.js](https://github.com/plankanban/planka/blob/master/server/api/models/Card.js) · [Plane issue.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/issue.py) · [Focalboard date.tsx](https://github.com/mattermost/focalboard/blob/main/webapp/src/properties/date/date.tsx) · [Kanboard TaskDueDateFilter.php](https://github.com/kanboard/kanboard/blob/main/app/Filter/TaskDueDateFilter.php) · [Taiga due_dates/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/due_dates/models.py) |
| C4 | [Wekan cards.js](https://github.com/wekan/wekan/blob/main/models/cards.js) · [Plane issue.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/issue.py) · [Focalboard date.tsx](https://github.com/mattermost/focalboard/blob/main/webapp/src/properties/date/date.tsx) · [Kanboard TaskStartDateFilter.php](https://github.com/kanboard/kanboard/blob/main/app/Filter/TaskStartDateFilter.php) |
| C5 | [Wekan cardReminderScan.js](https://github.com/wekan/wekan/blob/main/models/lib/cardReminderScan.js) · [Kanboard TaskOverdueNotificationCommand.php](https://github.com/kanboard/kanboard/blob/main/app/Console/TaskOverdueNotificationCommand.php) |
| C6 | [Wekan cards.js](https://github.com/wekan/wekan/blob/main/models/cards.js) · [Planka Label.js](https://github.com/plankanban/planka/blob/master/server/api/models/Label.js) · [Plane label.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/label.py) · [Focalboard multiselect.tsx](https://github.com/mattermost/focalboard/blob/main/webapp/src/properties/multiselect/multiselect.tsx) · [Kanboard TagModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/TagModel.php) · [Taiga tagging/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/tagging/models.py) |
| C7 | [Wekan cards.js](https://github.com/wekan/wekan/blob/main/models/cards.js) · [Planka CardMembership.js](https://github.com/plankanban/planka/blob/master/server/api/models/CardMembership.js) · [Plane issue.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/issue.py) · [Focalboard multiperson.tsx](https://github.com/mattermost/focalboard/blob/main/webapp/src/properties/multiperson/multiperson.tsx) · [Kanboard TaskAssigneeFilter.php](https://github.com/kanboard/kanboard/blob/main/app/Filter/TaskAssigneeFilter.php) · [Taiga userstories/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/userstories/models.py) |
| C8 | [Wekan attachments.js](https://github.com/wekan/wekan/blob/main/models/attachments.js) · [Planka Attachment.js](https://github.com/plankanban/planka/blob/master/server/api/models/Attachment.js) · [Plane issue.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/issue.py) · [Focalboard attachmentBlock.tsx](https://github.com/mattermost/focalboard/blob/main/webapp/src/blocks/attachmentBlock.tsx) · [Kanboard TaskFileModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/TaskFileModel.php) · [Taiga attachments/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/attachments/models.py) |
| C9 | [Wekan cards.js](https://github.com/wekan/wekan/blob/main/models/cards.js) · [Planka Card.js](https://github.com/plankanban/planka/blob/master/server/api/models/Card.js) |
| C10 | [Wekan customFields.js](https://github.com/wekan/wekan/blob/main/models/customFields.js) · [Planka CustomField.js](https://github.com/plankanban/planka/blob/master/server/api/models/CustomField.js) · [Focalboard properties/types.tsx](https://github.com/mattermost/focalboard/blob/main/webapp/src/properties/types.tsx) · [Taiga custom_attributes/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/custom_attributes/models.py) |
| C11 | [Wekan cards.js](https://github.com/wekan/wekan/blob/main/models/cards.js) · [Plane issue.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/issue.py) · [Kanboard LinkModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/LinkModel.php) |
| C12 | [Wekan cards.js](https://github.com/wekan/wekan/blob/main/models/cards.js) · [Planka Task.js](https://github.com/plankanban/planka/blob/master/server/api/models/Task.js) · [Plane issue.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/issue.py) · [Kanboard SubtaskModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/SubtaskModel.php) · [Taiga tasks/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/tasks/models.py) |
| C13 | [Plane issue.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/issue.py) · [Kanboard ProjectTaskPriorityModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/ProjectTaskPriorityModel.php) · [Taiga projects/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/models.py) |
| C14 | [Wekan cards.js](https://github.com/wekan/wekan/blob/main/models/cards.js) · [Kanboard TaskRecurrenceModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/TaskRecurrenceModel.php) |
| C15 | [Wekan boards.js](https://github.com/wekan/wekan/blob/main/models/boards.js) · [Focalboard card.ts](https://github.com/mattermost/focalboard/blob/main/webapp/src/blocks/card.ts) · [Kanboard PredefinedTaskDescriptionModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/PredefinedTaskDescriptionModel.php) |
| C17 | [Wekan cards.js](https://github.com/wekan/wekan/blob/main/models/cards.js) |
| C19 | [Wekan cards.js](https://github.com/wekan/wekan/blob/main/models/cards.js) · [Plane issue.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/issue.py) · [Taiga votes/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/votes/models.py) |
| C20 / G3 | [Wekan cards.js](https://github.com/wekan/wekan/blob/main/models/cards.js) · [Plane estimate.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/estimate.py) · [Kanboard EstimatedTimeComparisonAnalytic.php](https://github.com/kanboard/kanboard/blob/main/app/Analytic/EstimatedTimeComparisonAnalytic.php) · [Taiga userstories/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/userstories/models.py) |
| V2 | [Wekan tableView.js](https://github.com/wekan/wekan/blob/main/client/components/boards/tableView.js) · [Planka Board.js](https://github.com/plankanban/planka/blob/master/server/api/models/Board.js) · [Plane base-spreadsheet-root.tsx](https://github.com/makeplane/plane/blob/preview/apps/web/components/issues/issue-layouts/spreadsheet/base-spreadsheet-root.tsx) · [Focalboard table.tsx](https://github.com/mattermost/focalboard/blob/main/webapp/src/components/table/table.tsx) · [Kanboard TaskListController.php](https://github.com/kanboard/kanboard/blob/main/app/Controller/TaskListController.php) |
| V3 | [Wekan calendarModeView.js](https://github.com/wekan/wekan/blob/main/client/components/boards/calendarModeView.js) · [Plane base-calendar-root.tsx](https://github.com/makeplane/plane/blob/preview/apps/web/components/issues/issue-layouts/calendar/base-calendar-root.tsx) · [Focalboard fullCalendar.tsx](https://github.com/mattermost/focalboard/blob/main/webapp/src/components/calendar/fullCalendar.tsx) |
| V4 | [Wekan frappeGantt.js](https://github.com/wekan/wekan/blob/main/client/components/gantt/frappeGantt.js) · [Plane gantt-chart/chart/root.tsx](https://github.com/makeplane/plane/blob/preview/apps/web/components/gantt-chart/chart/root.tsx) |
| V5 / R1 | [Wekan boardCharts.js](https://github.com/wekan/wekan/blob/main/client/components/boards/charts/boardCharts.js) · [Wekan exportCharts.js](https://github.com/wekan/wekan/blob/main/models/exportCharts.js) · [Plane analytic.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/analytic.py) · [Kanboard AnalyticController.php](https://github.com/kanboard/kanboard/blob/main/app/Controller/AnalyticController.php) · [Kanboard AverageLeadCycleTimeAnalytic.php](https://github.com/kanboard/kanboard/blob/main/app/Analytic/AverageLeadCycleTimeAnalytic.php) · [Taiga services/stats.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/services/stats.py) |
| V7 | [Wekan scrum.js](https://github.com/wekan/wekan/blob/main/models/lib/scrum.js) · [Plane state.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/state.py) · [Taiga projects/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/models.py) |
| A1 | [Wekan rules.js](https://github.com/wekan/wekan/blob/main/models/rules.js) · [Plane project.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/project.py) · [Kanboard ActionModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/ActionModel.php) |
| G1 | [Wekan scrumSprints.js](https://github.com/wekan/wekan/blob/main/models/scrumSprints.js) · [Plane cycle.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/cycle.py) · [Taiga milestones/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/milestones/models.py) |
| G2 | [Plane module.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/module.py) · [Taiga epics/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/epics/models.py) |
| G6 | [Wekan scrumReleases.js](https://github.com/wekan/wekan/blob/main/models/scrumReleases.js) |
| G9 | [Plane state.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/state.py) · [Kanboard ColumnMoveRestrictionModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/ColumnMoveRestrictionModel.php) · [Taiga projects/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/models.py) |
| S3 | [Wekan filterPresetState.js](https://github.com/wekan/wekan/blob/main/models/lib/filterPresetState.js) · [Plane view.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/view.py) · [Focalboard boardView.ts](https://github.com/mattermost/focalboard/blob/main/webapp/src/blocks/boardView.ts) · [Kanboard CustomFilterModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/CustomFilterModel.php) |
| S4 | [Wekan advancedFilter.js](https://github.com/wekan/wekan/blob/main/imports/lib/advancedFilter.js) · [Plane filterset.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/utils/filters/filterset.py) · [Focalboard filterGroup.ts](https://github.com/mattermost/focalboard/blob/main/webapp/src/blocks/filterGroup.ts) · [Kanboard TaskSearchFilter.php](https://github.com/kanboard/kanboard/blob/main/app/Filter/TaskSearchFilter.php) · [Taiga base/filters.py](https://github.com/taigaio/taiga-back/blob/main/taiga/base/filters.py) |
| K2 | [Wekan mentionKeyGuard.js](https://github.com/wekan/wekan/blob/main/client/lib/mentionKeyGuard.js) · [Planka mention.js](https://github.com/plankanban/planka/blob/master/client/src/configs/markdown-plugins/mention.js) · [Plane issue.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/issue.py) · [Focalboard mentions.go](https://github.com/mattermost/focalboard/blob/main/server/services/notify/notifymentions/mentions.go) · [Kanboard UserMentionJob.php](https://github.com/kanboard/kanboard/blob/main/app/Job/UserMentionJob.php) · [Taiga notifications/services.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/notifications/services.py) |
| K3 | [Wekan cardCommentReactions.js](https://github.com/wekan/wekan/blob/main/models/cardCommentReactions.js) · [Plane issue.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/issue.py) |
| K4 | [Wekan watchable.js](https://github.com/wekan/wekan/blob/main/models/watchable.js) · [Planka CardSubscription.js](https://github.com/plankanban/planka/blob/master/server/api/models/CardSubscription.js) · [Plane subscriber.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/app/views/issue/subscriber.py) · [Focalboard subscriptions.go](https://github.com/mattermost/focalboard/blob/main/server/api/subscriptions.go) · [Taiga notifications/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/notifications/models.py) |
| K5 | [Wekan notifications.js](https://github.com/wekan/wekan/blob/main/client/components/notifications/notifications.js) · [Planka Notification.js](https://github.com/plankanban/planka/blob/master/server/api/models/Notification.js) · [Plane notification.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/notification.py) · [Focalboard delivery.go](https://github.com/mattermost/focalboard/blob/main/server/services/notify/notifysubscriptions/delivery.go) · [Kanboard WebNotification.php](https://github.com/kanboard/kanboard/blob/main/app/Notification/WebNotification.php) · [Taiga notifications/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/notifications/models.py) |
| K7 | [Wekan presences.js](https://github.com/wekan/wekan/blob/main/models/presences.js) · [Planka socket.js](https://github.com/plankanban/planka/blob/master/client/src/api/socket.js) · [Plane collaboration.controller.ts](https://github.com/makeplane/plane/blob/preview/apps/live/src/controllers/collaboration.controller.ts) · [Focalboard ws/server.go](https://github.com/mattermost/focalboard/blob/main/server/ws/server.go) · [Taiga events/events.py](https://github.com/taigaio/taiga-back/blob/main/taiga/events/events.py) |
| P2 / P3 | [Wekan boards.js](https://github.com/wekan/wekan/blob/main/models/boards.js) · [Planka BoardMembership.js](https://github.com/plankanban/planka/blob/master/server/api/models/BoardMembership.js) · [Plane project.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/project.py) · [Focalboard board.go](https://github.com/mattermost/focalboard/blob/main/server/model/board.go) · [Kanboard Role.php](https://github.com/kanboard/kanboard/blob/main/app/Core/Security/Role.php) · [Taiga projects/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/models.py) |
| P4 | [Wekan boards.js](https://github.com/wekan/wekan/blob/main/models/boards.js) · [Plane deploy_board.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/deploy_board.py) · [Focalboard sharing.go](https://github.com/mattermost/focalboard/blob/main/server/api/sharing.go) · [Kanboard ProjectModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/ProjectModel.php) · [Taiga projects/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/models.py) |
| P7 | [Wekan customBoardRoles.js](https://github.com/wekan/wekan/blob/main/models/customBoardRoles.js) · [Kanboard ProjectRoleModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/ProjectRoleModel.php) · [Taiga users/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/users/models.py) |
| T1 | [Wekan boards.js](https://github.com/wekan/wekan/blob/main/models/boards.js) · [Focalboard templates.go](https://github.com/mattermost/focalboard/blob/main/server/api/templates.go) · [Taiga projects/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/projects/models.py) |
| I1 | [Wekan export.js](https://github.com/wekan/wekan/blob/main/models/export.js) · [Plane exporter.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/exporter.py) · [Focalboard export.go](https://github.com/mattermost/focalboard/blob/main/server/app/export.go) · [Kanboard TaskExport.php](https://github.com/kanboard/kanboard/blob/main/app/Export/TaskExport.php) · [Taiga export_import/api.py](https://github.com/taigaio/taiga-back/blob/main/taiga/export_import/api.py) |
| I2 | [Wekan trelloCreator.js](https://github.com/wekan/wekan/blob/main/models/trelloCreator.js) (also `csvCreator.js`, `jiraCreator.js`) · [Planka import-from-trello.js](https://github.com/plankanban/planka/blob/master/server/api/helpers/boards/import-from-trello.js) · [Plane importer.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/importer.py) · [Focalboard importTrello.ts](https://github.com/mattermost/focalboard/blob/main/import/trello/importTrello.ts) · [Kanboard TaskImport.php](https://github.com/kanboard/kanboard/blob/main/app/Import/TaskImport.php) · [Taiga trello/importer.py](https://github.com/taigaio/taiga-back/blob/main/taiga/importers/trello/importer.py) |
| I4 | [Wekan webhookPayload.js](https://github.com/wekan/wekan/blob/main/models/lib/webhookPayload.js) · [Planka Webhook.js](https://github.com/plankanban/planka/blob/master/server/api/models/Webhook.js) · [Plane webhook.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/webhook.py) · [Focalboard webhook.go](https://github.com/mattermost/focalboard/blob/main/server/services/webhook/webhook.go) · [Kanboard WebhookNotification.php](https://github.com/kanboard/kanboard/blob/main/app/Notification/WebhookNotification.php) · [Taiga webhooks/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/webhooks/models.py) |
| I5 | [Wekan personalApiTokenScope.js](https://github.com/wekan/wekan/blob/main/models/lib/personalApiTokenScope.js) · [Planka create-api-key.js](https://github.com/plankanban/planka/blob/master/server/api/controllers/users/create-api-key.js) · [Plane api.py](https://github.com/makeplane/plane/blob/preview/apps/api/plane/db/models/api.py) · [Focalboard auth.go](https://github.com/mattermost/focalboard/blob/main/server/api/auth.go) · [Kanboard ApiAccessTokenAuth.php](https://github.com/kanboard/kanboard/blob/main/app/Auth/ApiAccessTokenAuth.php) · [Taiga external_apps/models.py](https://github.com/taigaio/taiga-back/blob/main/taiga/external_apps/models.py) |
| I7 | [Wekan emailToCard.js](https://github.com/wekan/wekan/blob/main/server/emailToCard.js) |
| I8 | [Wekan icalExport.js](https://github.com/wekan/wekan/blob/main/models/lib/icalExport.js) · [Kanboard ICalendarController.php](https://github.com/kanboard/kanboard/blob/main/app/Controller/ICalendarController.php) |
| TT1 | [Wekan timeEntries.js](https://github.com/wekan/wekan/blob/main/models/timeEntries.js) · [Planka Card.js (stopwatch)](https://github.com/plankanban/planka/blob/master/server/api/models/Card.js) · [Kanboard SubtaskTimeTrackingModel.php](https://github.com/kanboard/kanboard/blob/main/app/Model/SubtaskTimeTrackingModel.php) |
| X3 | [Wekan i18n](https://github.com/wekan/wekan/blob/main/imports/i18n/accounts.js) · [Planka locales](https://github.com/plankanban/planka/blob/master/client/src/locales/index.js) · [Plane i18n](https://github.com/makeplane/plane/blob/preview/packages/i18n/src/index.ts) · [Focalboard ar.json](https://github.com/mattermost/focalboard/blob/main/webapp/i18n/ar.json) · [Kanboard fr_FR](https://github.com/kanboard/kanboard/blob/main/app/Locale/fr_FR/translations.php) · [Taiga fr django.po](https://github.com/taigaio/taiga-back/blob/main/taiga/locale/fr/LC_MESSAGES/django.po) |
| AD1 | [Wekan eventLog.js](https://github.com/wekan/wekan/blob/main/models/eventLog.js) · [Focalboard audit.go](https://github.com/mattermost/focalboard/blob/main/server/services/audit/audit.go) |
| AD2 | [Wekan OIDC](https://github.com/wekan/wekan/blob/main/packages/wekan-accounts-oidc/oidc.js) (also `packages/wekan-ldap`, `packages/wekan-accounts-cas`, `models/lib/samlConfig.js`) · [Kanboard LdapAuth.php](https://github.com/kanboard/kanboard/blob/main/app/Auth/LdapAuth.php) |

Not verified from source, marked "?" or "unverified" in the matrix: priority, epics and workflow states in Wekan; covers in Plane, Focalboard, Kanboard and Taiga; mobile apps for every OSS project; Taiga's front-end views (taiga-front was not read).
