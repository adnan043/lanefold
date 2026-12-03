import {Prisma, type PrismaClient} from '../generated/prisma/client';

/**
 * REQ-3: nobody may be locked out in silence. When a workspace's grace clock starts (over its plan's member limit: a
 * plan cancelled or ended, limits lowered, the site switched back to paid plans), its owners and admins get an in-app
 * notice (`grace_started`), and again GRACE_REMINDER_DAYS before it becomes read-only (`grace_ending`). The workspace
 * itself shows a banner with the date (`/workspaces` carries `graceUntil`; src/app/grace-banner.tsx).
 *
 * Exactly once per clock: `workspaces.grace_notice` says what the running clock already sent (0 nothing, 1 started,
 * 2 reminder too); entitlements.ts sets it back to 0 whenever a clock starts again or ends. Each notice is ONE
 * statement that claims the workspaces (a conditional UPDATE) AND inserts the notifications, so a failure writes
 * nothing and the next call sends it; two calls at once never both claim a workspace (`FOR UPDATE SKIP LOCKED` and
 * the conditional `grace_notice`). A clock that already ends within the reminder window gets one notice only.
 * Bounded: GRACE_NOTICE_BATCH workspaces a statement; the daily grace sweep (`sweepGraceNotices`) sends what is left.
 */

export const GRACE_REMINDER_DAYS = 3;
export const GRACE_NOTICE_BATCH = 200;
/** Statements one daily sweep may run per notice kind (GRACE_NOTICE_BATCH workspaces each). */
const MAX_SWEEP_BATCHES = 20;

export type GraceScope = {workspaceIds?: readonly number[]; plan?: string | null};

function scopeSql(scope: GraceScope): Prisma.Sql {
  const ids = scope.workspaceIds ? [...scope.workspaceIds] : null;
  return Prisma.sql`${ids ? Prisma.sql`AND x.id = ANY(${ids}::int[])` : Prisma.empty}
    ${scope.plan ? Prisma.sql`AND x.plan = ${scope.plan}` : Prisma.empty}`;
}

/** `grace_started` to the owners and admins of workspaces whose running clock has sent nothing yet. Returns the workspaces notified. */
export async function sendGraceStartedNotices(db: Pick<PrismaClient, '$queryRaw'>, scope: GraceScope = {}): Promise<number> {
  if (scope.workspaceIds && scope.workspaceIds.length === 0) return 0;
  const [row] = await db.$queryRaw<{workspaces: number}[]>`
    WITH claimed AS (
      UPDATE workspaces w
      SET grace_notice = CASE WHEN w.grace_until <= now() + make_interval(days => ${GRACE_REMINDER_DAYS}::int) THEN 2 ELSE 1 END
      WHERE w.id IN (
          SELECT x.id FROM workspaces x
          WHERE x.grace_until > now() AND x.grace_notice = 0 AND x.archived_at IS NULL ${scopeSql(scope)}
          ORDER BY x.id LIMIT ${GRACE_NOTICE_BATCH}::int
          FOR UPDATE SKIP LOCKED)
        AND w.grace_notice = 0
      RETURNING w.id
    ), sent AS (
      INSERT INTO notifications (user_id, workspace_id, kind)
      SELECT m.user_id, m.workspace_id, 'grace_started'
      FROM workspace_members m JOIN claimed c ON c.id = m.workspace_id
      WHERE m.role IN ('owner', 'admin')
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM claimed)::int AS workspaces, (SELECT count(*) FROM sent)::int AS notices`;
  return row?.workspaces ?? 0;
}

/** `grace_ending` once, when a running clock ends within GRACE_REMINDER_DAYS. Returns the workspaces reminded. */
export async function sendGraceEndingNotices(db: Pick<PrismaClient, '$queryRaw'>, scope: GraceScope = {}): Promise<number> {
  if (scope.workspaceIds && scope.workspaceIds.length === 0) return 0;
  const [row] = await db.$queryRaw<{workspaces: number}[]>`
    WITH claimed AS (
      UPDATE workspaces w SET grace_notice = 2
      WHERE w.id IN (
          SELECT x.id FROM workspaces x
          WHERE x.grace_until > now() AND x.grace_until <= now() + make_interval(days => ${GRACE_REMINDER_DAYS}::int)
            AND x.grace_notice = 1 AND x.archived_at IS NULL ${scopeSql(scope)}
          ORDER BY x.id LIMIT ${GRACE_NOTICE_BATCH}::int
          FOR UPDATE SKIP LOCKED)
        AND w.grace_notice = 1
      RETURNING w.id
    ), sent AS (
      INSERT INTO notifications (user_id, workspace_id, kind)
      SELECT m.user_id, m.workspace_id, 'grace_ending'
      FROM workspace_members m JOIN claimed c ON c.id = m.workspace_id
      WHERE m.role IN ('owner', 'admin')
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM claimed)::int AS workspaces, (SELECT count(*) FROM sent)::int AS notices`;
  return row?.workspaces ?? 0;
}

/**
 * Right after a clock started (entitlements.ts): the "grace started" notice for that scope. Never throws (the write that
 * started the clock stands; the daily sweep sends a notice that failed here).
 */
export async function noticeGraceStarted(db: Pick<PrismaClient, '$queryRaw'>, scope: GraceScope = {}): Promise<number> {
  try {
    return await sendGraceStartedNotices(db, scope);
  } catch (err) {
    console.error(`[grace] notice not sent yet: ${(err as Error).message}`.slice(0, 300));
    return 0;
  }
}

/** The daily sweep: every start notice still owed (a failed or bounded earlier call), then the reminders. */
export async function sweepGraceNotices(db: Pick<PrismaClient, '$queryRaw'>): Promise<{started: number; ending: number}> {
  let started = 0;
  let ending = 0;
  for (let i = 0; i < MAX_SWEEP_BATCHES; i++) {
    const n = await sendGraceStartedNotices(db);
    started += n;
    if (n < GRACE_NOTICE_BATCH) break;
  }
  for (let i = 0; i < MAX_SWEEP_BATCHES; i++) {
    const n = await sendGraceEndingNotices(db);
    ending += n;
    if (n < GRACE_NOTICE_BATCH) break;
  }
  return {started, ending};
}
