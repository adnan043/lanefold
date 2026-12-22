# Lanefold: handoff (decisions made after the spec was written)

Read with `docs/product/SPEC.md` and the template's `AGENTS.md`. Where this file and SPEC.md differ, **this file wins** on the points below. AGENTS.md still wins over both.

## 1. Goal
- Ship the **MVP (Phases 0 to 4b)** in about one day using several parallel agents. Phases 5 to 10 come the next day.
- Owner: Arif. Wants regular daily use by his team, so everything needed for that must be in the project.

## 2. Payments: changed from the spec
- **Payments exist from day one.** `app_settings.billing_mode` defaults to **`PAID`** (spec said `FREE_FOR_ALL`). The admin switch still exists.
- **Sandbox only.** No real gateway, no real money. Show `TestModeBadge` wherever checkout appears.
- **All state in our own database:** `plan_limits`, `workspaces.plan`, platform `orders` and `memberships`.
- New **Phase 0.7** (right after 0.5), moved up from Phase 9: plans and `plan_limits` seed, `getEntitlements()`, sandbox prices (`npm run platform -- prices add --key pro-monthly ...`), `POST /site-api/workspaces/:id/billing/checkout`, `onMembershipChanged` hook, upgrade UI, billing screens in `/dashboard`.
- Plans stay flat per workspace. Editable by the owner in `/dashboard` Plan limits; the live numbers are the `plan_limits` rows. **Changed by the owner on 2026-11-22 (limits like Trello, migration `20261122110000_trello_limits`)**: Free 10 members, 10 open boards, 10 MB per file, 250 Flow runs a month; Pro 500 members (the safety cap, shown as unlimited), unlimited boards (capped at 1,000 open), 250 MB per file, 1,000 Flow runs a month; Team the same with unlimited Flow runs and the audit log. No storage limit on any plan. (The first numbers here, Free 10 / 10 MB / 1 GB, Pro 50 / 100 MB / 20 GB, Team 100 / 100 MB / 100 GB, are history.)
- Because limits apply from the start, the owner's own test workspace should be moved to Team through the sandbox checkout.
- Phase 9 keeps only: pricing page, landing page, tests for both billing modes.
- Going live later = connect a gateway (owner action). No code change expected.

## 3. Parallel work plan
**Wave 0 (one agent, 2 to 3 h):** Phase 0, 0.5, 0.7. This agent creates every shared file and **writes all Prisma migrations for the MVP in one go, one at a time** (boards, cards, chat, notifications, billing). Also: `/app` host page and shell, `membership()` helper, i18n scaffold, theme tokens, `app.ts` route lines for all planned route files (can be empty stubs).

**Wave 1 (3 to 4 h):**
| Agent | Work | Touches only |
|---|---|---|
| 1 | Phase 1: boards, lanes, cards, dnd, sync | `src/app/boards/**`, `src/server/routes/boards.ts` |
| 2 | UI kit: command palette, popover, color picker, date picker, chips, avatar stack | `src/portal/ui/**` |
| 3 | i18n catalogs for the 19 non-English launch languages (SPEC §11), key-parity test, RTL CSS (ar, ur, fa), per-locale lazy fonts | `src/i18n/**` |
| 4 | Marketing pages and `/dashboard` Billing, Plan limits, Workspaces screens | `src/pages/**` (public), dashboard screens |

**Wave 2 (3 to 4 h, after Wave 1 merges):** Phase 2 card panel and files, Phase 4b chat, Phase 4 invites, roles, notifications.

**Wave 3 (2 to 3 h):** Phase 3 (search, Cmd+K, My Day, Inbox), integration fixes, full tests.

**Rules for parallel agents**
- One git worktree and branch per agent (`git worktree add ../lanefold-chat -b feat/chat`).
- **One separate local Postgres database per worktree** (integration tests empty the DB).
- No new migrations outside Wave 0 unless the owner approves; if one is needed, ask first.
- In `src/server/app.ts` add only your own `.route()` line.
- Each agent stops when its assigned work is done and does not start another phase. (This replaces "finish a phase and stop" in the start prompt.)
- Merge one branch at a time into `main`, running `npm run build && npm test` after each.
- Realistic limit is the owner's RAM and review time: 3 to 4 agents at once, not 6.

## 4. Unchanged from the spec (reminders)
- Template rules win: no Tailwind, shadcn, Zod, lucide-react, sonner, date-fns, nanoid, cmdk, no second UI kit. Build missing UI in `src/portal/ui/`.
- Approved packages (owner to confirm before install, exact versions, lazy import): `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities`, `fractional-indexing`, `@tanstack/react-virtual`, `marked`.
- Never edit `src/platform/**` or `docs/agent/**`. Never write auth code. Never create an admin. Do not start a dev server.
- Real-time is polling (no WebSockets). No invite or notification emails in the MVP (invite emails, Phase 11, and opt-in notification emails, Phase 12, were built later: see CHANGELOG 2026-11-03 and 2026-11-04; email-to-board is not planned). Files need the Storage add-on turned on by the owner.
- UI language: vocabulary Workspace, Boards, Lanes, Cards, Flows, Add-ons, My Day, Chat. Code says `lane`. (Inbox was removed: section 9.)

## 5. Spec edits (items 1 and 2 DONE in SPEC.md, marked "Changed per HANDOFF"; item 3 is a prompt line, not a file edit)
1. SPEC §10: billing default `PAID`, sandbox only, flat plans, Phase 0.7.
2. SPEC §15: add Phase 0.7; trim Phase 9; replace the stop rule as in section 3.
3. Start prompt: add this line: "Billing is PAID from day one using sandbox payments only. Build plans, limits, checkout and upgrade UI in Phase 0.7. Show TestModeBadge where checkout appears." Also read this handoff file.

## 6. Owner actions
1. Confirm the optional dependencies.
2. Turn on Storage and a pack.
3. Open the admin with "View as admin" in the platform dashboard (the only way in; `SITE_OWNER_EMAILS`, named here before, is read by nothing).
4. Create a local Postgres database per worktree.
5. Later: live payment gateway, native-speaker review of the 19 non-English catalogs, raise the background job rate if needed.

## 7. Open points
- Time estimates (30 to 50 h sequential, 12 to 16 h parallel) are rough guesses.
- Machine-translated catalogs must be marked `needsReview`.
- Phases 5 to 12 not scheduled yet. Run the team on the MVP for about two weeks before choosing what comes next.

## 8. Not built / known limitations (re-checked in code 2026-11-30)
Built since this file was written (so no longer open): Phase 11 invite emails, Phase 12 notification emails (opt-in), Phase 7 Flows (`src/server/flows/`, `src/app/flows/`), custom fields, recurring cards (`recurring-cards` job), calendar, dashboard and workload board views, Trello import and JSON/CSV export, the public read-only board page `/b/<token>/` with share links (`routes/board-share.ts`), board members and guests, a PWA manifest (`public/manifest.webmanifest`, no service worker), row virtualization in the kit's `DataTable` (`virtual-table.tsx`; used by the Table view).
Still not built:
- Table, timeline and swimlane board views: started, never reachable in the app; the dead files were deleted on 2026-11-30. The Table view was rebuilt on 2026-12-22 (`features/table-view.md`); timeline and swimlanes are roadmap items.
- Workspace hard delete (archive and restore exist), real-time sockets (polling), a service worker.
Known limitations:
- No browser QA of `/app`, `/b/<token>/` or the dashboard has been done.
- Admin masked emails: the Lanefold `maskEmail` (`routes/members.ts`) masks the domain and is used by the dashboard's Users list (`routes/user-search.ts`, since 2026-11-30); the template's own `/admin/users` (`src/platform/auth/admin.ts`, managed) still keeps the domain. Reported upstream.
- Notification rows of lost access are deleted only when a workspace member is removed; the unread count scans at most 500 rows.
- 19 catalogs are machine-written; native-speaker review pending.
- Migrations are not live (64 for Lanefold at the 2026-11-30 audit; `npx prisma migrate status` has the exact list); the owner must publish them.

## 9. Removed by the owner (2026-11-05): do not rebuild
- **Time tracking** (card "Time" section, timer, Log time, board time report `/app/b/<id>/time`) and **card dependencies** (Blocked by / Blocking, the board's "blocked" badge) were removed from the app and the Site API. They win over SPEC.md Phase 6.
- Their data is still in the database, unused: tables `time_entries` and `card_dependencies`, and the columns `cards.blocked_by_count` / `cards.blocking_count`. Dropping them deletes data, so it is a separate migration that waits for the owner's approval.
- Card **Estimate** stays (the Workload view uses it); the Custom Fields grid shows it only on cards that already have one.
- Tables `time_timers` and `card_links` are unused by any code (2026-11-30 audit, CODE-7). Dropping them is the same kind of separate migration and waits for the owner's approval.

## 9b. Removed by the owner (2026-11-22): do not rebuild
- **The personal Inbox** (SPEC MVP 9): its screen, nav item, `g i` shortcut and routes are gone. Migration `20261122110000_trello_limits` turned every existing Inbox into an ordinary private board its owner keeps. The `boards.inbox_of` column stays (always null) until a later migration drops it with the owner's approval. This wins over SPEC.md.
- **The plan numbers in SPEC and in section 2's first draft**: replaced by the Trello-like limits in section 2.
