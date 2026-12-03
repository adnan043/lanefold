import {Prisma, type PrismaClient} from '../../generated/prisma/client';
import {audit} from '../../platform/auth';
import {config} from '../../platform/config';
import {forgetEntitlements, startGraceForWorkspaces} from '../entitlements';
import {sweepGraceNotices} from '../grace-notices';
import {plansOnSale} from '../plans-on-sale';
import {cutoff, DEFAULT_RETENTION, DELETE_BATCH, keepDays, MAX_PAGES, nextCursor, PAGE_SIZE} from './logic';

const UPLOAD_BATCH = 25;
/**
 * A bigger plan than `p` can be bought (entitlements.ts upgradableSql, the same rule): grace only applies then (REQ-8),
 * and never while the live site takes only test payments (REQ-1, `onSale`).
 */
const upgradableSql = (onSale: boolean) =>
  Prisma.sql`(${onSale}::boolean AND EXISTS (SELECT 1 FROM plan_limits u WHERE u.rank > p.rank AND u.price_key_monthly <> ''))`;
const UPLOAD_BATCHES = 4;
/** Rows per delete for sign-in housekeeping (small rows on their own time index). */
const SESSION_BATCH = 5000;

/**
 * Daily: workspaces whose paid membership ended go back to the highest plan still paid for, else to free.
 * Idempotent, keyset-paged.
 */
export async function sweepEndedMemberships(db: PrismaClient): Promise<{moved: number}> {
  const free = await db.planLimit.findUnique({where: {plan: 'free'}, select: {maxMembers: true}});
  if (!free) return {moved: 0};
  let cursor = 0;
  let moved = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    // The subscription is matched to the workspace it paid for (memberships.workspace_id). Older rows without a
    // workspace (NULL) are never matched by user: they cannot downgrade anything.
    const rows = await db.$queryRaw<{id: number; plan: string}[]>`
      SELECT w.id, w.plan
      FROM workspaces w
      JOIN plan_limits p ON p.plan = w.plan AND p.price_key_monthly <> ''
      WHERE w.id > ${cursor} AND w.plan <> 'free'
        AND EXISTS (
          SELECT 1 FROM memberships m WHERE m.workspace_id = w.id AND m.price_key = p.price_key_monthly)
        AND NOT EXISTS (
          SELECT 1 FROM memberships m
          WHERE m.workspace_id = w.id AND m.price_key = p.price_key_monthly
            AND (m.status IN ('active', 'trialing', 'past_due') OR m.access_ends_at > now())
            -- On the live site only live payments keep a paid plan (payments-hooks.ts modeGrants).
            AND (${!config.production}::boolean OR m.mode = 'live'))
      ORDER BY w.id LIMIT ${PAGE_SIZE}`;
    if (rows.length) {
      // ONE statement for the page. Conditional on the plan we read: a repeat or a concurrent upgrade changes nothing.
      // The plan falls to the HIGHEST plan another membership still grants (an older, lower subscription cancelled at
      // period end still has paid days left), as in applyWorkspacePlan (payments-hooks.ts); to free only with none.
      const moves = await db.$queryRaw<{id: number; from_plan: string; to_plan: string}[]>`
        UPDATE workspaces w SET plan = t.to_plan
        FROM (
          SELECT r.id, r.plan AS from_plan, COALESCE((
            SELECT p.plan FROM memberships m JOIN plan_limits p ON p.price_key_monthly = m.price_key AND p.price_key_monthly <> ''
            WHERE m.workspace_id = r.id
              AND (m.status IN ('active', 'trialing', 'past_due') OR m.access_ends_at > now())
              AND (${!config.production}::boolean OR m.mode = 'live')
            ORDER BY p.rank DESC LIMIT 1), 'free') AS to_plan
          FROM unnest(${rows.map(r => r.id)}::int[], ${rows.map(r => r.plan)}::text[]) AS r(id, plan)
        ) t
        JOIN plan_limits pl ON pl.plan = t.to_plan
        WHERE w.id = t.id AND w.plan = t.from_plan AND t.to_plan <> t.from_plan
        RETURNING w.id, t.from_plan, t.to_plan`;
      if (moves.length) {
        moved += moves.length;
        // A plan change: a clock that ran out on the old plan starts again (a new over-limit event).
        await startGraceForWorkspaces(db, moves.map(m => m.id), {restartExpired: true});
        for (const m of moves) forgetEntitlements(db, m.id);
        // One insert for the page's audit rows (the audit helper writes one row per call).
        try {
          await db.auditEvent.createMany({
            data: moves.map(m => ({
              actorUserId: null,
              action: 'workspace.plan_changed',
              targetType: 'workspace',
              targetId: String(m.id),
              meta: {from: m.from_plan, to: m.to_plan, by: 'sweep'},
            })),
          });
        } catch (err) {
          console.error(`audit workspace.plan_changed: ${(err as Error).message}`);
        }
      }
    }
    const next = nextCursor(rows);
    if (next === null) break;
    cursor = next;
  }
  return {moved};
}

/**
 * Daily: start the grace clock for workspaces now over their limits, drop it for those back under; then send the grace
 * notices still owed and the "read-only in 3 days" reminders (REQ-3, grace-notices.ts).
 */
export async function sweepGrace(db: PrismaClient): Promise<{checked: number; started: number; ending: number}> {
  let cursor = 0;
  let checked = 0;
  const UPGRADABLE = upgradableSql(await plansOnSale());
  for (let page = 0; page < MAX_PAGES; page++) {
    const rows = await db.$queryRaw<{id: number}[]>`
      SELECT w.id
      FROM workspaces w
      JOIN plan_limits p ON p.plan = w.plan
      JOIN app_settings s ON s.id = 1
      WHERE w.id > ${cursor}
        AND (
          (s.billing_mode = 'PAID' AND w.grace_until IS NULL
            AND w.member_count > p.max_members AND ${UPGRADABLE})
          OR (w.grace_until IS NOT NULL
            AND (s.billing_mode = 'FREE_FOR_ALL' OR w.member_count <= p.max_members OR NOT ${UPGRADABLE})))
      ORDER BY w.id LIMIT ${PAGE_SIZE}`;
    if (rows.length) {
      const ids = rows.map(r => r.id);
      await startGraceForWorkspaces(db, ids);
      for (const id of ids) forgetEntitlements(db, id);
      checked += ids.length;
    }
    const next = nextCursor(rows);
    if (next === null) break;
    cursor = next;
  }
  const notices = await sweepGraceNotices(db);
  return {checked, ...notices};
}

/**
 * Retention of the history tables (DATA-4 / PRIV-8). Each may be set in `background.json` (`old-data-cleanup` data:
 * `activityDays`, `auditDays`, `boardExitDays`; 7 to 3650 days, `keepDays`):
 *  - `activity` (card and board history): kept as long as its card, board and workspace exist, like Trello (the
 *    owner's choice, 2026-12-01). No time-based purge unless `activityDays` is set in the job data. It still goes with
 *    its workspace (account deletion of a solo workspace) and is anonymised when a person deletes their account;
 *  - `audit_events` (security log: actor ids, IP hashes, the workspace audit log): 365 days; the short-window limits
 *    counted in it (invite-token misses, board invite lookups, exports: an hour at most) are never affected;
 *  - `card_board_exits` (only read by a board's delta poll for `rev > since`): 30 days. A tab that has not polled for
 *    a month reloads the board anyway (its delta is far past the change cap), so nothing it needs is gone.
 */
export const HISTORY_RETENTION = {activityDays: null, auditDays: 365, boardExitDays: 30} as const;


/**
 * Time one `old-data-cleanup` run may spend deleting (DATA-3). The platform stops a run at 60 s; a batch is one short
 * statement, so the last one started just before the budget ends well inside the limit.
 */
export const CLEANUP_BUDGET_MS = 40_000;

/**
 * One purge: `step()` deletes ONE batch and says how many rows went; a batch shorter than `size` means the table is
 * clean. Every batch locks its rows with `FOR UPDATE SKIP LOCKED`, so two runs at once (an overlap, a retry, the auth
 * core's own sign-in sweep on refresh_tokens) take different rows: no row is counted twice, nobody waits, no deadlock.
 */
type Purge = {size: number; step: () => Promise<number>};

/**
 * Runs the purges round-robin, one batch each in turn, until every one came back short or the budget is spent. Not a
 * fixed number of batches (DATA-3: that let the tables grow faster than a daily run could empty them), and not one
 * table after the other (a large backlog in one table must not starve the others of the budget).
 */
export async function drainPurges(purges: Purge[], deadline: number, clock: () => number = Date.now): Promise<number[]> {
  const deleted = purges.map(() => 0);
  const open = new Set(purges.map((_, i) => i));
  while (open.size > 0 && clock() < deadline) {
    for (const i of [...open]) {
      if (clock() >= deadline) break;
      const n = await purges[i]!.step();
      deleted[i] += n;
      if (n < purges[i]!.size) open.delete(i);
    }
  }
  return deleted;
}

/**
 * A purge of rows older than `before` from one history table, oldest first. These tables have no `created_at` index;
 * ids grow with time, so it finds the first row young enough to keep (a primary-key walk past only rows this run
 * deletes) and deletes below that id, resuming past the last id deleted.
 */
function historyPurge(table: 'activity' | 'audit_events' | 'card_board_exits', db: PrismaClient, before: Date): Purge {
  // Fixed statements per table (never a table name built from input).
  const firstKept = (): Promise<{id: bigint}[]> =>
    table === 'activity'
      ? db.$queryRaw`SELECT id FROM activity WHERE created_at >= ${before} ORDER BY id LIMIT 1`
      : table === 'audit_events'
        ? db.$queryRaw`SELECT id FROM audit_events WHERE created_at >= ${before} ORDER BY id LIMIT 1`
        : db.$queryRaw`SELECT id FROM card_board_exits WHERE created_at >= ${before} ORDER BY id LIMIT 1`;
  let below: Prisma.Sql | null = null;
  let after = 0n;
  const batch = (cut: Prisma.Sql): Promise<{id: bigint}[]> =>
    table === 'activity'
      ? db.$queryRaw`
          WITH batch AS (SELECT id FROM activity WHERE id > ${after} AND created_at < ${before} ${cut} ORDER BY id LIMIT ${DELETE_BATCH} FOR UPDATE SKIP LOCKED)
          DELETE FROM activity WHERE id IN (SELECT id FROM batch) RETURNING id`
      : table === 'audit_events'
        ? db.$queryRaw`
          WITH batch AS (SELECT id FROM audit_events WHERE id > ${after} AND created_at < ${before} ${cut} ORDER BY id LIMIT ${DELETE_BATCH} FOR UPDATE SKIP LOCKED)
          DELETE FROM audit_events WHERE id IN (SELECT id FROM batch) RETURNING id`
        : db.$queryRaw`
          WITH batch AS (SELECT id FROM card_board_exits WHERE id > ${after} AND created_at < ${before} ${cut} ORDER BY id LIMIT ${DELETE_BATCH} FOR UPDATE SKIP LOCKED)
          DELETE FROM card_board_exits WHERE id IN (SELECT id FROM batch) RETURNING id`;
  return {
    size: DELETE_BATCH,
    step: async () => {
      if (below === null) {
        const [keep] = await firstKept();
        below = keep ? Prisma.sql`AND id < ${keep.id}` : Prisma.empty;
      }
      const rows = await batch(below);
      for (const row of rows) if (row.id > after) after = row.id;
      return rows.length;
    },
  };
}

export type CleanupOptions = {budgetMs?: number; clock?: () => number};

/**
 * Hourly (DATA-3; it was daily with a fixed 20 batches per table): delete old expired/used invites, expired/revoked join
 * links, old read and very old unread notifications, abandoned uploads, expired sign-in rows and old history rows. Each
 * table is emptied of what is past its retention (privacy page) in batches until a batch comes back short, within
 * CLEANUP_BUDGET_MS; whatever is left goes on the next run. Safe to repeat and to overlap (SKIP LOCKED batches).
 */
export async function cleanupOld(
  db: PrismaClient,
  data: unknown,
  now = Date.now(),
  options: CleanupOptions = {},
): Promise<{invites: number; joinLinks: number; notifications: number; uploads: number; sessions: number; activity: number; audit: number; boardExits: number}> {
  const clock = options.clock ?? Date.now;
  const deadline = clock() + (options.budgetMs ?? CLEANUP_BUDGET_MS);
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const inviteBefore = cutoff(now, keepDays(d.inviteDays, DEFAULT_RETENTION.inviteDays));
  const notifBefore = cutoff(now, keepDays(d.notificationDays, DEFAULT_RETENTION.notificationDays));
  const unreadBefore = cutoff(now, keepDays(d.unreadNotificationDays, DEFAULT_RETENTION.unreadNotificationDays));
  let uploads = 0;

  // Abandoned uploads: a row created at step 1 (files.md) that was never confirmed, older than an hour (the upload route only counts the last hour). The stored
  // file goes first through the platform; a row stays for the next run when the platform could not delete it.
  const staleUpload = new Date(now - 3_600_000);
  // A row the platform keeps refusing to delete stays forever, so a run never starts at id 0 only: it starts at a
  // random id of the stale rows and pages up by id (keyset), then wraps to the front with what is left of its budget.
  const newest = await db.attachment.findFirst({where: {ready: false, createdAt: {lt: staleUpload}}, orderBy: {id: 'desc'}, select: {id: true}});
  const start = newest ? Math.floor(Math.random() * newest.id) : 0;
  let uploadCursor = start;
  let wrapped = start === 0;
  for (let i = 0; i < UPLOAD_BATCHES; i++) {
    const rows = await db.attachment.findMany({
      where: {ready: false, createdAt: {lt: staleUpload}, id: wrapped && start > 0 ? {gt: uploadCursor, lte: start} : {gt: uploadCursor}},
      orderBy: {id: 'asc'},
      take: UPLOAD_BATCH,
      select: {id: true, fileId: true},
    });
    if (!rows.length) {
      if (wrapped) break;
      wrapped = true;
      uploadCursor = 0;
      continue;
    }
    // The ROW goes first, only while it is still not ready (a /complete in between wins and the row stays); the
    // AFTER DELETE trigger queues the stored file in file_deletions and the hourly file-cleanup job removes the bytes.
    const ids = rows.map(r => r.id);
    const deleted = await db.$queryRaw<{id: number}[]>`DELETE FROM attachments WHERE id IN (${Prisma.join(ids)}) AND ready = false RETURNING id`;
    uploads += deleted.length;
    uploadCursor = rows[rows.length - 1]!.id;
    if (rows.length < UPLOAD_BATCH) {
      if (wrapped) break;
      wrapped = true;
      uploadCursor = 0;
    }
  }
  // Chat files uploaded but never sent (the composer was closed, the tab lost): after a day they go. The rows are on
  // no card and no message (the partial index attachments_unsent_idx holds only these); the AFTER DELETE triggers
  // give the bytes back to the workspace and queue the stored files for deletion. A board's background photo is stored
  // the same way (no card, no message; boards.bg_file_id points at it): a file a board still shows is never swept.
  const unsentBefore = new Date(now - 24 * 3_600_000);
  for (let i = 0; i < UPLOAD_BATCHES; i++) {
    const deleted = await db.$queryRaw<{id: number}[]>`
      DELETE FROM attachments WHERE id IN (
        SELECT id FROM attachments
        WHERE card_id IS NULL AND message_id IS NULL AND file_id IS NOT NULL AND created_at < ${unsentBefore}
          AND NOT EXISTS (SELECT 1 FROM boards b WHERE b.bg_file_id = attachments.file_id)
        ORDER BY created_at LIMIT ${UPLOAD_BATCH})
      AND card_id IS NULL AND message_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM boards b WHERE b.bg_file_id = attachments.file_id)
      RETURNING id`;
    uploads += deleted.length;
    if (deleted.length < UPLOAD_BATCH) break;
  }

  // Keyset purges by id: each batch resumes past the last id it deleted (rows another run holds are skipped, and that
  // run deletes them).
  let inviteAfter = 0;
  const invitesPurge: Purge = {
    size: DELETE_BATCH,
    step: async () => {
      const rows = await db.$queryRaw<{id: number}[]>`
        WITH batch AS (
          SELECT id FROM workspace_invites
          WHERE id > ${inviteAfter} AND (expires_at < ${inviteBefore} OR used_at < ${inviteBefore})
          ORDER BY id LIMIT ${DELETE_BATCH} FOR UPDATE SKIP LOCKED)
        DELETE FROM workspace_invites WHERE id IN (SELECT id FROM batch) RETURNING id`;
      for (const r of rows) if (r.id > inviteAfter) inviteAfter = r.id;
      return rows.length;
    },
  };
  let linkAfter = 0;
  const joinLinksPurge: Purge = {
    size: DELETE_BATCH,
    step: async () => {
      const rows = await db.$queryRaw<{id: number}[]>`
        WITH batch AS (
          SELECT id FROM workspace_join_links
          WHERE id > ${linkAfter} AND (expires_at < ${inviteBefore} OR revoked_at < ${inviteBefore})
          ORDER BY id LIMIT ${DELETE_BATCH} FOR UPDATE SKIP LOCKED)
        DELETE FROM workspace_join_links WHERE id IN (SELECT id FROM batch) RETURNING id`;
      for (const r of rows) if (r.id > linkAfter) linkAfter = r.id;
      return rows.length;
    },
  };
  // Oldest read rows first on notifications_read_at_idx: each batch reads only rows it deletes (deleted rows are gone,
  // so no cursor), instead of walking the table by id and skipping unread rows.
  const readPurge: Purge = {
    size: DELETE_BATCH,
    step: async () =>
      (
        await db.$queryRaw<{id: bigint}[]>`
          WITH batch AS (
            SELECT id FROM notifications
            WHERE read_at < ${notifBefore}
            ORDER BY read_at LIMIT ${DELETE_BATCH} FOR UPDATE SKIP LOCKED)
          DELETE FROM notifications WHERE id IN (SELECT id FROM batch) RETURNING id`
      ).length,
  };
  // Very old UNREAD rows (never opened). No index on created_at: ids grow with time, so find the first row young enough
  // to keep (a primary-key walk past only the rows this sweep deletes), then delete below that id in batches, oldest
  // first. A plain `id < $1` (no `$1 IS NULL OR …`): a generic plan would not use the primary-key range through an OR.
  // `after`: each batch resumes past the last id deleted, never re-walks from the oldest row (or its dead index entries).
  let unreadBelow: Prisma.Sql | null = null;
  let unreadAfter = 0n;
  const unreadPurge: Purge = {
    size: DELETE_BATCH,
    step: async () => {
      if (unreadBelow === null) {
        const [keep] = await db.$queryRaw<{id: bigint}[]>`
          SELECT id FROM notifications WHERE created_at >= ${unreadBefore} ORDER BY id LIMIT 1`;
        unreadBelow = keep ? Prisma.sql`AND id < ${keep.id}` : Prisma.empty;
      }
      const rows = await db.$queryRaw<{id: bigint}[]>`
        WITH batch AS (
          SELECT id FROM notifications
          WHERE id > ${unreadAfter} AND read_at IS NULL AND created_at < ${unreadBefore} ${unreadBelow}
          ORDER BY id LIMIT ${DELETE_BATCH} FOR UPDATE SKIP LOCKED)
        DELETE FROM notifications WHERE id IN (SELECT id FROM batch) RETURNING id`;
      for (const row of rows) if (row.id > unreadAfter) unreadAfter = row.id;
      return rows.length;
    },
  };
  // Sign-in rows. The auth core sweeps these only now and then from sign-in routes (500 rows at a time), while every
  // token refresh adds a row: without this pass the table and its indexes grow without end. Same retention as
  // the core's own sweep (src/platform/auth/store.ts): refresh tokens a week past expiry, login attempts after a day.
  // Used rows of a LIVE family are kept (they expire later), so reuse detection still sees them.
  const tokenBefore = new Date(now - 7 * 86_400_000);
  const tokensPurge: Purge = {
    size: SESSION_BATCH,
    step: () => db.$executeRaw`
      DELETE FROM refresh_tokens WHERE id IN (
        SELECT id FROM refresh_tokens WHERE expires_at < ${tokenBefore} ORDER BY expires_at LIMIT ${SESSION_BATCH} FOR UPDATE SKIP LOCKED)`,
  };
  const attemptBefore = new Date(now - 86_400_000);
  const attemptsPurge: Purge = {
    size: SESSION_BATCH,
    step: () => db.$executeRaw`
      DELETE FROM login_attempts WHERE id IN (
        SELECT id FROM login_attempts WHERE created_at < ${attemptBefore} ORDER BY created_at LIMIT ${SESSION_BATCH} FOR UPDATE SKIP LOCKED)`,
  };
  // History tables (HISTORY_RETENTION). Card activity is kept for the life of its board (HISTORY_RETENTION.activityDays
  // is null) unless the job data sets a period: only a valid number turns the purge on.
  const activityOn = typeof d.activityDays === 'number' && Number.isFinite(d.activityDays) && d.activityDays > 0;
  const none: Purge = {size: 1, step: async () => 0};
  const purges = [
    invitesPurge,
    joinLinksPurge,
    readPurge,
    unreadPurge,
    tokensPurge,
    attemptsPurge,
    activityOn ? historyPurge('activity', db, cutoff(now, keepDays(d.activityDays, 400))) : none,
    historyPurge('audit_events', db, cutoff(now, keepDays(d.auditDays, HISTORY_RETENTION.auditDays))),
    historyPurge('card_board_exits', db, cutoff(now, keepDays(d.boardExitDays, HISTORY_RETENTION.boardExitDays))),
  ];
  const [invites, joinLinks, read, unread, sessions, , activity, auditRows, boardExits] = await drainPurges(purges, deadline, clock);
  return {invites: invites!, joinLinks: joinLinks!, notifications: read! + unread!, uploads, sessions: sessions!, activity: activity!, audit: auditRows!, boardExits: boardExits!};
}
