# Area: Data & concurrency (DBA)

Audit of `ba62768`, 2026-11-30. Attack server `http://localhost:4398`, DB `audit_attack` (users `dba-*`), throwaway DB `audit_scale` (created, seeded, dropped at the end).
Evidence: `docs/audit/evidence/data/` (`lib.mjs` helpers, `q.sh.txt` psql wrapper; run scripts with
`AUDIT_BASE=http://localhost:4398 node --import $S/repo/tests/load/lib/ts-hook.mjs <script>`).

Note: this run was cut off once and resumed; some checks were shortened (see "Not checked").

## 1. Findings

| id | severity | title | location | evidence + label | failure scenario | impact | recommended fix | regression test to add | effort |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| DATA-1 | High | A recurring card stops recurring forever once the person who set it up deletes their account | `src/server/jobs/recurring-cards.ts:150` (`actorId: row.created_by`); `card_recurrences.created_by` has no FK (migration `20261104140000_recurring_templates`) | **Confirmed**. Catalog check shows no FK on `card_recurrences.created_by`; DB repro (rolled back) in `evidence/data/recurrence-fk.sql` / `.out`: a rule whose creator was deleted keeps `created_by=146`, and the job's `INSERT INTO activity (… actor_id …)` fails with `activity_actor_id_fkey` | Alice sets "repeat daily" on a team card, later deletes her account (allowed: she is not last owner). Every hourly `recurring-cards` run: `runOne` throws the FK error, the transaction rolls back, the rule stays due, `result.failed++`, a console line. No card is ever created again; nobody is told | Silent loss of recurring work for the whole team (a job that fails forever); log noise every hour | Write `actorId: null` for job-made activity (as `flows/engine.ts` does), or add `card_recurrences.created_by` FK `ON DELETE SET NULL` (same for `flows.created_by`, `card_templates.created_by`) in a new migration | Integration: create rule as user A, delete A, run the recurring-cards handler, expect a new card and `created_by IS NULL` | S |
| DATA-2 | Medium | Bursts of writes to one board fail with 500 (`P2028` transaction timeout) because every write holds the board row lock for a multi-round-trip interactive transaction | `src/server/routes/boards.ts:1139-1178` (`POST /lanes/:id/cards`; same pattern in `PATCH /cards/:id`, bulk, copy, import) | **Confirmed locally** (`evidence/data/race-cards.out`, `cardNumbers50`): 50 parallel single-card adds on one board → 35×201, **15×500**; dev log shows `prisma P2028` for all 15, successful ones took ~6.5 s. No duplicates or counter drift (numbers 1..35 distinct, `card_count` = actual) | A team of 10 pasting/creating cards and a Trello-import chunk or bulk action at the same moment: requests queue on `UPDATE boards … rev` and those waiting > 5 s die with 500 | Lost user writes (client sees an error; the card is not created) under realistic bursts; worse on the ~1/15 slow Worker instances (`database.md`: ~170 ms/query) where each lock hold is ~1 s | Keep the board lock to ONE statement (as `POST /cards/:id/move` already does with CTEs): reserve rev+numbers, insert cards, activity and watchers in a single `WITH … INSERT` statement; or take the lock last. Have the client retry a 5xx once with the same idempotency key | Integration: 30 parallel `POST /lanes/:id/cards` on one board all return 201 | M |
| DATA-3 | Medium | Chat send rate limit (20/min, 300/h) is bypassed by sending in parallel | `src/server/routes/chat.ts:1117-1150` (read `lastMinute`/`lastHour`, then insert) | **Confirmed** (`race-cards.out`, `chatRateLimit20PerMin`): 50 concurrent sends with distinct `client_id` from one member → **50×201, 50 rows stored** (limit 20) | A member (or a script with their session) floods a channel or DM with hundreds of messages per minute | Spam / notification and billed-query cost; the guard only holds for sequential senders | Decide the count in the write: a per-user counter row updated conditionally (`UPDATE … SET n=n+1 WHERE n < 20 RETURNING`) in the send statement, or the send CTE `INSERT … SELECT … WHERE (SELECT count(*) … ) < 20` under a per-sender advisory lock | Integration: 40 parallel sends → at most 20 × 201, rest 429 | S |
| DATA-4 | Medium | Several tables grow forever (no retention): `activity`, `audit_events`, `card_board_exits`; activity/audit rows of deleted users are kept | `src/server/jobs/sweeps.ts` (old-data-cleanup deletes only invites, join links, notifications, stale uploads, refresh tokens, login attempts); `background.json` | **Likely** (code trace: grep of every DELETE path; no code deletes from these three tables except account/workspace cascades) | A board with daily activity: every card change writes an `activity` row (20k cards ⇒ hundreds of thousands of rows/year per busy workspace); `card_board_exits` gets a row per cross-board move and is only read for `rev > since` | Unbounded billed storage and slower index scans over time; `audit_events.meta`/`activity.meta` keep card titles and the actor id of deleted accounts (no FK on `audit_events.actor_user_id`) — retention promise unclear | Add bounded retention to `old-data-cleanup` (e.g. activity > 400 d, `card_board_exits` older than 7 d since a client older than that reloads anyway) in `DELETE_BATCH` loops; for `audit_events` (managed) report upstream; document retention in the privacy policy | Unit: sweep deletes only rows past cutoff, in batches | M |
| DATA-5 | Medium | `schema.prisma` does not describe the real database: the next `migrate dev --create-only` will generate DROPs of the 36 account-deletion FKs and the trigram indexes | `prisma/schema.prisma` vs migrations `20261103130000_account_deletion_cleanup`, `20261103100000_search_trigram` and later | **Confirmed** (`evidence/data/schema-drift.sql`: `prisma migrate diff --from-config-datasource --to-schema` on `audit_attack` emits 36 `DROP CONSTRAINT …_user_id_fkey/…created_by_fkey` and 4 `DROP INDEX …_trgm_idx`) | A developer adds a column, runs `migrate dev --create-only`, does not prune the generated lines (the doc says to, but 40 lines of unrelated drops are easy to miss), publishes | Account deletion would stop cascading/nulling (orphaned personal data, broken "Deleted user"), search falls back to seq scans; a destructive migration on live data | Model the user FKs in `schema.prisma` (relations with `onDelete: Cascade/SetNull`) so Prisma stops diffing them; keep only trigram/partial indexes SQL-only and add a CI check that `migrate diff` output contains no `DROP` | CI: `prisma migrate diff --from-migrations … --to-schema … --script` must be empty | M |
| DATA-6 | Medium | Board export of a 10k-card board takes 2.3–5.3 s and 1.3–2.5 MB per request | `GET /site-api/boards/:id/export.json`, `export.csv` (`src/server/routes/import-export.ts:778-779`) | **Suspected** for production (measured on the workerd dev server, shared with other reviewers: `evidence/data/scale-api.out`: json 2638/3570/2331 ms, csv 3649/5259/4626 ms) | A user exports a large board (or a script loops it); the Worker spends seconds of CPU per request | Possible CPU-limit failures on the deployed Worker and costly repeated reads; no per-user limit seen on export in this check | Move large exports to a background job that writes a file to the platform store, or rate-limit export per user and cap rows; measure on a deployed preview | Load test: export of 10k cards under the Worker CPU limit | M |
| DATA-7 | Low | Personal rows and user ids left behind after account deletion where there is no FK | `lane_prefs.user_id`, `flows.created_by`, `card_templates.created_by`, `card_recurrences.created_by`, `workspaces.archived_by`, `boards.invite_link_by`, `digests.user_id` (cascades via notification, OK) | **Confirmed** (catalog query, recorded in this file's working notes: these columns show "NO FK"; the BEFORE DELETE trigger in `20261103130000` was never updated for tables added later) | User deletes account: their `lane_prefs` (pins/watches) stay forever; template "mine" checks compare to a dead id | Minor privacy residue; stale ids (DATA-1 is the harmful case) | New migration: FKs `ON DELETE CASCADE` (lane_prefs) / `SET NULL` (the created_by/archived_by/invite_link_by columns), after an orphan clean-up | Integration: delete account, assert no rows with the dead id | S |
| DATA-8 | Low | Migration hygiene breaks the project's own rules | `20261103083657_drop_job_board` (DROP TABLE, no BEGIN/COMMIT), `20261103100000_pending_sign_ups`, `20261103110000_sign_up_by_address`, `20261104170000_share_link_expiry`, `20261118120000_plan_member_limits`, `20261118160000_notifications_seen`, `20261120090000_inbox_per_workspace` (no BEGIN/COMMIT); `20261118140000` and `20261120090000` drop/rebuild unique constraints non-concurrently | **Confirmed** (grep table in working notes; files read) | `inbox_per_workspace` drops the old unique index and then builds the new one: if the build fails the table is left without either uniqueness rule (not one transaction) | Low today (tables small, none edited after release: every migration file has exactly one commit in `git log`) | Wrap future multi-statement migrations in BEGIN/COMMIT; big-table indexes alone with CONCURRENTLY (already done for the notifications indexes) | Lint migrations in CI for BEGIN/COMMIT or a lone CONCURRENTLY | S |
| DATA-9 | Low | `digests.card_ids` is a Postgres `Int[]` scalar list, which `database.md` forbids on the Prisma Postgres driver | `prisma/schema.prisma` model `Digest`; written by raw SQL in `src/server/jobs/morning-digest.ts:244` | **Likely** (code trace; only written in raw SQL, no Prisma read found) | Any future Prisma read/write of `cardIds` on the live socket driver fails (`malformed array literal`) only once deployed | Latent breakage | Replace by `Json` or a child table | Unit on the socket conversion if kept | S |

**Count:** 9 findings — 0 Critical, 1 High, 5 Medium, 3 Low.

## 2. Race tests (20–50 concurrent requests)

Scripts: `race-seats.mjs` → `race-seats.out`, `race-cards.mjs` → `race-cards.out`, `race-lanecap.mjs` → `race-lanecap.out`.

| resource | concurrency | expected | observed |
| --- | --- | --- | --- |
| Last workspace seat via join link (free plan 10, 9 taken) | 30 users | 1 joins | 1×201, 29×409; members 9→10, `member_count` 9→10, link uses 1 — OK |
| Join link `max_uses=3` | 30 users | 3 | 3×201, 27×404; members +3, uses 3, counter = rows — OK |
| Single-use invite (unbound), different users | 30 users | 1 | 1×201, 29×404; members +1 — OK |
| Same invite, same user | 30 requests | 1 member | 1×201, 29×404; 1 row, counter OK |
| Last guest seat via access-request approve (cap 10, 9 guests) | 30 approvals | 1 | 1×200, 29×409; guests 9→10 — OK |
| Workspace creation cap (10 per creator) | 30 | 10 | 10×201, 20×409; 10 owned — OK |
| Board creation (20/h per user per workspace) | 40 | 20 | 20×201, 20×429; 20 boards — OK |
| Free plan open-board cap (10) | 30 | 10 | 10×201, 20×409 — OK |
| Card number allocation, 1 board | 50 adds | 50 unique numbers | **35×201, 15×500 (P2028)**; 35 cards, numbers 1..35 distinct, `next_card_number` 36, no duplicate positions, `card_count` = actual (DATA-2) |
| 30 cards moved to the top of the same lane | 30 | unique keys, counters exact | 30×200, 0 duplicate positions, counters exact — OK |
| 29 cards moved into the same gap | 29 | unique keys | 29×200, 0 duplicate positions — OK |
| Same card moved by 30 requests to 2 lanes | 30 | moved once | 1×200, 29×409; 1 activity row, counters exact — OK |
| Lane cap 500 (lane at 495): 20 adds + 10 moves in | 30 | 5 succeed | 4×201 + 1×200, 25×409; `card_count`=500=actual — OK |
| Chat send, same `client_id` | 30 | 1 message | 1×201, 29×200 replay; 1 row; `last_seq` 0→1 (no seq spent) — OK |
| Chat send rate limit 20/min | 50 distinct | ≤20 | **50×201, 50 stored** (DATA-3); seq has no gaps |
| WIP limit | — | — | WIP is a visual meter only (SPEC §3, no server enforcement); the hard cap is the 500/lane cap above |

Final invariant after all card races: every lane `card_count` = count of open cards; `boards.rev` = max `cards.updated_rev`.

## 3. Index / plan review (EXPLAIN ANALYZE, BUFFERS) on `audit_scale`

Volume (`seed-scale.out`): 100 users, 20 workspaces, 50 boards (one 20 lanes × 500 = 10k cards), 20,045 cards, 20,045 comments, 99,989 messages (one channel 50k), 50k notifications (10k for the heavy user), 50k activity, 20k audit events. Raw output: `explain.out`.

| query | rows | plan | time |
| --- | --- | --- | --- |
| Board open, one lane window (×20 UNION ALL) | 16 of 500 | Index Scan `cards_workspace_id_lane_id_position_id_idx` | 0.17 ms |
| `/changes` cards by `updated_rev` (seed has every card at rev 1, worst case) | 10,000 | Bitmap AND (workspace_id, board_id) then sort | 6.2 ms (realistic deltas use `cards_board_id_updated_rev_idx`) |
| Messages newest page | 50 of 50k | Index Scan Backward `messages_conversation_id_seq_key` | 0.11 ms |
| Messages deep page (`seq < 1000`) | 50 | same, keyset | 0.10 ms |
| Chat pulse shape (my conversations) | 20 | Bitmap on `conversation_members_user_id_workspace_id_conversation_id_idx` | 0.15 ms |
| Notifications list | 30 of 10k | Index Only Scan `notifications_user_id_id_idx` | 0.09 ms |
| Unread count inner scan (cap 500) | 500 | Index Only Scan partial `notifications_user_unread_idx` | 0.22 ms |
| Search ILIKE, frequent word | 21 | Index Scan Backward `cards_workspace_id_id_idx` + filter | 0.48 ms |
| Search ILIKE, no hit | 0 | BitmapOr on both trigram GIN indexes | 0.12 ms |
| My Day (assigned, due ≤ 7 d, 50 boards) | 2,105 → 201 | Bitmap `cards_due_date_id_idx` + `card_members_user_id…` | 2.5 ms |
| Members list keyset | 30 | `workspace_members_pkey` | 0.17 ms |
| Activity per board newest | 30 | Index Only Scan `activity_workspace_id_board_id_id_idx` | 0.08 ms |
| Retention: old read notifications | — | `notifications_read_at_idx` | 0.03 ms |
| Account deletion (user with ~1k messages, comments, activity) | 1 user | 45 FK triggers + `lanefold_before_user_delete` (21.6 ms); heaviest `messages_sender_id_fkey` SET NULL 91 ms | 165 ms |

No sequential scans on large tables; the only Seq Scans are on tiny tables (`boards`, `users`, `conversations` with < 100 rows). No offset paging, `count()` per request, or unbounded query found in the hot paths read (board open, rev, changes, chat send/list, search, notifications, members, board seats, recurring job).

API timings at volume on the attack server (`scale-api.mjs` → `scale-api.out`; dev server shared with other reviewers, so only orders of magnitude): board open 20×500 cards 154–302 ms (69 KB, lanes windowed), rev 131–517 ms, changes after a 50-card bulk 142–402 ms, search across 20k cards 113–486 ms, my-day on 50 boards 167–480 ms, chat pulse 447–630 ms, message pages 107–510 ms, notifications 97–455 ms, members 155–518 ms, **export 2.3–5.3 s** (DATA-6).

## 4. Checked and OK

- Unique / partial unique rules enforced by the DB: workspace membership PK `(workspace_id,user_id)`, board seat PK, DM pair `@@unique([workspaceId, dmKey])`, `messages (conversation_id, client_id)` and `(conversation_id, seq)`, `cards (board_id, number)`, one Inbox per person per workspace (partial unique), `board_access_requests (board_id,user_id)`, one reaction per user per message, `digests (user_id, day)`, `idempotency_keys (scope,key)`.
- CHECK constraints present in the DB for every enum-like column, `member_count >= 0`, `storage_used_bytes >= 0`, `card_count >= 0`, `app_settings` single row.
- `position` columns on lanes, cards, checklists, checklist items are `COLLATE "C"` (catalog query).
- Counters kept in the same statement/transaction: `lanes.card_count` (create, move, bulk, archive, flows, recurring), `conversations.last_seq` (send CTE), `workspaces.member_count` (join/leave/remove under workspace row lock), `storage_used_bytes` decrement via AFTER DELETE trigger; races above showed zero drift.
- Invite single use and join-link `max_uses` decided by one conditional `updateMany` inside the seat transaction; seat taken with `member_count < limit` conditional update (`members.ts:1330-1380`).
- Workspace cap (user row `FOR UPDATE`) and board cap (advisory xact lock) hold under concurrency.
- Last-owner protection on account deletion: `lanefold_before_user_delete` raises `last_workspace_owner`; locks workspaces in id order (no deadlock between two deletions).
- Account deletion keeps shared content (comments, messages, cards, activity → author NULL), deletes personal rows (memberships, seats, stars, notifications, saved filters, reactions, mentions), deletes the personal Inbox and empty solo free workspaces, wipes order/membership emails; files go to `file_deletions`.
- Retention sweeps that exist are bounded (`DELETE_BATCH` × `MAX_DELETE_BATCHES`, ordered `LIMIT` subqueries) and idempotent (delete by cutoff).
- Morning digest claims the day with a conditional `UPDATE … digest_last_on` before inserting (no double digest on replay).
- Recurring job is idempotent per `(card, day)` (row `FOR UPDATE` + `(board_id, import_id, external_id)` unique key).
- Migrations: forward-only; no released migration edited after commit (every `migration.sql` has exactly one commit in `git log`); fresh `migrate deploy` of all 71 migrations succeeded on an empty DB; big-table indexes added later use `CREATE INDEX CONCURRENTLY` alone; account-deletion FKs added `NOT VALID` then validated.

## 5. Not checked (and what it would take)

- Storage quota counter on concurrent upload `complete`: uploads need the platform file API (no Site Key locally). Code trace only of the decrement trigger; the increment path was not traced in this run. Needs a hosted preview or a stubbed `completeUpload`.
- Trello import chunk replay, Flows firing twice, billing hook replay (`payments-hooks.ts`): not run or traced in this run (session cut). Needs ~1 h: replay `POST /boards/:id/import/trello/cards` with the same chunk, call the flows runner twice for one event, and call `onPaid` twice with the same checkout.
- Duplicate sign-up with the same email (managed core, needs codes from the server log and distinct `cf-connecting-ip`): not run.
- Background job batch queries in `src/server/jobs/*` other than recurring-cards, sweeps and morning-digest were not EXPLAINed.
- Access checks in `src/server/workspaces.ts` / `board-access-via.ts` were exercised only indirectly (every timed API call goes through them); no standalone EXPLAIN.
- Workspace archive and board/card archive cascades, message soft-delete content retention: not traced in detail.
- Backup/restore: platform backups cannot be tested locally and no platform backup policy was found in `docs/agent/` during this run. If the platform restores a database snapshot, accounts deleted after the snapshot would come back (there is no erasure log to replay); needs the platform's statement on backup retention and erasure.
- Production latency: all timings are from the local workerd dev server over TCP, shared with other reviewers.

## 6. System map covered

- `POST /site-api/workspaces`, `POST /workspaces/:id/boards`, `POST /workspaces/:id/join-links`, `POST /workspaces/:id/invites`, `POST /invites/accept` (join link, invite), `POST /boards/:id/access-request`, `POST /access-requests/:id/approve`
- `POST /lanes/:id/cards`, `POST /cards/:id/move`, `POST /boards/:id/cards/bulk`, `GET /boards/:id`, `/boards/:id/rev`, `/boards/:id/changes`, `/lanes/:id/cards`, `/boards/:id/export.json|csv`
- `POST /conversations/:id/messages`, `GET /conversations/:id/messages`, `GET /chat/pulse`
- `GET /workspaces/:id/search`, `/my-day`, `/notifications`, `/notifications/unread-count`, `/workspaces/:id/members`
- DB: triggers `lanefold_before_user_delete`, `lanefold_attachment_storage`, file outbox triggers; jobs `recurring-cards`, `old-data-cleanup` (sweeps), `morning-digest` (claim logic)
