# Lanefold: status (checked against code and docs, 2026-11-03)

## Update: colour covers + card aging (2026-12-29, roadmap item 6). Read with the updates below.
- A card's cover is now an image OR one of ten fixed colours, never both. Its size is a strip (a band at the top of the card) or full (the card is the colour and shows only its title). The Cover button in the card panel and the quick menu's "Change cover" open the same picker: size, ten colours, the card's images, remove. Every change has Undo and writes a "changed the cover" activity row. The colours have light and dark shades, with ink checked to at least 4.5:1 in both.
- The Board view (swimlanes included) and the panel's top band show the cover. The Table view shows a colour dot before the title. Calendar, Timeline and the public share page are unchanged.
- Board settings has a **Card aging** switch, off by default and separate from stale reminders. When it's on, cards that have sat in a list for 7, 14 or 28 days look older on the Board view: a paler background, a faded cover and labels, stripes at the last step, and a "1w / 2w / 4w" badge that screen readers hear as "In this list for N days". Text never fades. Done cards and cards in the last list never age. The clock is the existing `lane_entered_at`.
- Migration `20261228120000_card_covers_aging` adds `cards.cover_color` (checked against the ten names), `cards.cover_full` and `boards.card_aging`. No new route: `PUT /cards/:id/cover` also takes `{color, full}`, and `PATCH /boards/:id` also takes `cardAging`. Copying a card, or copying it to another board, keeps its colour. Spec `features/card-covers-aging.md`; integration test `tests/integration/card-covers-aging.test.ts`.
- The shared popover now focuses without scrolling, so a popover opened while the card panel is still opening (the quick menu's "Change cover") no longer closes at once.
- The new strings are machine-translated in 19 catalogs and need the same native review as before.

## Update: card-level keyboard shortcuts (2026-12-29, roadmap item 8). Read with the updates below.
- On the Board view (swimlanes included) the keys act on the focused card, or else the card under the pointer while focus is on the page itself. In the open card panel they act on that card. `Enter` opens the card. `E`, `L`, `M` and `D` open the panel with the title, labels, members or due-date control ready. `Space` assigns or unassigns you (board only). `1` to `4` set the priority from urgent to low, and the card's own number again clears it. `[` and `]` move the card to the previous or next list, skipping folded lists. `Shift+↑/↓` move it one place in its list.
- Every change goes through the existing client actions and routes, with Undo, and moves are announced like drag moves. A moved card keeps the focus, so the next key acts on the same card. Keys never fire while typing, with a menu, popover or dialog open, during a drag, or with Ctrl, Cmd or Alt held. Read-only viewers get one polite note, and Space still scrolls for them and in the panel.
- The existing Settings › Appearance "Keyboard shortcuts" switch turns all of them off (WCAG 2.1.4). While it is on, a keyboard drag of a card starts with Shift+Space. The cheat sheet has an "On a card" group, and the key names on it are translated.
- No new route, no migration (spec `features/card-shortcuts.md`; tests `tests/card-keys.test.ts`).

## Update: Timeline view (2026-12-28, roadmap item 5). Read with the updates below.
- Board views in the toolbar: board, table, calendar, **timeline**. Dated cards are bars from start to due day under their list (one row per card, lists fold); a card with one date is a one-day marker; undated cards wait in an "Unscheduled" tray. Zoom Weeks / Months / Quarters with Today, kept per person per board.
- People who can write drag a bar to move it, its ends to change start or due, or a tray card onto a day; Space + arrows does the same from the keyboard. Each change is one `PATCH /cards/:id/details` (existing route: write access and the date order checked there) with one Undo; a due time moves with its day.
- No new route, no migration (spec `features/timeline-view.md`; integration test `tests/integration/timeline-dates.test.ts`).

## Update: swimlanes (2026-12-28, roadmap item 4). Read with the updates below.
- The Board view has **Group by** in its header: no grouping, assignee, label or priority. Grouped, the board shows one row per person, label or priority across the lists, with a row for cards that have none; board members, board labels and every priority get a row even when empty, unless "Hide empty rows" is on. Rows fold. The choice is kept per person per board on that device.
- Dragging a card into another row changes it (assigns or unassigns, adds or removes the label, sets the priority) through the existing bulk route, so the server checks write access and answers the exact inverse; one Undo takes back the change and the move. Ticking cards and reordering lists are off while grouped.
- No new route, no migration (spec `features/swimlanes.md`).

## Update: board activity feed (2026-12-28, roadmap item 3). Read with the updates below.
- On a board, the sidebar's Board group has **Activity** under Archived cards: a side panel listing every recorded change on the board, newest first, 30 at a time, as sentences with the card's title and list names. A row about a card still on the board opens it; the panel re-reads when the board changes. Comment text and emails never appear (spec `features/board-activity.md`).
- One new read route, `GET /boards/:id/activity` (read access; in the authorization matrix; integration test `tests/integration/board-activity.test.ts`). No migration: it reads the existing `activity` rows.

## Update: UI work (2026-12-23 to 2026-12-28, not roadmap items). Read with the updates below.
- Fixed sidebar (icon rail + workspace panel, `features/fixed-sidebar.md`); board views redesign (Dashboard, Workload heat map, Archive panel, `features/board-views-redesign.md`); boards page and the sidebar board menu (`features/boards-page.md`); settings redesign with the settings menu in the sidebar (`features/settings-redesign.md`); a new Lanefold mark and no screen title in the top bar (`features/brand.md`).

## Update: Chat removed (2026-12-25). Read with the updates below.
- Chat is gone: the Chat screen, the board chat, its routes, realtime channels, notifications kind, export lists and
  catalog strings, and its tables (migration `20261225100000_drop_chat` deletes every message; `20261225100100` rebuilds
  `attachments_unsent_idx`). `/app/chat` redirects to the boards. Card comments (@mentions, reactions, files) stay.
- The public site no longer promises chat; the post "Kanban and chat in one place" is taken down (redirect to `/blog/`).
- Lines below that mention chat describe how it was. Spec `features/remove-chat.md`.

## Update: Trello-like board UI, look + frame (2026-12-23, roadmap item 2b). Read with the updates below.
- Brand is blue (light `#1868DB`, dark `#669DF1`) everywhere: app, dashboard, public site, logo and icons; dark surfaces are neutral greys. Light is the default theme for everyone (saved "system" became "light"); dark, system and high contrast stay choices.
- Board: one 56 px header (name with rename, star, views, filter, select, faces, chat, Share, settings) replaces the top card and the floating bottom bar; solid light lists and white cards (dark: near-black lists, grey cards); labels are text pills that collapse to bars on click; card numbers hidden unless the board turns on "Show card numbers"; a filters-applied banner; a blue gradient when no background is chosen.
- Frame: 48 px top bar with a centred search field and a blue Create (new board); on a board the sidebar is a drawer behind the menu button.
- Still to do (polish PR): "lane" → "list" wording, photo backgrounds, card panel and list menu tweaks, deleting the old board CSS layers. Spec `features/trello-board-ui.md`.

## Update: Table view (2026-12-22, roadmap item 2). Read with the updates below.
- Board views: board, **table**, calendar (toolbar), dashboard, workload (sidebar). The Table view is back (decision D1): every open card as a sortable row, List / Due / Priority edited in place, custom field columns, ticks feeding the bulk bar, up to 1,000 cards (spec `features/table-view.md`). The line below that says "Table ... deleted" is history.
- One new read route, `GET /boards/:id/field-values` (in the authorization matrix; integration test `tests/integration/table-view.test.ts`). No migration.

## Update: platform email (2026-12-22, roadmap item 1). Read with the updates below.
- Every email the app sends goes through the platform's own email (`src/server/mail/deliver.ts`; spec `features/platform-email.md`): access approved, notification emails, the morning digest, billing alerts. No mail secret any more; the owner sets email up on the platform dashboard, and the `/dashboard` overview says what is missing.
- Invites are no longer emailed: the dialog offers "Open in my email app" (the inviter's own mail app) and the link. The Resend sender and webhook, the one-click unsubscribe page and route, the invite email job, "resend email" and the invite email caps are removed; `email_suppressions` and the invite email columns stay, unused.
- Background jobs: 15 lists, 10 schedules.

## Update: first browser check (2026-12-22). Read with the audit update below.
- The first browser check of `/app` is done: `QA-2026-12-22.md` (sign-up, board, drag, card panel, chat, automations, calendar, dashboard, workload, members all pass). The older "no browser QA of `/app` ever done" lines below are history.
- Fixed: the Offline banner pushed the board toolbar and chat composer off screen.
- Open, waiting for the template: realtime never connects (the token route answers 403 to the platform's helper), so the app polls. `docs/audit/upstream-issues.md` Issue 6.

## Update: audit fixes (2026-11-30). Read this first; it wins over every older line below.
- Committed: yes (166 commits on branch history at the audit). Not published: 64 Lanefold migrations wait for the owner's first Publish (`npx prisma migrate status` against live has the exact list).
- Typecheck: it was RED from at least 2026-11-23 (an unused `@ts-expect-error` in `tests/demo-login.test.ts`) although older lines below say "0 errors". Fixed 2026-11-30, and `npm run check` now runs typecheck, tests and build (`RUNBOOK.md` section 4).
- Board views in the app: board, calendar, dashboard, workload (`src/app/boards/views/view-switcher.tsx`). Table, timeline and swimlanes were built as files but never wired in; those dead files were deleted on 2026-11-30. Lines below that call them "built" are wrong.
- The personal Inbox was removed by the owner on 2026-11-22 (`HANDOFF.md` section 9b). Lines below that list `inbox/` are history.
- Flows, custom fields, recurring cards, card templates and share links are built (lines below that list them as missing are history). Card dependencies and time tracking were built and then removed by the owner (`HANDOFF.md` section 9).
- Masked emails: every admin who is not the owner sees `m•••@•••.com` (domain hidden) in the workspace member list AND in the dashboard's Users list (`routes/user-search.ts`, since 2026-11-30). The template's own `/admin/users` (managed code) still shows the domain; reported upstream.
- Plans: Trello-like limits since 2026-11-22 (`HANDOFF.md` section 2).
- Background jobs: 15 lists, 10 schedules (`RUNBOOK.md` section 8; `notify-retry` added since); `npm run platform -- jobs` says ok.

Evidence level: code reading plus the review docs listed in `RUNBOOK.md` section 12. No browser check of `/app` is recorded anywhere (`QA-CHECKLIST.md` is the owner's script). The unit and integration suites (`tests/integration/` runs only with `TEST_DATABASE_URL` set, against the local `lanefold_test` database) and `npm run build` were run locally on 2026-11-03 and passed (1675 tests on the final run; a few in-flight fixes may still be pending, see the lead's final run for exact numbers). `npm run typecheck` reported 0 errors on 2026-11-03 (a typed `Link`/`useNavigate` wrapper in `src/app/nav.tsx`; the integration harness json is typed `any`); see the 2026-11-03 final update below.

Migrations in `prisma/migrations/` not yet on the live database (9 by this doc's earlier record of what was applied; confirm with `npx prisma migrate status` against the live database before Publish): `20261102120928_lanefold_mvp`, `20261102124901_cards_board_open_idx`, `20261103051050_memberships_workspace_last_event`, `20261103053243_query_plan_indexes`, `20261103083657_drop_job_board`, `20261103090000_remove_job_permission`, `20261103100000_search_trigram`, `20261103100100_workspace_archive`, `20261103130000_account_deletion_cleanup`. The `drop_job_board` and `remove_job_permission` ones are destructive (the `jobs` table and the job permission go; the template's job board is gone), so Publish will wait for approval. Installed deps: dnd-kit (core, sortable, utilities), fractional-indexing. `@tanstack/react-virtual` and `marked` are approved but NOT installed. Nothing is committed.

| Phase | State | Evidence in code | Verified how |
|---|---|---|---|
| 0 Foundation | Built | `/app` host page, `src/app/shell.tsx`, `src/i18n/` (20 catalogs), workspaces and members tables, `src/server/workspaces.ts`, `entitlements.ts`, auth settings | Unit tests (i18n parity, permissions, codenames, errors); integration tests `workspaces`, `permissions` (integration ran green, see above); browser not checked |
| 0.5 Theme engine | Partial | `settings/appearance.tsx`, accent CSS, `tests/contrast.test.ts` | Unit contrast tests; visual-identity.md lists high-contrast, workspace brand enforce, font scale, radius and reduce-motion switches as not built; browser not checked |
| 0.7 Billing (sandbox) | Built, needs owner setup | `routes/billing.ts`, `payments-hooks.ts`, `jobs/sweeps.ts`, `/dashboard` Billing, Plan limits, Workspaces screens, `plan-limits.tsx`, migration `20261102120928_lanefold_mvp` | Unit `payments.test.ts`; integration `billing` (integration ran green, see above); checkout needs sandbox prices `pro-monthly` and `team-monthly` (not created per owner-actions.md); browser not checked |
| 1 Board core | Built | `routes/boards.ts`, `src/app/boards/*`, rev/changes sync, dnd-kit, undo, `cards_board_open_idx` migration | Unit `boards-state`, `client-logic`; integration `boards` (integration ran green, see above); drag (mouse, touch, keyboard, CSP) and RTL not browser checked |
| 2 Card panel and files | Built (uploads blocked) | `routes/card-detail.ts`, `src/app/cards/*` (checklists, comments, attachments) | Unit `files`; integration `card-detail` (integration ran green, see above); uploads need Storage pack (`E_STORAGE_NEEDS_PACK`); browser not checked |
| 3 Speed | Built (partial) | `routes/search.ts`, `palette/`, `my-day/`, `inbox/`, `shortcuts.tsx`, `onboarding.tsx`, `setup-checklist.tsx`; saved filters have a route and a filter-bar menu (`boards/saved-filters.tsx`) | Integration `search` (integration ran green, see above); UX audit items on these unconfirmed; browser not checked |
| 4 Collaboration | Built | `routes/members.ts`, `notifications.ts`, `src/app/members/*`, `notifications/bell.tsx`, join links, invites | Unit `members-rules`; integration `members` (integration ran green, see above); browser not checked |
| 4b Chat | Built | `routes/chat.ts`, `chat-extras.ts`, `src/app/chat/*`, pulse polling | Unit `chat-mentions`; integration `chat`, `chat-extras` (integration ran green, see above); browser not checked |

Notes (re-checked in code):
- Review SEC1 (private board creator 404) is fixed: `boards.ts` inserts a `board_members` admin row for the creator. SEC2 (chat in a read-only workspace) is fixed: `chat.ts` checks `ent.readOnly`.
- Done since the last check: the `/jobs` job-board pages, route, permission and dashboard screen are removed (no `src/pages/jobs/`; nothing left to `noindex`); trigram GIN indexes on `cards.title`, `cards.description_md`, `boards.name`, `users.name` (`20261103100000_search_trigram`, guarded: it creates nothing if `pg_trgm` is not allowed); workspace archive and restore, owner only, an archived workspace is closed to everyone, never hard-deleted (`20261103100100_workspace_archive`, `routes/workspace-settings.ts`); account deletion cleanup (`20261103130000_account_deletion_cleanup`: 25 foreign keys to `users`, triggers, a `file_deletions` outbox, hourly `file-cleanup` job in `src/server/jobs/files.ts`; deletion is blocked with `last_workspace_owner`, `paid_workspace` or `workspace_needs_action`).
- Still open: no browser QA of `/app` ever done; (typecheck is now clean, see the final update below); fonts under `public/fonts` are missing for ur, th and CJK; the in-app preflight screen for account deletion is being built (the server side exists); 19 catalogs need native-speaker review; UX, a11y, responsive and copy audit items were re-checked in code on 2026-11-03 (see the end of each audit doc: nearly all are fixed; what remains needs a browser or an owner decision).
- Memberships now have `workspace_id` and `last_event_at` (migration 20261103051050), which addresses the plan-sweep matching finding in `review-correctness-server.md` once published.

## Open decisions for the owner
The list of 12 is in `owner-actions.md`. Settled by implementation: delete-account Q1 to Q5 (recommended answers built), trigram index, workspace archive instead of delete, `/jobs` pages removed. Still the owner's call: viewer board override, Inter vs Plus Jakarta Sans, pricing-page prices, admin masked emails (domain leak), Storage pack, native-speaker review of 19 catalogs, commit before Publish, adding `typescript` as a devDependency, and whether `pg_trgm` is allowed on the live database (the migration is safe either way).

## Deferred phases (SPEC §15, unscheduled; run the team on the MVP about two weeks first)
- 5 Views: calendar, dashboard and workload are in the app; table, timeline and swimlanes were never wired in and their files were deleted 2026-11-30.
- 6 Power: custom fields, dependencies, recurring cards, templates.
- 7 Flows: builder UI, inline engine, scheduled batch job for reminders and recurring cards.
- 8 Migration and sharing: Trello import and CSV/JSON export are built; the public `/b/<token>/` page is built read-side only (see the update at the end): no way yet to create a link.
- 9 Marketing: pricing page, landing page, tests for both billing modes.
- 9b Language QA: catalog review, RTL pass (ar, ur, fa), CJK and Thai fonts, localized public pages.
- 10 Polish: PWA, virtualization, accessibility audit, empty states, error boundaries.
- 11 Invite emails: via a mail API owner secret, batched background job.
- 12 Notification emails: built 2026-11-04 (see the update at the end), opt-in.

## Update: parallel agent round (2026-11-03, late)
Supersedes the older lines above where they differ (preflight screen, typecheck, fonts, invite emails, Trello import and board views are built; see `CHANGELOG.md`, `RUNBOOK.md`).
- Integration tests ran against the local `lanefold_test` database after `prisma migrate deploy` brought it to the latest migration (it was missing the last three). All integration files pass.
- Fixed: `saved-filters` save answered 500 (`$queryRaw` on the void `pg_advisory_xact_lock`; now `$executeRaw`); a U+2028/2029 parse error in `src/server/mail/templates.ts`; three missing `errors.*` messages (`export_rate_limited`, `import_id_used`, `import_too_large`) in all 20 catalogs; seven `card-detail.ts` type errors; join links and invites granting admin outlive their maker (`members.ts`); generic checkout accepted `workspaceId`/`plan` metadata and had no signed-in rate limit (`checkout.ts`); invisible emoji reactions (`chat.ts`).
- Built: one-click "Make <name> owner" in the account-deletion preflight (no delete-workspace button: the DB trigger blocks archived workspaces too and there is no hard-delete route by design).
- New reviews: `review-security-4-chat.md`, `-members.md`, `-boards.md`, `review-performance-3.md`, `rtl-audit.md`. Audit docs re-checked against code.
- Open, from those reviews: Inbox-board assignee/mention visibility for workspace admins (`card-detail.ts` `seats()`); performance items 1 to 7; six RTL must-fix items (mirrored chevrons, overlay menu side, letter-spacing on Arabic, Urdu line-height); `typecheck` still reports about 410 errors outside `src/server` (router type registration, missing `MessageKey`s).
- The three new `errors.*` messages are translated by the assistant and need the same native review as the other catalogs.

## Update: final round (2026-11-03, end of day)
Supersedes older lines where they differ (typecheck, migration count, open items from the security 4 and performance 3 reviews).
- Typecheck: `npm run typecheck` now 0 errors (`src/app/nav.tsx` typed `Link` / `useNavigate` wrapper; harness json typed `any`). `npm run build` and the unit tests pass. The integration suite ran green against `lanefold_test` except items other agents were still fixing; exact counts: see the lead's final run (unverified here).
- Migrations: 13 for Lanefold now, 20 in all. New: `20261103170000_audit_actor_action_idx` (index `audit_events(actor_user_id, action, id DESC)` for the export rate limit; hand-written, `IF NOT EXISTS`). Not applied to the live database.
- Fixed (`review-security-5-boards.md`, `-chat.md`, `review-performance-4.md`, `QA-static-findings.md`): chat messages could link cards of private boards or another person's Inbox (card-link visibility, `chat.ts`); Inbox card people list, assign and @mention now use `seatFilter` so admins are not offered for a personal Inbox; `PATCH /labels/:id` is refused (409 `workspace_read_only`) in a read-only workspace; chat send and `/chat/pulse` reads run in parallel; `softLimited` does one cache read and one write; audit index above; error boundaries per region of the app; an import-export test was added; the pending import-export i18n file and `useIT` were removed (callers use `useT`; keys are in `en.json` and all 19 catalogs).
- `review-security-5-members.md`: no exploitable findings, no code changed. `review-bundle.md` exists (see the Bundle line below).
- New decisions for the owner (also in `owner-actions.md`): archiving a workspace does not cancel its paid subscription; notifications scan rows for users who lost access (needs a delete or mark-read rule); pricing amounts; whether the Free-for-all pricing note stays; the prerendered pricing page can show stale limits after plan-limit edits until the next build.
- Still open, low: invite-email job does not re-check the inviter's role at send time; `invites/:id/email` mismatch answer is a small oracle for non-inviter admins; export makes up to about 350 sequential queries per request (bounded); `sweepEndedMemberships` matches by the plan's own price key; QA-static-findings lists checklist/modal mismatches (board templates in "New board"), composer text not restored on failure, and a 60 s stale workspace member count.
- Still no browser QA of `/app`.

## Second and third round (2026-11-03)
Fixes from the later review passes. Test counts: see the final run line below. Anything marked unverified was not re-checked in code by the author of this note.
- Security 5 (`review-security-5-boards.md`, `-chat.md`, `-members.md`): chat messages can only link cards the sender may see (`chat.ts`); the Inbox card people list, assign and @mention use `seatFilter`; `PATCH /labels/:id` answers 409 `workspace_read_only` in a read-only workspace. Members/billing/mail/jobs: no exploitable findings, no code changed.
- Performance 4 (`review-performance-4.md`): chat send and `/chat/pulse` reads in parallel, cheaper `softLimited`, new index `audit_events(actor_user_id, action, id DESC)` (migration `20261103170000_audit_actor_action_idx`, not applied live). Open: notification scan for users who lost access, export about 350 sequential queries.
- Server correctness 3 (`review-correctness-server-3.md`): the invite-email job no longer re-sends invites already settled as `failed` when the job retries (test in `tests/invite-email-job.test.ts`).
- Client correctness 3 (`review-correctness-client-3.md`): the card panel error boundary is keyed by card id; Menu Tab returns focus to the trigger (`overlay.tsx`). The four QA-static open items are fixed (`QA-static-findings.md`).
- Board sync (`review-sync.md`): a stale delta no longer overwrites a finished local write (`writeGen`), position keys are bounded to 48 characters (`src/lib/position-key.ts`), reversed neighbours give no key, older deltas cannot move the rev backward, 403 stops polling. Not fixed: no rebalancing of an exhausted gap.
- Resilience (`review-resilience.md`): status-based error codes when the body has none, `Retry-After` kept on `ApiError`, a retry policy with backoff (mutations never retry), a lost session invalidates `['me']`, an offline banner. Open: unsent drafts in edit drawers are lost on forced sign-out.
- Render performance (`review-render-perf.md`): memoised dnd-kit lists, sensors and card faces on the board canvas. No windowing yet.
- Bundle (`review-bundle.md`): the CJK font CSS (about 255 KB raw, 82 KB gzip) now loads on demand only for zh, ja and ko (`src/i18n/index.tsx`). The review notes that a rebuild to confirm Vite emits it as its own async chunk was not run (unverified).
- Rules compliance 2026-11-03 (`review-rules-compliance.md`): the create-card dialog title error now sits under its field; comment, checklist and description-editor errors got ids and `aria-describedby`. All 31 forms carry `noValidate`.
- Mail hardening: reported by the lead; no separate document was found in `docs/product/`, so details are unverified here. The security 5 members review records that `sendMail` refuses CR/LF in the subject and malformed recipients, uses a fixed endpoint, manual redirects and an 8 s timeout, and never logs bodies, addresses or keys.
- RTL CSS pass (`rtl-audit.md`): physical padding shorthands changed to logical properties (`app.css`, `design.css`, `home.css`). The audit's must-fix items 1 to 6 (chevron and arrow flips, menu placement in RTL, letter-spacing, Nastaliq line height) are still listed as left; RTL needs a browser check.
- i18n: the pending import-export catalog file was merged into `en.json` and the 19 catalogs and `src/i18n/pending/` no longer exists; placeholder and plural checks found no problems (`i18n-qa.md`). 183 keys remain English in all 19 catalogs.
- Hygiene and migrations reviews (`review-hygiene.md`, `review-migrations.md`): no files fixed, no migration edited; the owner decisions are items 17 and 18 in `owner-actions.md`.

Final run 2026-11-03 (after the third round): `npm run typecheck` 0 errors, `npm run build` passes, `npx vitest run` with `TEST_DATABASE_URL` set to the local `lanefold_test` database: 124 test files, 1675 tests, all passed (about 7 minutes). No browser check of `/app` was done.

## Update: 2026-11-04
Supersedes older lines where they differ. Evidence: code reading only; no build, tests or browser were run while writing this.
- Built: public board page `/b/<token>/` (`routes/public-board.ts`, `src/pages/b/[token].astro`; uses `boards.share_token_hash` and `visibility`, no share-link table, plain-text descriptions); Phase 12 notification emails (job, route, `settings/notifications.tsx`, migration `20261104090000_notification_emails`, schedule every 15 minutes); timeline board view; admin masked email now masks the domain in `routes/members.ts`; export in keyset batches; quiet-board poll slowdown; notification cleanup on workspace member removal and an unread-count scan cap of 500; unsent-draft for the board-settings name; Trello blog post updated; all 19 catalogs have every key; guard tests extended (`guard-server-rules`, `authz-matrix`).
- Open, honest: (1) owner-side share links are built (`routes/board-share.ts`, `src/app/boards/share-link.tsx`, permission `site:board:share`; private boards are refused; no link expiry); (2) `src/platform/auth/admin.ts` has its own older `maskEmail` (managed, cannot be changed here); (3) notification cleanup was found only for workspace member removal, not for board-only removal or leaving a conversation; the unread count can undercount past 500 rows; (4) catalogs are machine-written, native review pending; (5) migrations 14 Lanefold (21 in all) not applied live, including `20261104090000_notification_emails`; (6) still no browser QA of `/app` or of `/b/<token>/`; (7) notification emails need `RESEND_API_KEY` and `MAIL_FROM` and have never sent a real email.
- Local DB: container `lanefold-pg` on port 5480, databases `lanefold` and `lanefold_test` (`RUNBOOK.md` section 3).

## Update: parallel agent round 2 (2026-11-04)
Supersedes older lines where they differ. Verified 2026-11-04: `npm run typecheck` 0 errors, `npm run build` passes, unit tests 99 files / 1230 tests pass. Integration suite NOT run this round; no browser check.
- Built: dashboard board view (`src/app/boards/views/dashboard*`; the weekly chart buckets by DUE week because cards have no completion timestamp); swimlanes "Group by" assignee, label or priority (`src/app/boards/swimlanes.tsx`, `swimlane-logic.ts`; dragging across rows does not change the card's fields; WIP badges show the whole lane's count); `/pricing/` now SSR, plan limits read at request time through the Site Cache (`pricing:plans`, 1 day, cleared by `PATCH /billing/plans/:plan`), new public route `GET /site-api/billing/public-plans` (listed in the guard test's public allowlist), prices shown only when the catalogue has them; archive dialog warns that billing continues; empty-state actions in inbox, notifications, chat, members; `content-visibility: auto` on board cards, notification rows and chat messages (look for clipped shadows in a browser); PWA manifest and icons (no service worker on purpose).
- Already done, so the "Still open, low" list above is stale: invite-email role re-check, 404 for non-inviters on `invites/:id/email`, `sweepEndedMemberships` by `workspace_id`; the six RTL must-fix items (guarded by `tests/rtl-contract.test.ts`). Export's ~350 queries is the 5,000-card worst case and stays.
- Not done: custom fields, dependencies, recurring cards, flows (need migrations); notification cleanup for board-only removal or leaving a chat (no such route exists yet; add `notification.deleteMany` in the same transaction when one is added); no service worker.
- New strings (swimlanes, dashboard) are machine-translated in 19 catalogs and need the same native review; pricing `freeNote` is English only.

## Phase 9, 9b, 10 sweep (2026-11-04, static)
- Phase 9 marketing: re-checked home, `/pricing/`, SEO titles and descriptions, sitemap and both billing-mode tests (`tests/marketing.test.ts`, `pricing-live.test.ts`); already complete, nothing missing found. Phase 9b fonts for ur/th/CJK/bn/hi already ship (`public/fonts`, `i18n-fonts.test.ts`); no new translations made.
- Phase 10: `@tanstack/react-virtual` is now installed (one `npm install`, lockfile updated). Used only by the board Table view through `DataTable`'s optional `virtualize` prop (`src/portal/ui/table.tsx`, `virtual-rows.ts`): lists under 100 rows render whole; longer ones scroll inside a 70vh region with a pinned header and spacer rows. Not used on the dnd board canvas.
- Not virtualized on purpose: the notifications list (grown only by "Load more" in a small popover) and chat history (variable-height rows plus bottom-pinning and scroll-anchor logic that cannot be checked without a browser; risk outweighs the gain).
- Empty states and error boundaries exist (`error-boundary.tsx`, `region-boundary.tsx`); a11y-audit-2 items that need no browser were already fixed.
- Verified: `npm run typecheck` 0 errors; `vitest run` of virtual-rows, marketing, pricing-live and i18n-fonts passed. NOT verified: the virtualized table in a browser (scroll, row heights on phone card layout, sticky header look), `npm run build`, full suite.
