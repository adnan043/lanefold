import {Prisma, type PrismaClient} from '../generated/prisma/client';
import {noteNotified} from './live';

/**
 * The helper other routes call to notify people in app (no emails in the MVP: SPEC §3).
 * Never throws (a failed notification must not fail the action that caused it) and never notifies:
 *   - the actor about their own action,
 *   - someone who is not a member of the workspace (one query checks them all), except a guest seated on the board
 *     the notification is about (`boardId`: a `board_members` seat on that board of that workspace, never an Inbox;
 *     MAP-2). Whether the person may see the card is the caller's check (`eligible`, `watchersToTell`).
 * Rows carry ids only; names are looked up when the list is read.
 */
export const NOTIFICATION_KINDS = ['assigned', 'mentioned', 'due_soon', 'comment', 'card_moved', 'card_due', 'card_done', 'card_member', 'card_created', 'board_member', 'access_request', 'access_granted'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export type NotifyInput = {
  workspaceId: number;
  kind: NotificationKind;
  /** Who did it; null for the system (a due date reminder). */
  actorId: number | null;
  boardId?: number | null;
  cardId?: number | null;
};

const MAX_RECIPIENTS = 100;
/**
 * Kinds that ask the person to act (a mention, an assignment; both also emailed). Their hourly caps count only these
 * kinds, so a flood of watch and follow notices (new cards, moves, comments, due dates…) can never use up a mention's
 * or an assignment's budget; every other kind is capped among the other kinds, as before.
 */
export const PRIORITY_KINDS: readonly NotificationKind[] = ['mentioned', 'assigned'];
/** Notifications one person can receive per hour FROM ONE ACTOR; beyond it new ones are dropped silently (mention spam). */
export const NOTIFICATIONS_PER_ACTOR_HOUR = 20;
/** Notifications one person can receive per hour in all (load guard); a single actor cannot reach it alone. */
export const NOTIFICATIONS_PER_HOUR = 200;

export type Recent = {total: number; byActor: number};

/** Pure: the recipients still under both caps, given what each got in the last hour (all, and from this actor). */
export function underCap(
  userIds: readonly number[],
  recent: ReadonlyMap<number, Recent | number>,
  caps: {perActor: number; total: number} = {perActor: NOTIFICATIONS_PER_ACTOR_HOUR, total: NOTIFICATIONS_PER_HOUR}
): number[] {
  return userIds.filter(id => {
    const r = recent.get(id);
    const total = typeof r === 'number' ? r : (r?.total ?? 0);
    const byActor = typeof r === 'number' ? r : (r?.byActor ?? 0);
    return total < caps.total && byActor < caps.perActor;
  });
}

/** Pure: unique, valid ids, without the actor, bounded. */
export function recipientsOf(userIds: readonly number[], actorId: number | null): number[] {
  const out = new Set<number>();
  for (const id of userIds) {
    if (Number.isSafeInteger(id) && id > 0 && id !== actorId) out.add(id);
    if (out.size >= MAX_RECIPIENTS) break;
  }
  return [...out];
}

/** Returns how many notifications were created. Two queries at most, whatever the number of recipients. Never throws. */
export async function notify(db: PrismaClient, userIds: readonly number[], input: NotifyInput): Promise<number> {
  try {
    return await notifyOrThrow(db, userIds, input);
  } catch (err) {
    console.error(`notify ${input.kind}: ${(err as Error).message}`);
    return 0;
  }
}

/**
 * The same as `notify`, but a database failure THROWS (OPS-8), so the caller can hand the same call to the
 * `notify-retry` job list (`notifyAfterResponse` in after-response.ts). The insert is one statement: a failed call
 * wrote nothing, so trying it again cannot double it.
 */
export async function notifyOrThrow(db: PrismaClient, userIds: readonly number[], input: NotifyInput): Promise<number> {
  const wanted = recipientsOf(userIds, input.actorId);
  if (wanted.length === 0) return 0;
  // ONE bounded query: the wanted people who are members of the (live) workspace, and per member their newest CAP
  // rows (index notifications(user_id, id desc)), counted for the last hour in all and from this actor; never a
  // scan of their whole history.
  const since = new Date(Date.now() - 3600_000);
  const boardId = input.boardId ?? null;
  // Which budget this kind draws on: the priority kinds, or all the others (counted in the same bounded rows).
  const priority = PRIORITY_KINDS.includes(input.kind);
  const priorityKinds = [...PRIORITY_KINDS];
  const counts = await db.$queryRaw<{user_id: number; total: number; by_actor: number}[]>`
    SELECT m.user_id, rc.total, rc.by_actor
    FROM (
      SELECT wm.user_id FROM workspace_members wm WHERE wm.workspace_id = ${input.workspaceId} AND wm.user_id = ANY(${wanted}::int[])
      ${
        boardId === null
          ? Prisma.empty
          : Prisma.sql`UNION
      SELECT bm.user_id FROM board_members bm JOIN boards b ON b.id = bm.board_id
      WHERE bm.board_id = ${boardId} AND b.workspace_id = ${input.workspaceId} AND b.inbox_of IS NULL AND bm.user_id = ANY(${wanted}::int[])`
      }
    ) m JOIN workspaces w ON w.id = ${input.workspaceId} AND w.archived_at IS NULL
    CROSS JOIN LATERAL (
      -- Their newest CAP rows read ONCE, both counts from the same rows, and only the rows of this kind's budget.
      SELECT (count(*) FILTER (WHERE r.created_at > ${since}))::int AS total,
             (count(*) FILTER (WHERE r.created_at > ${since} AND r.actor_id IS NOT DISTINCT FROM ${input.actorId}::int))::int AS by_actor
      FROM (SELECT created_at, actor_id, kind FROM notifications WHERE user_id = m.user_id ORDER BY id DESC LIMIT ${NOTIFICATIONS_PER_HOUR}) r
      WHERE (r.kind = ANY(${priorityKinds}::text[])) = ${priority}::boolean
    ) rc
    LIMIT ${MAX_RECIPIENTS}`;
  if (counts.length === 0) return 0;
  const members = counts.map(r => ({userId: r.user_id}));
  const ids = members.map(m => m.userId);
  const open = new Set(underCap(ids, new Map(counts.map(r => [r.user_id, {total: r.total, byActor: r.by_actor}]))));
  const allowed = members.filter(m => open.has(m.userId));
  if (allowed.length === 0) return 0;
  const created = await db.notification.createMany({
    data: allowed.map(m => ({
      userId: m.userId,
      workspaceId: input.workspaceId,
      kind: input.kind,
      actorId: input.actorId,
      boardId: input.boardId ?? null,
      cardId: input.cardId ?? null,
    })),
  });
  // PERF-1: their bells re-read the count after the answer (live.ts), instead of every bell polling every 30 s.
  noteNotified(allowed.map(m => m.userId));
  return created.count;
}

/* ------------------------------------------------ retry job (OPS-8) */

/** The job list that runs ONE failed notification fan-out again (the platform retries it). */
export const NOTIFY_RETRY_LIST = 'notify-retry';

/** One `notify` call, as a job carries it. */
export type NotifyCall = {userIds: number[]; input: NotifyInput};

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const optId = (v: unknown): v is number | null | undefined => v === undefined || v === null || isId(v);

/** Reads a `notify-retry` job's data: null when it is not one well-formed call. */
export function readNotifyCall(data: unknown): NotifyCall | null {
  const d = data as {userIds?: unknown; input?: Record<string, unknown>} | null;
  if (!d || typeof d !== 'object' || !Array.isArray(d.userIds) || d.userIds.length === 0 || d.userIds.length > MAX_RECIPIENTS) return null;
  if (!d.userIds.every(isId)) return null;
  const i = d.input;
  if (!i || typeof i !== 'object') return null;
  if (!isId(i.workspaceId) || !(NOTIFICATION_KINDS as readonly unknown[]).includes(i.kind)) return null;
  if (!(i.actorId === null || isId(i.actorId)) || !optId(i.boardId) || !optId(i.cardId)) return null;
  return {
    userIds: d.userIds as number[],
    input: {
      workspaceId: i.workspaceId,
      kind: i.kind as NotificationKind,
      actorId: i.actorId as number | null,
      boardId: (i.boardId as number | null | undefined) ?? null,
      cardId: (i.cardId as number | null | undefined) ?? null,
    },
  };
}
