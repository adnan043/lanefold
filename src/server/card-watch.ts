import {Prisma, type PrismaClient} from '../generated/prisma/client';
import {notify, type NotificationKind} from './notifications';

/**
 * Card watch: people who follow a card hear about its changes in the bell.
 * `card_watchers (card_id, user_id)` holds who follows. A person follows a card when they ask to, comment on it,
 * or are assigned to it; they stop with the Watching toggle.
 * Board watch (`board_watchers (board_id, user_id)`, docs/product/features/board-watch.md): a person who watches the
 * board hears about every card on it the same way; the two are merged here, so nobody is told twice.
 */

/**
 * The notification kinds a watched card sends (the comment one is `comment`, sent by the comment route).
 * `card_created` only ever reaches board watchers: a new card has no other follower than its maker.
 */
export type WatchEvent = Extract<NotificationKind, 'card_moved' | 'card_due' | 'card_done' | 'card_member' | 'card_created'>;

/** Most followers told about ONE change (the notify helper caps recipients too). */
export const MAX_WATCHERS_NOTIFIED = 100;
/** A board watcher with an UNREAD `card_created` from the same person on the same board this recent gets no second one. */
export const CARD_CREATED_MERGE_MS = 3600_000;
/** How many of a person's newest unread notifications the merge check reads (index notifications(user_id, read_at, id)). */
const MERGE_SCAN = 200;

type Db = Pick<PrismaClient, '$queryRaw' | 'cardWatcher' | 'workspaceMember' | 'notification'>;

/**
 * Follow a card (idempotent). The caller has already proven the person may see the card; workspace and board are
 * not re-checked here, so call it only with a context from `cardCtx` / `cardFor`.
 */
export async function addWatcher(db: Pick<PrismaClient, 'cardWatcher'>, cardId: number, userId: number): Promise<void> {
  await db.cardWatcher.createMany({data: [{cardId, userId}], skipDuplicates: true});
}

/**
 * Who follows the card (its watchers, and the watchers of its board while the board is not archived) AND may still see
 * it: an active member of the workspace (with a seat on a private board), or a guest seated on THIS board (a
 * `board_members` seat without a workspace membership, MAP-2), and only the owner on a personal Inbox board. Never the
 * actor, never anyone in `exclude`, each person once. One query, at most MAX_WATCHERS_NOTIFIED ids, the workspace and
 * board in the join. Past the cap, the card's own watchers come first, then the board's.
 * `mergeCreated`: leave out whoever already has an unread `card_created` from this actor on this board in the last hour
 * (adding cards one by one sends one notice, not one per card).
 */
export async function watchersToTell(
  db: Pick<PrismaClient, '$queryRaw'>,
  card: {workspaceId: number; boardId: number; cardId: number},
  actorId: number | null,
  exclude: readonly number[] = [],
  opts: {mergeCreated?: boolean} = {}
): Promise<number[]> {
  const skip = [...new Set([...(actorId === null ? [] : [actorId]), ...exclude])];
  const merge = opts.mergeCreated === true && actorId !== null;
  const mergeSince = new Date(Date.now() - CARD_CREATED_MERGE_MS);
  const rows = await db.$queryRaw<{user_id: number}[]>`
    SELECT w.user_id
    FROM (
      -- Each person once, ranked by why: 0 = follows the card, 1 = watches the board only.
      SELECT x.user_id, min(x.pri) AS pri FROM (
        SELECT cw.user_id, 0 AS pri FROM card_watchers cw WHERE cw.card_id = ${card.cardId}::int
        UNION ALL
        -- Board watch, on the key (board_id, user_id). Watching an archived board tells no one.
        SELECT bw.user_id, 1 AS pri FROM board_watchers bw
        WHERE bw.board_id = ${card.boardId}::int AND bw.workspace_id = ${card.workspaceId}::int
          AND EXISTS (SELECT 1 FROM boards ab WHERE ab.id = bw.board_id AND ab.archived_at IS NULL)
      ) x
      GROUP BY x.user_id
    ) w
    JOIN cards c ON c.id = ${card.cardId}::int AND c.workspace_id = ${card.workspaceId}::int AND c.board_id = ${card.boardId}::int
    JOIN boards b ON b.id = c.board_id AND b.workspace_id = c.workspace_id
    LEFT JOIN workspace_members m ON m.workspace_id = c.workspace_id AND m.user_id = w.user_id
    JOIN users u ON u.id = w.user_id
    WHERE u.status = 'active'
      AND (b.inbox_of IS NULL OR b.inbox_of = w.user_id)
      -- A seat on this board (a member's or a guest's), or a workspace member on a board they see without one.
      AND (EXISTS (SELECT 1 FROM board_members bm WHERE bm.board_id = b.id AND bm.user_id = w.user_id)
           OR (m.user_id IS NOT NULL AND (b.visibility <> 'private' OR m.role IN ('owner', 'admin'))))
      ${skip.length ? Prisma.sql`AND w.user_id NOT IN (${Prisma.join(skip)})` : Prisma.empty}
      ${
        merge
          ? Prisma.sql`AND NOT EXISTS (
          SELECT 1 FROM (
            SELECT n.kind, n.actor_id, n.board_id, n.created_at FROM notifications n
            WHERE n.user_id = w.user_id AND n.read_at IS NULL ORDER BY n.id DESC LIMIT ${MERGE_SCAN}
          ) r
          WHERE r.kind = 'card_created' AND r.actor_id = ${actorId}::int AND r.board_id = ${card.boardId}::int AND r.created_at > ${mergeSince})`
          : Prisma.empty
      }
    ORDER BY w.pri, w.user_id
    LIMIT ${MAX_WATCHERS_NOTIFIED}`;
  return rows.map(r => r.user_id);
}

/**
 * Tell the followers about a change, after it committed. Never throws (a failed notification must not fail the
 * change) and never tells the actor.
 */
export async function notifyWatchers(
  db: Db,
  card: {workspaceId: number; boardId: number; cardId: number},
  actorId: number,
  kind: WatchEvent,
  exclude: readonly number[] = []
): Promise<number> {
  try {
    const ids = await watchersToTell(db, card, actorId, exclude, {mergeCreated: kind === 'card_created'});
    if (ids.length === 0) return 0;
    return await notify(db as PrismaClient, ids, {workspaceId: card.workspaceId, kind, actorId, boardId: card.boardId, cardId: card.cardId});
  } catch (err) {
    console.error(`notifyWatchers ${kind}: ${(err as Error).message}`);
    return 0;
  }
}
