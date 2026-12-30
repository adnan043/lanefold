import {Hono} from 'hono';
import {generateKeyBetween} from 'fractional-indexing';

import {Prisma, type PrismaClient} from '../../generated/prisma/client';
import {LaneFull, LaneGone, moveCardToBoard, type MoveTarget, StaleMove} from '../card-board-move';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {reserveCardNumbers} from '../card-number';
import {notifyWatchers} from '../card-watch';
import {MAX_CARDS_PER_LANE} from '../entitlements';
import {boardAccessGated, workspaceReadOnly} from '../board-access-via';
import {notFound} from '../workspaces';
import {idOf} from '../validation';
import {atomically, body, cardCtx, errAt, Gone, noStore, refused, seatFilter, send} from './card-detail';
import {bumpRev, cardFinder, cardKeyAfter, writeTx, type Tx} from './boards';
import {copyCardParts} from '../card-copy';
import {afterResponse} from '../after-response';
import {webhooksAfterResponse} from '../webhooks/deliver';

/**
 * A card to ANOTHER board of the same workspace: move it (it keeps its id, so every link to it still works) or copy it.
 *
 *   POST /cards/:id/move-to-board  {boardId, laneId, afterId?}   move; end of the lane when afterId is missing
 *   POST /cards/:id/copy-to-board  {boardId, laneId}             copy, last in the lane
 *
 * Rules (all server side; the client only offers them):
 *  - The caller needs WRITE on the source card (cardCtx: 404 other workspace / no seat, 403 viewer, 409 archived board
 *    or read-only workspace) AND write on the target board (boardAccess: 404 when it is not visible to them, 403 viewer,
 *    409 archived or read-only). A board of another workspace is a 404, never a copy across workspaces. A
 *    personal Inbox is never a target (404).
 *  - The target lane must be an open lane OF THE TARGET BOARD and below MAX_CARDS_PER_LANE (409 lane_card_limit).
 *  - Same board: 422, the normal move route does that.
 *  - A MOVE: labels follow by name (case-insensitive; labels with no namesake on the target are dropped); assignees and
 *    followers and checklist-item people stay only while they have a seat on the target (private board seat, Inbox owner); notifications of this card
 *    for people with no seat there are deleted and the rest point at the new board; custom field values and the repeat rule
 *    belong to the old board and are removed; checklists,
 *    comments and attachments stay; it leaves its parent card and its own sub-cards stay behind (sub-cards.md). Both boards get a rev bump in ONE transaction, locked in id order (no deadlock).
 *    The source board records the exit (`card_board_exits`, its rev of the move): its delta lists the card in `removed`.
 *  - A COPY: title, description, priority, estimate, dates, checklists (unticked), labels by name and assignees with a
 *    seat. No comments, attachments, field values, dependencies or repeat rule.
 *  - Flows do not run for a cross-board move or copy.
 *  - The move itself is `moveCardToBoard` (card-board-move.ts), shared with the Flow action `move_board`.
 */


const targetBody = (withAfter: boolean) =>
  body(v => {
    const boardId = v.boardId;
    const laneId = v.laneId;
    if (typeof boardId !== 'number' || !Number.isSafeInteger(boardId) || boardId <= 0 || boardId > 2_147_483_647) {
      return errAt('boardId', {code: 'required', message: 'Choose a board.'});
    }
    if (typeof laneId !== 'number' || !Number.isSafeInteger(laneId) || laneId <= 0 || laneId > 2_147_483_647) {
      return errAt('laneId', {code: 'required', message: 'Choose a list.'});
    }
    let afterId: number | null = null;
    if (withAfter && v.afterId !== undefined && v.afterId !== null) {
      if (typeof v.afterId !== 'number' || !Number.isSafeInteger(v.afterId) || v.afterId <= 0 || v.afterId > 2_147_483_647) {
        return errAt('afterId', {code: 'invalid', message: 'Unknown position.'});
      }
      afterId = v.afterId;
    }
    return {ok: true as const, value: {boardId, laneId, afterId}};
  });

/** Right after sibling `afterId`, or LAST in the lane when it is missing (the move route's null means first; here it means end). */
async function keyFor(db: PrismaClient | Tx, workspaceId: number, laneId: number, afterId: number | null) {
  if (afterId !== null) return cardKeyAfter(db, workspaceId, laneId, afterId, null);
  const last = await cardFinder(db, workspaceId, laneId)({}, 'desc');
  return generateKeyBetween(last?.position ?? null, null);
}

type Target = MoveTarget;
type Refuse = {status: 403 | 404 | 409; body: ReturnType<typeof problem>};
const refuseWith = (status: Refuse['status'], error: string, message: string): Refuse => ({status, body: problem(error, message)});

/** The target board and lane, proven writable for this person and in the SAME workspace as the card. */
async function targetFor(db: PrismaClient, userId: number, workspaceId: number, boardId: number, laneId: number): Promise<Target | Refuse> {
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
const isRefuse = (r: Target | Refuse): r is Refuse => 'status' in r;

export const cardMoveBoardRoutes = new Hono()
  .post('/cards/:id/move-to-board', targetBody(true), withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const ctx = await cardCtx(db, userId, idOf(c.req.param('id')), 'write');
    if (refused(ctx)) return send(c, ctx);
    const {boardId, laneId, afterId} = c.req.valid('json');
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
  })

  .post('/cards/:id/copy-to-board', targetBody(false), withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    // Reading the source is enough to copy it; the right that matters is write on the target.
    const ctx = await cardCtx(db, userId, idOf(c.req.param('id')), 'read');
    if (refused(ctx)) return send(c, ctx);
    if (ctx.card.archivedAt) return notFound(c, 'card');
    const {boardId, laneId} = c.req.valid('json');
    const {workspaceId} = ctx;
    // A private board's (or an Inbox's) card leaving it: only someone who may write there, as moving it needs. A
    // read-only seat could otherwise copy its description and checklists to a board the whole workspace sees.
    if ((ctx.access.visibility === 'private' || ctx.inboxOf !== null) && boardId !== ctx.boardId && !ctx.access.canWrite) {
      return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    }
    // The target check and the source read side by side (the source is already proven readable by cardCtx).
    const [target, src] = await Promise.all([targetFor(db, userId, ctx.workspaceId, boardId, laneId), db.card.findFirst({
      where: {id: ctx.cardId, boardId: ctx.boardId, workspaceId, archivedAt: null},
      select: {
        title: true, descriptionMd: true, priority: true, estimateMinutes: true, startDate: true, dueDate: true, coverColor: true, coverFull: true,
        labels: {select: {label: {select: {name: true}}}, take: 50},
        members: {select: {userId: true}, take: 50},
        checklists: {orderBy: [{position: 'asc'}, {id: 'asc'}], take: 20, select: {title: true, position: true, items: {orderBy: [{position: 'asc'}, {id: 'asc'}], take: 100, select: {text: true, position: true}}}},
      },
    })]);
    if (isRefuse(target)) return c.json(target.body, target.status);
    if (!src) return notFound(c, 'card');
    const out = await atomically(db, async tx => copyInto(tx, {workspaceId, userId, sourceCardId: ctx.cardId, src, target}))
      .catch(err => { if (err instanceof LaneFull) return 'full' as const; throw err; });
    if (out === 'full') return c.json(problem('lane_card_limit', `A list holds up to ${MAX_CARDS_PER_LANE} cards.`), 409);
    if (!out || typeof out !== 'object') return notFound(c, 'card');
    // Roadmap item 12: the copy is a new card on the board it went to.
    await webhooksAfterResponse(c, db, [{type: 'card.created', workspaceId, boardId: out.boardId, cardId: out.cardId, actorId: userId}]);
    return c.json(out, 201);
  });

const stale = (c: {json: (b: unknown, s: 409) => Response}) => c.json(problem('stale', 'That changed while you were working. Reloading the board.'), 409);

type CopySource = {
  title: string; descriptionMd: string; priority: string; estimateMinutes: number | null; startDate: Date | null; dueDate: Date | null; coverColor: string | null; coverFull: boolean;
  labels: {label: {name: string}}[]; members: {userId: number}[];
  checklists: {title: string; position: string; items: {text: string; position: string}[]}[];
};

async function copyInto(tx: Tx, a: {workspaceId: number; userId: number; sourceCardId: number; src: CopySource; target: Target}) {
  const {workspaceId, userId, src, target} = a;
  const rev = await bumpRev(tx, target.boardId, workspaceId);
  const last = await tx.card.findFirst({where: {workspaceId, laneId: target.laneId, archivedAt: null}, orderBy: [{position: 'desc'}, {id: 'desc'}], select: {position: true}});
  const room = await tx.$queryRaw<{id: number}[]>`
    UPDATE lanes SET card_count = card_count + 1, updated_rev = ${rev}::bigint
    WHERE id = ${target.laneId}::int AND board_id = ${target.boardId}::int AND workspace_id = ${workspaceId}::int
      AND archived_at IS NULL AND card_count + 1 <= ${MAX_CARDS_PER_LANE}::int
    RETURNING id`;
  if (!room[0]) {
    const open = await tx.lane.findFirst({where: {id: target.laneId, boardId: target.boardId, workspaceId, archivedAt: null}, select: {id: true}});
    // Throw (not return) so the transaction rolls back the rev bump: a refused copy leaves the board untouched.
    throw open ? new LaneFull() : new Gone();
  }
  const names = [...new Set(src.labels.map(l => l.label.name.toLowerCase()))];
  const labelIds = names.length
    ? await tx.$queryRaw<{id: number}[]>`
        SELECT DISTINCT ON (lower(name)) id FROM labels
        WHERE board_id = ${target.boardId}::int AND workspace_id = ${workspaceId}::int AND lower(name) IN (${Prisma.join(names)})
        ORDER BY lower(name), id LIMIT 50`
    : [];
  const people = src.members.length
    ? await tx.$queryRaw<{id: number}[]>`
        SELECT u.id FROM workspace_members m JOIN users u ON u.id = m.user_id
        WHERE m.workspace_id = ${workspaceId}::int AND u.status = 'active' AND u.id IN (${Prisma.join(src.members.map(m => m.userId))})
        ${seatFilter({visibility: target.visibility, boardId: target.boardId, inboxOf: target.inboxOf})}
        LIMIT 50`
    : [];
  const items = src.checklists.reduce((n, l) => n + l.items.length, 0);
  const title = `${src.title} (copy)`.slice(0, 200);
  const number = await reserveCardNumbers(tx, target.boardId, workspaceId, 1);
  const copy = await tx.card.create({
    data: {
      number,
      boardId: target.boardId, laneId: target.laneId, workspaceId, title,
      descriptionMd: src.descriptionMd, priority: src.priority, estimateMinutes: src.estimateMinutes, startDate: src.startDate, dueDate: src.dueDate,
      coverColor: src.coverColor, coverFull: src.coverFull,
      position: generateKeyBetween(last?.position ?? null, null),
      checklistTotal: items, checklistDone: 0, updatedRev: rev, createdBy: userId,
    },
    select: {id: true},
  });
  // One statement per table, not one INSERT per row (card-copy.ts).
  await copyCardParts(tx, workspaceId, copy.id, {
    labels: labelIds.map(l => ({labelId: l.id})),
    members: people.map(p => ({userId: p.id})),
    fieldValues: [],
    checklists: src.checklists,
  });
  await tx.cardWatcher.createMany({data: [{cardId: copy.id, userId}], skipDuplicates: true});
  await tx.activity.create({data: {workspaceId, boardId: target.boardId, cardId: copy.id, actorId: userId, kind: 'card.created', meta: {title, copiedFrom: a.sourceCardId}}});
  return {cardId: copy.id, number, boardId: target.boardId, laneId: target.laneId, rev: String(rev)};
}
