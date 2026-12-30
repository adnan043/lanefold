import {generateKeyBetween} from 'fractional-indexing';

import type {PrismaClient} from '../../generated/prisma/client';
import {LaneFull, LaneGone, moveCardToBoard, type MoveTarget, StaleMove} from '../card-board-move';
import {problem} from '../../platform/guards';
import {notifyWatchers} from '../card-watch';
import {MAX_CARDS_PER_LANE} from '../entitlements';
import {boardAccessGated, workspaceReadOnly} from '../board-access-via';
import {afterResponse} from '../after-response';
import {webhooksAfterResponse} from '../webhooks/deliver';
import {cardFinder, cardKeyAfter, writeTx, type Tx} from './boards';
import {cardCtx, refused, send} from './card-detail';
import type {SiteReq} from './request';

/**
 * A card to ANOTHER board of the same workspace (docs/product/features: card-move-board): the core the website's
 * `POST /cards/:id/move-to-board` (routes/card-move-board.ts, whose header has the full rules) and the token clients'
 * move (`mobile/v1/`, the MCP server) share. Moved here as it was (roadmap item 21). Write on the source card AND on the
 * target board; a board of another workspace or an Inbox is a 404; the move itself is `moveCardToBoard`
 * (card-board-move.ts), shared with the Flow action `move_board`.
 */

/** Where the card goes: an open list of another board of its workspace; LAST in the list when `afterId` is null. */
export type BoardMoveTarget = {boardId: number; laneId: number; afterId: number | null};

/** Right after sibling `afterId`, or LAST in the lane when it is missing (the move route's null means first; here it means end). */
async function keyFor(db: PrismaClient | Tx, workspaceId: number, laneId: number, afterId: number | null) {
  if (afterId !== null) return cardKeyAfter(db, workspaceId, laneId, afterId, null);
  const last = await cardFinder(db, workspaceId, laneId)({}, 'desc');
  return generateKeyBetween(last?.position ?? null, null);
}

export type Target = MoveTarget;
export type Refuse = {status: 403 | 404 | 409; body: ReturnType<typeof problem>};
const refuseWith = (status: Refuse['status'], error: string, message: string): Refuse => ({status, body: problem(error, message)});

/** The target board and lane, proven writable for this person and in the SAME workspace as the card. */
export async function targetFor(db: PrismaClient, userId: number, workspaceId: number, boardId: number, laneId: number): Promise<Target | Refuse> {
  // boardAccess() and the grace clock in one query (board-access-via.ts); its `inbox` replaces a second board read.
  const gated = await boardAccessGated(db, boardId, userId);
  const access = gated?.access;
  if (!gated || !access || access.workspaceId !== workspaceId) return refuseWith(404, 'not_found', 'No such board.');
  if (!access.canWrite) return refuseWith(403, 'forbidden', 'You do not have access to this.');
  if (access.archived) return refuseWith(409, 'board_archived', 'This board is archived.');
  const [readOnly, lane] = await Promise.all([
    workspaceReadOnly(db, workspaceId, gated.graceUntil),
    db.lane.findFirst({where: {id: laneId, boardId, workspaceId, archivedAt: null}, select: {id: true}}),
  ]);
  if (readOnly) return refuseWith(409, 'workspace_read_only', 'This workspace is read-only until its plan limits are fixed.');
  if (!lane) return refuseWith(404, 'not_found', 'No such list.');
  // A personal Inbox is never a target (its own cap and rules live in the Inbox routes): it does not exist for this call.
  if (access.inbox) return refuseWith(404, 'not_found', 'No such board.');
  return {boardId, laneId, visibility: access.visibility, inboxOf: null};
}
export const isRefuse = (r: Target | Refuse): r is Refuse => 'status' in r;

const stale = (c: {json: (b: unknown, s: 409) => Response}) => c.json(problem('stale', 'That changed while you were working. Reloading the board.'), 409);

export async function moveCardToOtherBoard(c: SiteReq, cardId: number | undefined, input: BoardMoveTarget) {
  const db = c.var.db;
  const userId = c.var.viewer.id!;
  const ctx = await cardCtx(db, userId, cardId, 'write');
  if (refused(ctx)) return send(c, ctx);
  const {boardId, laneId, afterId} = input;
  if (boardId === ctx.boardId) return c.json(problem('same_board', 'The card is already on this board. Move it to a list instead.'), 422);
  const target = await targetFor(db, userId, ctx.workspaceId, boardId, laneId);
  if (isRefuse(target)) return c.json(target.body, target.status);
  const {workspaceId} = ctx;
  const from = ctx.card.laneId;
  const srcBoard = ctx.boardId;
  // No early key check: a stale `afterId` is answered from inside the transaction (Stale: 409, everything rolled back).

  // The move itself is the shared core (card-board-move.ts), also used by the Flow action `move_board`.
  const out = await writeTx(db, tx =>
      moveCardToBoard(tx, {
        workspaceId, cardId: ctx.cardId, srcBoard, fromLane: from, target, actorId: userId,
        position: t => keyFor(t, workspaceId, laneId, afterId),
      }),
    )
    .catch(err => {
      if (err instanceof LaneFull) return 'full' as const;
      if (err instanceof LaneGone) return 'gone' as const;
      if (err instanceof StaleMove) return 'stale' as const;
      throw err;
    });
  if (out === 'full') return c.json(problem('lane_card_limit', `A list holds up to ${MAX_CARDS_PER_LANE} cards.`), 409);
  if (out === 'gone') return c.json(problem('not_found', 'No such list.'), 404);
  if (out === 'stale') return stale(c);
  await afterResponse(c, 'card watchers', () => notifyWatchers(db, {workspaceId, boardId, cardId: ctx.cardId}, userId, 'card_moved'));
  // Roadmap item 12: `card.moved` on the board it is on now.
  await webhooksAfterResponse(c, db, [{type: 'card.moved', workspaceId, boardId, cardId: ctx.cardId, actorId: userId, fromListId: from, toListId: laneId}]);
  return c.json({ok: true, boardId, laneId, position: out.position, number: out.number, rev: String(out.rev), sourceRev: String(out.sourceRev)});
}
