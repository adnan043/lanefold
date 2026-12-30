import {Prisma, type PrismaClient} from '../generated/prisma/client';
import {bumpRev} from './board-rev';
import {reserveCardNumbers} from './card-number';
import {unlinkSubCardsOnBoardChange} from './sub-cards';
import {MAX_CARDS_PER_LANE} from './entitlements';

/**
 * The ONE copy of "move a card to another board of the same workspace" (the move-to-board route, and the Flow action
 * `move_board`: docs/product/features/flows-expansion.md). The caller proves who may do it and in which transaction;
 * this does the move. A leaf module (no route imports), so the Flows engine can use it without an import cycle.
 *
 * What a move does: labels follow by name (case-insensitive; labels with no namesake on the target are dropped);
 * assignees, followers, voters and checklist-item people stay only while they have a seat on the target; notifications
 * of this card for people with no seat there are deleted and the rest point at the new board; custom field values, the
 * repeat rule and its mirror on the target belong to the old board and are removed; checklists, comments and
 * attachments stay. Both boards get a rev bump, locked in id order (no deadlock). The source board records the exit
 * (`card_board_exits`): its delta lists the card in `removed`. One `card.moved` activity row on each board.
 */

type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

/** The target lane is at MAX_CARDS_PER_LANE. Everything is rolled back. */
export class LaneFull extends Error {}
/** The target lane is gone or archived. */
export class LaneGone extends Error {}
/** The card is no longer where the caller saw it (another lane, board, archived), or the position is stale. */
export class StaleMove extends Error {}

/** Who can see a board, as SQL on `workspace_members m` (a private board's seat, an Inbox's owner). */
export const seatFilter = (board: {visibility: string; boardId: number; inboxOf: number | null; guest?: boolean}) => {
  const seatedOrAdmin = Prisma.sql`(m.role IN ('owner', 'admin') OR EXISTS (SELECT 1 FROM board_members b WHERE b.board_id = ${board.boardId} AND b.user_id = m.user_id))`;
  // A personal Inbox is visible to its owner only (boardAccess), whatever the others' workspace role.
  if (board.inboxOf !== null) return Prisma.sql`AND m.user_id = ${board.inboxOf}`;
  return board.visibility === 'private' || board.guest ? Prisma.sql`AND ${seatedOrAdmin}` : Prisma.empty;
};

export type MoveTarget = {boardId: number; laneId: number; visibility: string; inboxOf: number | null};

export type BoardMove = {
  workspaceId: number;
  cardId: number;
  /** Where the card must be now (the move is refused, `StaleMove`, when it is not). */
  srcBoard: number;
  fromLane: number;
  target: MoveTarget;
  /** The card's position key in the target lane, computed inside the transaction after both locks. */
  position: (tx: Tx) => Promise<string | 'stale' | 'exhausted'>;
  /**
   * The person moving it; null = a Flow (`meta` then carries flowId / flowName). `meta` goes on the SOURCE board's row
   * only: the target board's row says the card came in, never which flow of the other board sent it.
   */
  actorId: number | null;
  meta?: Record<string, unknown>;
};

/** SQL: the card's people who have NO seat on the target (not an active member, or no seat on a private board / Inbox). */
const noSeat = (workspaceId: number, userCol: Prisma.Sql, target: MoveTarget) => Prisma.sql`
  NOT EXISTS (
    SELECT 1 FROM workspace_members m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ${workspaceId}::int AND m.user_id = ${userCol} AND u.status = 'active'
    ${seatFilter({visibility: target.visibility, boardId: target.boardId, inboxOf: target.inboxOf})})`;

/** Moves the card inside `tx`. Throws LaneFull, LaneGone, StaleMove (or BoardGone from the rev bump): roll back. */
export async function moveCardToBoard(tx: Tx, a: BoardMove): Promise<{rev: bigint; sourceRev: bigint; position: string; number: number}> {
  const {workspaceId, cardId, srcBoard, fromLane: from, target} = a;
  const {boardId, laneId} = target;
  // Both boards, locked in id order. The target's rev is the one the moved card is stamped with; the source's
  // rev stamps the lane counter.
  const revs = new Map<number, bigint>();
  for (const id of [srcBoard, boardId].sort((x, y) => x - y)) revs.set(id, await bumpRev(tx, id, workspaceId));
  const srcRev = revs.get(srcBoard)!;
  const tgtRev = revs.get(boardId)!;

  const key = await a.position(tx);
  if (key === 'stale' || key === 'exhausted') throw new StaleMove();

  // A new number on the target board (the id, and so every link, stays; the old number is never reused).
  const number = await reserveCardNumbers(tx, boardId, workspaceId, 1);
  // The card must still be where the caller saw it; the keys of the import are of the old board.
  const {count} = await tx.card.updateMany({
    where: {id: cardId, boardId: srcBoard, laneId: from, workspaceId, archivedAt: null},
    data: {number, boardId, laneId, position: key, updatedRev: tgtRev, importId: null, externalId: null},
  });
  if (!count) throw new StaleMove();

  const room = await tx.$queryRaw<{id: number}[]>`
    UPDATE lanes SET card_count = card_count + 1, updated_rev = ${tgtRev}::bigint
    WHERE id = ${laneId}::int AND board_id = ${boardId}::int AND workspace_id = ${workspaceId}::int
      AND archived_at IS NULL AND card_count + 1 <= ${MAX_CARDS_PER_LANE}::int
    RETURNING id`;
  if (!room[0]) {
    const open = await tx.lane.findFirst({where: {id: laneId, boardId, workspaceId, archivedAt: null}, select: {id: true}});
    throw open ? new LaneFull() : new LaneGone(); // rolls back both bumps and the card update
  }
  // The source lane's counter and the exit record in ONE statement: the card row now belongs to the target board,
  // so the source board's delta learns it left only from `card_board_exits` (GET /boards/:id/changes `removed`).
  await tx.$executeRaw`
    WITH x AS (
      INSERT INTO card_board_exits (workspace_id, board_id, card_id, rev)
      VALUES (${workspaceId}::int, ${srcBoard}::int, ${cardId}::int, ${srcRev}::bigint)
    )
    UPDATE lanes SET card_count = GREATEST(card_count - 1, 0), updated_rev = ${srcRev}::bigint
    WHERE id = ${from}::int AND board_id = ${srcBoard}::int AND workspace_id = ${workspaceId}::int`;

  // Sub-cards (docs/product/features/sub-cards.md) stay on one board: the card leaves its parent and its own sub-cards
  // (they stay here), stamped with the source board's rev. Here, so the move route and the Flow action both unlink.
  await unlinkSubCardsOnBoardChange(tx, {workspaceId, cardId, fromBoardId: srcBoard, rev: srcRev, actorId: a.actorId});
  await tx.cardFieldValue.deleteMany({where: {cardId, workspaceId}});
  await tx.cardFieldOption.deleteMany({where: {cardId, workspaceId}});
  await tx.cardRecurrence.deleteMany({where: {cardId, workspaceId}});
  // Its mirror on the target board (card-links.md): the card itself is there now, so the mirror goes.
  await tx.$executeRaw`
    DELETE FROM card_mirrors WHERE card_id = ${cardId}::int AND board_id = ${boardId}::int AND workspace_id = ${workspaceId}::int`;

  // Labels follow by name; the old board's labels are then removed from the card.
  await tx.$executeRaw`
    INSERT INTO card_labels (card_id, label_id)
    SELECT DISTINCT ${cardId}::int, l2.id
    FROM card_labels cl
    JOIN labels l1 ON l1.id = cl.label_id AND l1.board_id = ${srcBoard}::int AND l1.workspace_id = ${workspaceId}::int
    JOIN labels l2 ON l2.board_id = ${boardId}::int AND l2.workspace_id = ${workspaceId}::int AND lower(l2.name) = lower(l1.name)
    WHERE cl.card_id = ${cardId}::int
    ON CONFLICT DO NOTHING`;
  await tx.$executeRaw`
    DELETE FROM card_labels cl USING labels l1
    WHERE cl.card_id = ${cardId}::int AND cl.label_id = l1.id AND l1.board_id = ${srcBoard}::int`;

  // People without a seat on the target leave the card; the others' notifications follow it.
  await tx.$executeRaw`
    DELETE FROM card_members cm WHERE cm.card_id = ${cardId}::int AND cm.workspace_id = ${workspaceId}::int AND ${noSeat(workspaceId, Prisma.sql`cm.user_id`, target)}`;
  await tx.$executeRaw`
    DELETE FROM card_watchers w WHERE w.card_id = ${cardId}::int AND ${noSeat(workspaceId, Prisma.sql`w.user_id`, target)}`;
  // Voting (docs/product/features/card-voting.md): their votes go too, and the count drops by as many, in ONE
  // statement (the card row is already stamped with the target's rev above).
  await tx.$executeRaw`
    WITH v AS (
      DELETE FROM card_votes cv WHERE cv.card_id = ${cardId}::int AND cv.workspace_id = ${workspaceId}::int
        AND ${noSeat(workspaceId, Prisma.sql`cv.user_id`, target)}
      RETURNING 1)
    UPDATE cards SET vote_count = GREATEST(vote_count - (SELECT count(*) FROM v)::int, 0)
    WHERE id = ${cardId}::int AND workspace_id = ${workspaceId}::int AND EXISTS (SELECT 1 FROM v)`;
  // A checklist item keeps its text and day but loses a person who cannot see the target board.
  await tx.$executeRaw`
    UPDATE checklist_items ci SET assignee_id = NULL
    FROM checklists cl
    WHERE cl.id = ci.checklist_id AND cl.card_id = ${cardId}::int AND cl.workspace_id = ${workspaceId}::int
      AND ci.workspace_id = ${workspaceId}::int AND ci.assignee_id IS NOT NULL
      AND ${noSeat(workspaceId, Prisma.sql`ci.assignee_id`, target)}`;
  await tx.$executeRaw`
    DELETE FROM notifications n WHERE n.card_id = ${cardId}::int AND n.workspace_id = ${workspaceId}::int AND ${noSeat(workspaceId, Prisma.sql`n.user_id`, target)}`;
  await tx.notification.updateMany({where: {cardId, workspaceId}, data: {boardId}});

  const facts = {fromBoard: srcBoard, toBoard: boardId, from, to: laneId};
  await tx.activity.createMany({
    data: [srcBoard, boardId].map(b => ({
      workspaceId, boardId: b, cardId, actorId: a.actorId, kind: 'card.moved',
      meta: (b === srcBoard ? {...(a.meta ?? {}), ...facts} : facts) as Prisma.InputJsonValue,
    })),
  });
  return {rev: tgtRev, sourceRev: srcRev, position: key, number};
}
