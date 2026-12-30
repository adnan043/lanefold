# Lanefold runbook

Facts below were checked against the code on 2026-11-03; sections 3, 3b, 3c, 3d, 4, 6, 7, 8 and 10 were corrected against the code on 2026-11-30 (audit fixes). Env var values are never written here, only names.

## 1. What Lanefold is
A kanban app (chat was removed on 2026-12-25: `features/remove-chat.md`), on ONE Astro + Cloudflare Worker project (Hono is the only backend, Postgres via Prisma is the Site Database). The product lives at `/app/*` (host page `src/pages/app/[...path].astro`). The platform admin lives at `/dashboard` (React SPA in `src/portal/`). Public pages: `/`, `/about/`, `/pricing/`, blog, `/account/*`. Specs: `SPEC.md`, later decisions `HANDOFF.md` (wins), look `visual-identity.md`. `AGENTS.md` wins over all.

## 2. Repo map
| Path | What |
|---|---|
| `src/app/` | The product SPA: `AppRoot.tsx`, `routes.tsx`, `shell.tsx`, `queries.ts`, `api.ts`, `workspace.tsx`, `onboarding.tsx`, `shortcuts.tsx`, `plan-limits.tsx`, `templates.ts`, `board-state.ts`, `use-board-sync.ts` (board polling). Folders: `boards/` (board screen, canvas, lanes, cards, dnd, composers), `cards/` (card panel, checklists, comments, attachments, pickers), `chat/` (conversations, messages, composer, mentions, pulse polling), `my-day/`, `members/` (members screen, invite modal, resend-email modal, join screen), `notifications/` (bell), `palette/` (Cmd+K), `import-export/` (Trello import strings), `settings/` (workspace, billing, appearance, language, import-export, account with the delete-account preflight). |
| `src/server/app.ts` | Mounts all Hono routes under `/site-api`. |
| `src/server/routes/boards.ts` | Workspaces list/create, boards, stars, `/boards/:id/rev` and `/changes` (sync), lanes, cards (create, patch, move, archive, restore). |
| `.../card-detail.ts` | Card detail, details patch, activity, people, labels, assignees, checklists and items, comments, attachments (link, upload, complete, view, rename), cover. |
| `.../chat.ts` | `/chat/pulse`, conversations (channels, groups, DMs, board chat), messages (send, edit, delete), read marks, mute, reactions, pins. |
| `.../chat-extras.ts` | One conversation detail; workspace member search for mentions. |
| `.../members.ts` | Members list, role change, remove, leave, join links, invites (optionally emailed), resend a failed invite email, accept invite. |
| `.../workspace-settings.ts` | Rename workspace, transfer ownership, archive and restore (owner), archived list, user preferences. |
| `.../account-preflight.ts` | `GET /site-api/account/delete-preflight`: what blocks deleting the signed-in person's account (`last_workspace_owner`, `paid_workspace`, `workspace_needs_action`) and what would be removed or kept anonymous. Own data only, read-only. Shown at `/app/settings/account`. |
| `.../import-export.ts` | Trello import (dry run, start, cards in chunks) and board export as JSON or CSV. |
| `.../saved-filters.ts` | Saved filters of a board (list, create, rename, delete). |
| `.../notifications.ts` | Notification list, unread count, read, read-all. |
| `.../search.ts` | Workspace search and My Day (the personal Inbox was removed 2026-11-22). |
| `.../billing.ts` | Workspace billing, plan checkout, `billing/mine`, owner-only settings, plan limits, all-workspaces list. |
| `.../checkout.ts`, `site.ts` | Template: generic checkout, memberships, site info. The job board route is removed. |
| `src/server/workspaces.ts` | Workspace/board access (`membership`, `requireWorkspaceRole`, `boardAccess`). |
| `src/server/entitlements.ts` | THE only place deciding limits (see section 6). |
| `src/server/permissions.ts` | Platform-admin permission catalogue. |
| `src/server/payments-hooks.ts` | Records orders/memberships, `applyWorkspacePlan`. |
| `src/server/{notifications,general-channel,card-faces,validation}.ts` | Notification writer, default "general" channel, card summary shapes, shared validators. |
| `src/server/background.ts`, `src/server/jobs/` | Wires every list to its handler. Scheduled handlers (`index.ts`), sweep logic (`sweeps.ts`), stored-file cleanup (`files.ts`), invite email sending (`invite-email.ts`), paging/retention constants (`logic.ts`). |
| `src/server/mail/` | `send.ts` (provider-agnostic sender, Resend-compatible API, 8 s timeout, never logs address or key) and `templates.ts` (invite email in 20 languages, link builder). |
| `src/portal/` | `/dashboard`: overview, users, roles, activity, account, plus Billing, Plan limits, Workspaces (`screens/`; the Jobs screen is removed), and the UI kit `ui/` (incl. `command`, `popover`, `chips`). |
| `src/i18n/` | `core.ts`, `resolve.ts`, `format.ts`, `errors.ts`, `locales.ts`, `meta.ts`, `messages/*.json`: 20 catalogs (en plus ar bn de es fa fr hi id it ja ko pt ru sw th tr ur vi zh). |
| `src/pages/`, `src/styles/`, `src/content/` | Public pages, CSS, site words and blog. |
| `src/platform/**`, `docs/agent/**` | Managed by the platform. Never edit. |
| `prisma/` | `schema.prisma`, `migrations/` (7 from the template, already live; every later folder is new for Lanefold and not yet live; list them with `ls prisma/migrations`, confirm with `npx prisma migrate status`; details and risk in section 3c). Never edit an applied migration. |
| `tests/`, `tests/integration/` | Unit and integration tests. |

## 3. Run locally
- Postgres runs in Docker (container `lanefold-pg`, port 5480, databases `lanefold` and `lanefold_test`); `docker start lanefold-pg` if it is stopped (it listens on `localhost:5480`). Both databases need `npx prisma migrate deploy` after every new migration folder (the newest is listed by `ls prisma/migrations`; `npx prisma migrate status` names what is pending); run it once per database by pointing `DATABASE_URL` at it for that one command. Never run integration tests against `lanefold`: they empty the tables.
- `.env` (git-ignored, never commit, never print) holds: `SITE_URL`, `DATABASE_URL`, `JWT_SECRET`, optional `SITE_KEY`, `SITE_PREVIEW`. Email needs no secret: it is the platform's own (section 8b). Template: `.env.example`.
- Nobody becomes owner locally. Sign up at `/account/register/` (the code prints in the dev server output), then `npm run dev-admin -- <that address>` makes that account an admin of the LOCAL database. On the live site the owner comes ONLY from "View as admin" in the platform dashboard (`AGENTS.md`). `SITE_OWNER_EMAILS` is read by nothing in `src/` or `scripts/` (checked 2026-11-30): setting it does nothing.
- Apply the schema: `npx prisma migrate deploy` (against the `DATABASE_URL` database).
- Start: `npm run dev` (runs `prisma generate` then `astro dev`). In the editor the Preview already runs this: do not start a second dev server. Build: `npm run build`.
- Always read env through `config` (`src/platform/config.ts`), server side only.

## 3b. Environment and owner secrets (names only, checked 2026-12-03)
Read only through `config` (`src/platform/config.ts`) and `config.ownerSecret('NAME')`. Nothing else is required to run or Publish. There is no owner-email setting: the owner opens the admin with "View as admin" in the platform dashboard (the only way in; `SITE_OWNER_EMAILS`, named in older notes, is read by nothing).
| Name | Who sets it | Needed for | If missing |
|---|---|---|---|
| `SITE_URL` | platform (plain var) | the site's own address, canonical URLs, links in emails | the platform's own `/site-api` calls fail |
| `DATABASE_URL` | platform (secret) | the Site Database | every route answers 503 `site_database_disabled` |
| `JWT_SECRET` | platform (secret) | sign-in tokens; the keyed IP hashes of rate limits and the public board page; read-only fallback for unsubscribe links and suppression hashes made before the email key (`src/server/email-key.ts`: new ones use a random key kept in `app_secrets`, so a rotation no longer breaks them) | auth answers 503 `auth_not_configured` |
| `SITE_KEY` | platform (secret) | relayed account emails, and the app's own emails through the platform (`sendEmail`) | no email goes out |
| `SITE_PREVIEW` | platform, editor Preview only (`1`) | Preview behaviour (no mail, no `X-Frame-Options`) | n/a |
| email set up on the platform | owner, platform dashboard (Plugins → Email: a sending domain; the app's Plugins tab: its sender) | access-approved emails, notification emails, the morning digest email, billing alert emails | nothing is emailed; the `/dashboard` overview tells the owner why (`app_settings.email_problem`) |
| Storage and a pack | owner, platform Storage tab | file uploads | uploads answer `E_STORAGE_NEEDS_PACK` |
| sandbox prices `pro-monthly`, `team-monthly` | owner, `npm run platform -- prices add ...` | plan checkout | billing says "Payments are not set up yet" |
**Changing `JWT_SECRET`** also changes every outgoing webhook's signing secret (they are derived from it,
`docs/product/features/webhooks.md` "Signing"). Receivers then refuse every request and each endpoint turns itself
off after 20 failures in a row. After a change, ask each workspace's owners or admins to open Settings › Webhooks,
rotate each webhook's secret and give the new one to its receiver, then turn the webhook back on.

The server reads no owner secret (`config.ownerSecret`) any more: email is the platform's own (since roadmap item 1, 2026-12-22). Never put a secret's value in `.env`, a doc, a log or git.

## 3c. Migrations: order, repeat-safety, destructive ones (checked 2026-11-04)
Order: every folder sorts after the previous one by name (lexicographic = chronological); verified for all folders present. `prisma migrate status` on local `lanefold_test` (read only) listed all but the newest as applied; the live database has only the 7 template migrations.
| Class | Migrations | Repeat-safe if run by hand? |
|---|---|---|
| Template, already live | `init`, `site_auth`, `seed_roles`, `job_deliveries`, `account_security`, `sign_in_codes`, `payments` | n/a, never edit |
| Plain CREATE, atomic (BEGIN/COMMIT, Prisma records once; NOT repeat-safe) | `lanefold_mvp`, `cards_board_open_idx`, `memberships_workspace_last_event`, `query_plan_indexes`, `workspace_archive`, `workspace_removals`, `invite_email_status`, `lane_prefs`, `custom_fields` | No, and it does not matter: one transaction each, they cannot half-apply |
| Written to be repeat-safe (`IF NOT EXISTS` / guarded `DO`) | `search_trigram` (guarded, swallows errors: verify the 4 `*_trgm_idx` indexes exist), `chat_thread_index`, `audit_actor_action_idx`, `notification_emails`, `card_dependencies`, `recurring_templates`, `flows` | Yes |
| Destructive | `drop_job_board` (`DROP TABLE jobs`, rows lost; no BEGIN/COMMIT, one statement is atomic), `remove_job_permission` (deletes permission `site:job:manage` and its role grants), `account_deletion_cleanup` (deletes memberless workspaces, orphan rows, queues their files for deletion; adds 25 foreign keys to `users` and triggers that make "delete user" refuse owners of shared or paid workspaces; not repeat-safe) | n/a. Publish waits for approval; snapshot first |
Lock notes: `account_deletion_cleanup` holds locks on `users` until commit; `audit_actor_action_idx` and the trigram builds briefly block writes on their tables. Pick a quiet time.
**Released migrations are never edited (DATA-8).** A migration that has run anywhere (live, a customer, a teammate's database) stays byte for byte as it is; every change is a NEW migration, safe for the previous version's code too. Wrap every new multi-statement migration in `BEGIN;` … `COMMIT;`, and build an index on a big table alone in its own migration with `CREATE INDEX CONCURRENTLY` (no transaction). Seven older migrations have no BEGIN/COMMIT and are left as they are (editing them is the bigger risk): `20261103083657_drop_job_board`, `20261103100000_pending_sign_ups`, `20261103110000_sign_up_by_address`, `20261104170000_share_link_expiry`, `20261118120000_plan_member_limits`, `20261118160000_notifications_seen`, `20261120090000_inbox_per_workspace`. `20261118140000` and `20261120090000` also drop and rebuild a unique constraint without CONCURRENTLY; fine on today's small tables.
Developer rule: every `prisma migrate dev --create-only` proposes dropping 26 foreign keys to `users` and the 4 trigram indexes; delete those lines from the generated SQL. Never edit an applied migration. New migrations are timestamped after the last one; do not reuse a timestamp.
Newer folders (each reviewed read-only on 2026-11-04): `lane_prefs` (new table, FK to `lanes` cascade, no FK to `users`), `custom_fields` (3 new tables, cascades from boards and cards), `card_dependencies` (2 counters on `cards` with default 0, new table, guarded), `recurring_templates` (tables `card_recurrences` and `card_templates`, guarded), `flows` (new table with a CHECK on trigger kind, guarded). All additive, none destructive.
Share-link expiry had no migration folder on 2026-11-04 (it may reuse `boards` columns, check `schema.prisma`); if one appears, read it and add it to the table above. The owner guide `OWNER-PUBLISH-GUIDE.md` section 4b lists what the owner must do for each.

## 3d. Other pre-Publish checks (2026-11-04)
- `public/_headers` vs `src/platform/headers.ts`: same six headers and values (`nosniff`, `Referrer-Policy strict-origin-when-cross-origin`, `Permissions-Policy camera=(), microphone=(), geolocation=(), payment=()`, `COOP same-origin`, `X-Frame-Options DENY`, `HSTS max-age=15552000`). The only difference is intended: the Worker omits `X-Frame-Options` and HSTS in the editor Preview. `/fonts/*` is cached for a year in `_headers`; the build adds the `/_astro/*` rule.
- `background.json` vs `src/server/background.ts` (2026-11-30): every list has a handler, named by a literal key so `npm run platform -- jobs` sees it ("background.json: ok"); `tests/background-handlers.test.ts` checks the same. The full list is section 8. (The 2026-11-04 gap, no list for recurring cards and daily flows, is closed: `recurring-cards` and `flows-daily` exist and are scheduled hourly.)
- Dependencies: `@tanstack/react-virtual` IS now installed (Table view windowing); `marked` is not. The owner approved both in SPEC; nothing to confirm.

## 3e. After any database restore: re-apply erasures and opt-outs (DATA-7, 2026-12-03)
A restore from a backup brings back every account deleted since that backup (with its solo workspaces) and forgets every
"don't email me again", bounce and complaint since then. Both are kept in `restore_ledger` (migration
`20261203220000_restore_ledger`, filled by triggers on `users` and `email_suppressions`; `src/server/restore-ledger.ts`).
The ledger lives in the same database, because the platform offers no store outside it for data (`docs/agent/files.md`
"Not for: data (use the Site Database)"; AGENTS.md: no KV/R2/D1/bucket of our own): a restore rolls the ledger back too.
So the copy that survives is the file the owner downloads. Permission `site:restore:manage` (owners; no default role).
1. **Before restoring** (the live database still answers): `/dashboard/users` → "After a restore" → **Download the
   ledger**. Keep `lanefold-restore-ledger-<date>.json` (ids, creation times and keyed address hashes only; no names,
   no addresses). If the live database is gone, use the newest copy you have and say so in the incident notes: deletions
   and opt-outs after that copy cannot be re-applied. A weekly download is the cheap insurance.
2. **Restore**, then publish the code that matches the restored data (the ledger routes need migration `20261203220000`).
3. **Right after**: same card → choose the file → **Apply the ledger**. It sends 100 entries at a time; the result says
   how many accounts were deleted again, how many were already gone, which opt-outs were put back or lifted, and lists
   accounts the database refuses to delete now (e.g. the person is again the last owner of a shared workspace). Fix those
   in the admin and apply the same file again: it is repeat-safe (a deleted account stays deleted, a present opt-out
   changes nothing).
4. Before sending any campaign or digest after a restore, step 3 must be done.
Rules the replay keeps: an erasure deletes only an account whose id AND `created_at` both match (an id given to someone
new after the restore is never touched); it goes through the normal deletion trigger (the same cascades as the first
time); opt-out entries from a file made under another email key (`app_secrets` `email-links-v1`) are skipped and
reported (their hashes would match nobody). Erasures from before 2026-12-03 are not in the ledger (no row was left to
copy; the site was not live). Drill (regression test): `tests/integration/restore-ledger.test.ts` deletes an account and
opts an address out, restores the rows as a backup would, replays the ledger and checks both are gone again.

## 4. Tests
- Unit: `npm test` (runs `prisma generate` then `vitest run`). Integration tests run only when `TEST_DATABASE_URL` is set, otherwise they are skipped. The full suite last ran green apart from the items noted in `review-*.md`.
- Integration steps (names only, never print values): (1) make sure the `lanefold_test` database exists on the Docker Postgres; (2) in your shell, set `TEST_DATABASE_URL` to a connection string for `lanefold_test` (same server and credentials as `DATABASE_URL`, database name `lanefold_test`); (3) run `npx prisma migrate deploy` once with `DATABASE_URL` temporarily pointing at that database (so it has every migration, including the newest); (4) run `npm test`. Do not `echo` or `cat` `.env` or these variables. The suite EMPTIES the tables of that database, so never point it at `lanefold`. Files run one after another (`fileParallelism: false`). A new table must be added to the `TRUNCATE` in `tests/integration/support/harness.ts`.
- Files: `tests/integration/*.test.ts` and `tests/*.test.ts` (units).
- Typecheck: `npm run typecheck` (`tsc --noEmit`). It was RED from at least 2026-11-23 to 2026-11-30 (one unused `@ts-expect-error` in `tests/demo-login.test.ts`) and nothing noticed, because `npm run build` never typechecks. Since 2026-11-30 `npm run check` runs typecheck, tests and build in that order (`tests/release-gate.test.ts` pins it): run `npm run check` before every Publish. There is no CI (the platform refuses `.github/workflows`) and no ESLint config, so the 31 `eslint-disable` comments in the code are inert.
- Dependencies installed for the product: `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities`, `fractional-indexing`. `@tanstack/react-virtual` is installed (Table view); `marked` is approved but NOT installed.

## 5. Data model (`prisma/schema.prisma`, 997 lines, tables are `@@map` snake_case)
- Auth (template): `User`, `Role`, `Permission`, `RolePermission`, `UserRole`, `RefreshToken`, `PasswordReset`, `EmailVerification`, `SignInCode`, `LoginAttempt`, `EmailChange`, `RecoveryCode`, `AuditEvent`, `AuthState`.
- Platform glue: `JobDelivery`, `PaymentEvent`, `Order`, `Membership` (subscriptions), (the `Job` job board model is dropped).
- Workspaces: `UserProfile`, `Workspace` (plan, memberLimit, memberCount, storageUsedBytes, graceUntil), `WorkspaceMember` (role), `WorkspaceInvite` (also the invite email state: `email_status`, `email_queued_at`, `email_sent_at`, `email_attempts`; never the address), `WorkspaceJoinLink`, `WorkspaceRemoval` (when someone left, so an older link cannot bring them back).
- Boards: `Board` (has a rev counter for sync), `BoardMember` (per-board override), `BoardStar`, `Lane`, `Card`, `CardMember`, `CardWatcher`, `Label`, `CardLabel`, `Checklist`, `ChecklistItem`, `Comment`, `CommentMention`, `Attachment`, `CardLink`, `Activity`, `Notification`, `SavedFilter`.
- Chat: `Conversation`, `ConversationMember`, `Message` (per-conversation `seq`), `MessageReaction`, `MessageMention`, `MessageCardRef`.
- Cleanup: `FileDeletion` (outbox of stored files to delete, filled by account deletion and cleanup triggers).
- Billing config: `AppSettings` (one row: billing mode, grace days, maintenance message), `PlanLimit`.
- Rules: `workspace_id` in every `where`; not a member or missing means 404; keyset paging only.

## 6. Permissions, roles, entitlements
- Two layers. (a) Platform permissions (`src/server/permissions.ts` `CATALOGUE`): `site:workspace:read` (admin, audited), and owner-only `site:billing:manage`, `site:plans:manage`, `site:maintenance:manage`, plus core ones (users, roles). Gate with `requirePermission`, never on a role slug. (b) Workspace roles (`workspaces.ts`): viewer < member < admin < owner; nobody can grant `owner` (use transfer); the last owner cannot leave. Board access can be overridden per board (`BoardMember`) and boards can be private.
- Entitlements (`entitlements.ts`): `getEntitlements(db, workspaceId)` is the only reader of `plan_limits`, `app_settings` and `workspaces.plan`. Billing mode `PAID` (default, per HANDOFF) enforces plan limits; `FREE_FOR_ALL` unlocks everything with only safety caps (500 members, 100 MB per file, 200 GB, 200 flows). Over a limit: grace until `grace_until` (default `grace_days` 14), then READ-ONLY (writes refused, reads work). It heals itself under the limit; nothing is deleted. Safety cap of 500 live cards per lane.
- Seeded plans (since migration `20261122110000_trello_limits`, 2026-11-22): free 10 members / 10 open boards / 10 MB per file / 250 flow runs a month; pro 500 members (= the safety cap, shown as unlimited) / unlimited boards (capped at 1,000 open) / 250 MB per file / 1,000 flow runs (`pro-monthly`); team the same with unlimited flow runs and the audit log (`team-monthly`). No storage limit on any plan. Owner edits them in `/dashboard` Plan limits; the live numbers are the `plan_limits` rows.

## 7. Billing (sandbox only, no real money)
- Flow: Billing screen (`/app` settings or `/dashboard/billing`) > `POST /site-api/workspaces/:id/billing/checkout` (admin of that workspace; price from `plan_limits.price_key_monthly`, `customerRef` = `userId:workspaceId`) > platform checkout page (`/checkout/?id=`) > the platform's signed membership event calls `onMembershipChanged` > `applyWorkspacePlan` sets `workspaces.plan` and starts grace if the new plan is smaller. Nightly `plan-sweep` is the backstop for ended subscriptions.
- Owner steps: (1) create sandbox prices `npm run platform -- prices add --key pro-monthly ...` and `--key team-monthly ...` (see `docs/agent/payments.md`); until both exist, billing shows "Payments are not set up yet" and checkout answers 404 `e_price_not_found`. (2) Turn on Storage and a Storage pack (uploads answer `E_STORAGE_NEEDS_PACK` before). (3) The owner opens the admin with "View as admin" in the platform dashboard (nothing to set). (4) Move the owner's own test workspace to Team via the sandbox checkout. Show `TestModeBadge` wherever checkout appears. Going live later = connect a gateway.

## 8. Background jobs (`background.json`; wired in `src/server/background.ts`, handlers in `src/server/jobs/`)
17 lists, 10 of them scheduled (checked 2026-12-29 against `background.json`; `npm run platform -- jobs` prints "ok (17 list(s), 10 schedule(s))"; `tests/background-handlers.test.ts` checks this table names every list).
| Job | Schedule (UTC) | What |
|---|---|---|
| `notification-emails` | every 5 min | Email mentions and assignments to people who switched it on. |
| `flows-daily` | hourly | Run today's due-date Flows. |
| `recurring-cards` | hourly | Make the next copy of repeating cards that are due. |
| `morning-digest` | every 15 min | Make the morning digest (bell, and email when mail is set up) of people who turned it on. |
| `due-reminders` | every 5 min | Remind assignees and followers of cards and checklist items due soon (the day before, or the reminder picked with a due time). |
| `file-cleanup` | hourly (`src/server/jobs/files.ts`) | Delete stored files listed in the `file_deletions` outbox. Stops after 35 s and continues next run; skips with a log line when `SITE_URL` is empty. |
| `plan-sweep` | daily 04:00 | Workspaces whose paid membership ended go back to `free`. |
| `grace-sweep` | daily 04:20 | Start or clear over-limit grace periods. |
| `old-data-cleanup` | hourly, data `{inviteDays: 30, notificationDays: 90, auditDays: 365, boardExitDays: 30}` | Delete old invites, join links, read notifications (unread after 180 days), expired sign-in rows, security-log rows older than 365 days and card board-move rows older than 30 days, in batches within a time budget. Card activity is kept for the life of its board. |
| `stale-cards` | daily 05:00 | Remind people of cards that sat too long in one lane. |
| `access-request-emails` | not scheduled; sent when a board access request is approved | Email the person who asked. |
| `due-reminder-at` | not scheduled; nothing sends it any more | Kept only to finish timed-reminder jobs queued before `due-reminders` took them over (`jobs/due-reminders.ts`). |
| `flow-events` | not scheduled; sent after a bulk move of more than 20 cards on a board that has a Flow for it (`src/server/after-response.ts`) | Run those Flows on the job runner (60 s, retried, visible in the Jobs tab) instead of after the answer. |
| `notify-retry` | not scheduled; sent when a notification a route made after its answer failed (`src/server/after-response.ts`) | Make that one notification again (retried by the platform). |
| `billing-alert-emails` | not scheduled; sent when a billing alert is recorded (`src/server/billing-alerts.ts`) | Email the alert (ids only) to the address saved on the dashboard's Billing screen; a problem is shown on the alert (`src/server/jobs/billing-alert-email.ts`). |
| `webhook-deliveries` | not scheduled; armed by card changes (at most one job now and one two minutes ahead per minute, `src/server/webhooks/deliver.ts`), and by retries | Send outgoing webhooks that are due: signed POSTs, 10 s timeout, retries about a day, an endpoint turned off after 20 failed deliveries in a row. The hourly `old-data-cleanup` also deletes delivery rows older than 14 days and arms a job for anything overdue. |
| `workspace-export` | not scheduled; sent by `POST /workspaces/:id/export` (Team plan, owners and admins, 3 a day per workspace) | Writes one JSON file of the workspace to platform storage (private), then a second job of the list emails the requester a link to Settings › Import and export. Bounded: 30 MB, 50,000 cards, 22 s of work, then the file ends with `truncated`. The hourly `old-data-cleanup` deletes exports after 7 days (a trigger hands the file to `file-cleanup`). `src/server/workspace-export.ts`. |
Handlers are idempotent and bounded (keyset pages and a time budget inside the 60 s run). Check with `npm run platform -- jobs`. Work a route does after its answer (`afterResponse`) logs a failure as `E_AFTER_RESPONSE_FAILED <label>`; search the Worker log for that code.

## 8b. Email (the platform's own; roadmap item 1, 2026-12-22)
- Every email the app sends goes through the platform's `sendEmail()` via `src/server/mail/deliver.ts`, transactional, from a background job: access approved (`access-request-emails`), notification emails (`notification-emails`), the morning digest (`morning-digest`) and billing alerts (`billing-alert-emails`). Keys come from our own ids; no address in a key, tag, metadata or log line. Bounces and complaints are the platform's to skip. The editor Preview and local development send nothing (test answers).
- A problem the owner must fix (`not_set_up`, `no_emails`, `domain_not_verified`, `paused`, `trial_recipient`) is saved on `app_settings.email_problem` and shown on the `/dashboard` overview (`GET /site-api/email/setup`, `site:maintenance:manage`); it clears after a run in which an email went. Busy answers retry with the same key; email not set up or today's limit stops the run and leaves the rest for the next one.
- Invites are NOT emailed (the platform's email may only go to an address its owner gave the app). `POST /workspaces/:id/invites` and `POST /boards/:id/invites` answer `message: {subject, text}` once; the dialog's "Open in my email app" opens the inviter's own mail app with it (`src/app/members/invite-text.ts`). The `workspace_invites.email_*` columns and the `email_suppressions` table stay, unused.
- Turning notification emails or the digest off is Settings → Notifications; every such email links there (no unsubscribe link of our own: `docs/agent/email.md`).

## 9. Polling (no WebSockets) and its cost
| What | Interval | Route |
|---|---|---|
| Board sync (`use-board-sync.ts`) | about 5 s, only visible tab; 10 to 15 s on a quiet board, 30 to 60 s when nobody is at the screen; backs off to 60 s on errors; jitter | `GET /boards/:id/changes?since=<rev>` directly (an empty delta from one access read when nothing moved) |
| Chat pulse (`chat/api.ts`) | about 3 s with a chat open and active, 12 s after 60 s idle, 30 s otherwise or on error; hidden tab pauses | `GET /chat/pulse` |
| Notification bell | 30 s, visible tab, refetch on focus | `GET /notifications/unread-count` |
Review estimate (review-performance.md): a user with a board and chat open costs about 40 to 45 queries per minute, linear in users; no ETag/304 anywhere.

## 10. Publish flow (from `docs/agent/publishing.md`)
The OWNER publishes from the editor (agents cannot). Prepare, Build (`npm ci`, `npm run build`), Migrate (pending migrations on the live Site Database; a failure keeps the old version live; destructive SQL waits for approval), Deploy, Live. Rollback = redeploy an earlier deployment (migrations stay applied, so keep them backward-compatible). **Rollback across the first Lanefold Publish has never been tried**: no one has run the template build on a database with the Lanefold migrations applied. Treat the first Publish as one-way; the database snapshot taken before it is the only real undo. Before saying done: `npm run build`, `npm test` (with `TEST_DATABASE_URL`), Preview check, `review.md`. Never edit `wrangler` config, never commit `.env`.

## 11. Known gaps and open decisions
The review docs (section 12) hold the findings; the owner's decision list (12 items with recommended answers) is in `owner-actions.md`. Re-checked in code: SEC1 (private board creator) and SEC2 (chat in read-only workspace) are fixed. Now done: `pg_trgm` trigram indexes (guarded migration), workspace archive/restore (owner only, no hard delete), account deletion cleanup (foreign keys, triggers, `file_deletions` outbox, blocked codes `last_workspace_owner`, `paid_workspace`, `workspace_needs_action`), `/jobs` removed. Also done: the account-deletion preflight (`GET /site-api/account/delete-preflight`, screen at `/app/settings/account`), Trello import and JSON/CSV board export (`routes/import-export.ts`, `/app/settings/import-export`), invite messages (section 8b). Still open: browser QA never done, polling has no ETag, Plus Jakarta Sans not adopted (Inter is used).

## 11b. Added 2026-11-04 (checked in code)
- Public board `GET /site-api/public/boards/:token` (`routes/public-board.ts`) and page `/b/<token>/`; owner-side link routes are not built yet (`routes/board-share.ts` missing).
- Notification emails: list `notification-emails`, schedule every 15 minutes, `GET/PATCH /site-api/notification-email`, settings screen `settings/notifications.tsx`; sent through the platform's email (section 8b); off per person by default.
- Board sync polls at 5 s, then 10 s after about 12 unchanged polls and 15 s after about 40 (`idleBaseMs`).

## 12. Docs index (`docs/product/`)
| File | Purpose |
|---|---|
| `SPEC.md`, `HANDOFF.md`, `visual-identity.md` | What to build; later decisions (win over SPEC); look and feel |
| `STATUS.md`, `owner-actions.md`, `RUNBOOK.md` | Phase status; owner steps and open decisions; this runbook |
| `QA-CHECKLIST.md` | Manual click-through script for the owner in the browser |
| `ux-audit.md` | UX audit from code: top 15 fixes by impact and effort |
| `a11y-audit.md` | WCAG 2.2 AA audit from code |
| `responsive-audit.md` | Static responsive audit: top 10 layout problems (safe areas, 100vh) |
| `review-security.md` | Security review round 1, authorization first |
| `review-security-2.md` | Security review round 2 (later additions, open redirect, notification cap) |
| `review-privacy.md` | Privacy audit: delete-account gap, masked-email domain leak |
| `review-performance.md` | Performance review: card move lock, polling, search index, proposed SQL |
| `review-correctness-server.md` | Server correctness review, top 10 |
| `review-correctness-client.md` | Client correctness review, top 10 |
| `review-rules-compliance.md` | AGENTS.md hard-rule sweep |
| `review-production-readiness.md` | Go-live blockers, should-fix, owner actions |
| `review-query-plans.md` | Query plan review (indexes proposed, search and hot reads) |
| `review-security-3.md`, `review-correctness-server-2.md`, `review-correctness-client-2.md`, `a11y-audit-2.md` | Later review rounds |
| `review-merge-damage.md` | Check of damage from merged parallel work |
| `ARCHITECTURE.md`, `CHANGELOG.md` | Engineer map of the code; what exists today, by area |
| `review-security-5-boards.md`, `-chat.md`, `-members.md`, `review-performance-4.md`, `QA-static-findings.md` | Security round 5 (authorization first), performance round 4, static QA trace of `src/app` (2026-11-03) |
| `i18n-qa.md` | QA of the 19 machine-translated catalogs |
| `copy-audit.md` | Copy audit: claims the product cannot back, wording |
| `delete-account-design.md` | Design (no code) for account deletion, with 5 owner questions |
