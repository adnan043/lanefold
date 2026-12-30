import {generateKeyBetween} from 'fractional-indexing';
import type {PrismaClient} from '../../generated/prisma/client';
import {problem} from '../../platform/guards';
import {afterResponse} from '../after-response';
import {notifyWatchers} from '../card-watch';
import {isForeignKeyViolation} from '../db-errors';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {MAX_CARDS_PER_LANE} from '../entitlements';
import {runFlows} from '../flows/engine';
import {linkRefusal, linkState, REFUSALS, SUB_CARDS_PER_PARENT, subCardsOf, type LinkRefusal, type SubCardOut} from '../sub-cards';
import {webhooksAfterResponse} from '../webhooks/deliver';
import {bumpRev, writeTx, type Tx} from './boards';
import {cardCtx, refused, send, type Ctx} from './card-detail';
import type {SiteReq} from './request';

/**
 * Sub-cards (docs/product/features/sub-cards.md, roadmap item 10): the core the website's routes (routes/sub-cards.ts,
 * whose header has the full rules) and the token clients' routes (`mobile/v1/`, the MCP server) share. Moved here as it
 * was (roadmap item 21). Reading needs read on the card; every write needs write on its board (cardCtx 'write') and
 * refuses the store's read-only demo admin (ROADMAP D11); one transaction each, the board's row lock first.
 */

/** A new card made as a sub-card (`title`), or an existing card of the same board linked as one (`cardId`). */
export type SubCardInput = {title: string} | {cardId: number};

/** Thrown in a transaction to roll it back and answer with a named refusal. */
export class Refuse extends Error {
  constructor(readonly status: 404 | 409 | 422, readonly code: string, readonly words: string, readonly field?: string) {
    super(code);
  }
}
export const refusal = (why: LinkRefusal) => {
  const r = REFUSALS[why];
  return new Refuse(r.status, r.code, r.words, r.field);
};
export const gone = () => new Refuse(404, 'not_found', 'No such card.');
export const laneFull = () => new Refuse(409, 'lane_card_limit', `A list holds up to ${MAX_CARDS_PER_LANE} cards.`);
export const laneArchived = () => new Refuse(409, 'lane_archived', "This card's list is archived. Restore the list first.");

/** Runs a write; a Refuse becomes its answer, a row that vanished (a foreign key) a 404. */
export async function attempt<T>(db: PrismaClient, fn: (tx: Tx) => Promise<T>): Promise<T | Refuse> {
  try {
    return await writeTx(db, fn);
  } catch (error) {
    if (error instanceof Refuse) return error;
    if (isForeignKeyViolation(error)) return gone();
    throw error;
  }
}

export const answer = (c: {json: (b: unknown, s: 404 | 409 | 422) => Response}, r: Refuse) =>
  r.status === 422 && r.field
    ? c.json({...problem('invalid_input', r.words), fields: {[r.field]: r.words}, fieldCodes: {[r.field]: r.code}}, 422)
    : c.json(problem(r.code, r.words), r.status);

/** A sub-card as the panel lists it (its number only while the board shows numbers). */
export const shown = (ctx: Ctx, r: Omit<SubCardOut, 'archived'> & {archived?: boolean}): SubCardOut => ({...r, number: ctx.access.cardNumbers ? r.number : null, archived: r.archived === true});

/**
 * Make a new card at the bottom of the parent's list, as its sub-card, inside the caller's transaction (after its
 * `bumpRev`). The parent's state is read under that lock: still open on this board, room for one more, one level. Then
 * ONE statement takes room in the list (a conditional update: the list composer's rule; never an archived list),
 * reserves the card number on the board row we already hold and reads the list's last key (every add to the list needs
 * this lock, so none can slip in); then the card. A refusal rolls everything back (a converted item stays). The caller finishes with `linkWritten` (activity, the parent's stamp, the maker following it).
 */
export async function makeSubCard(tx: Tx, ctx: Ctx, userId: number, rev: bigint, title: string, completed: boolean) {
  const {workspaceId, boardId, cardId: parentId} = ctx;
  const state = await linkState(tx, workspaceId, boardId, parentId, null);
  if (state.parentLaneId === null) throw gone();
  const why = linkRefusal({parentId, ...state});
  if (why) throw refusal(why);
  const laneId = state.parentLaneId;
  const [room] = await tx.$queryRaw<{lane_name: string | null; number: number | null; last: string | null; lane_archived: boolean}[]>`
    WITH l AS (
      UPDATE lanes SET card_count = card_count + 1, updated_rev = ${rev}::bigint
      WHERE id = ${laneId}::int AND board_id = ${boardId}::int AND workspace_id = ${workspaceId}::int
        AND archived_at IS NULL AND card_count + 1 <= ${MAX_CARDS_PER_LANE}::int
      RETURNING name
    ), b AS (
      UPDATE boards SET next_card_number = next_card_number + 1
      WHERE id = ${boardId}::int AND workspace_id = ${workspaceId}::int AND EXISTS (SELECT 1 FROM l)
      RETURNING next_card_number - 1 AS number
    )
    SELECT (SELECT name FROM l) AS lane_name, (SELECT number FROM b) AS number,
           (SELECT position FROM cards WHERE workspace_id = ${workspaceId}::int AND lane_id = ${laneId}::int AND archived_at IS NULL
            ORDER BY position COLLATE "C" DESC, id DESC LIMIT 1) AS last,
           EXISTS (SELECT 1 FROM lanes WHERE id = ${laneId}::int AND archived_at IS NOT NULL) AS lane_archived`;
  if (!room || room.lane_archived) throw laneArchived();
  if (room.lane_name === null || room.number === null) throw laneFull();
  const made = await tx.card.create({
    data: {
      number: room.number,
      boardId,
      laneId,
      workspaceId,
      title,
      position: generateKeyBetween(room.last, null),
      parentCardId: parentId,
      completedAt: completed ? new Date() : null,
      updatedRev: rev,
      createdBy: userId,
    },
    select: {id: true, number: true, title: true, laneId: true},
  });
  return {...made, laneName: room.lane_name ?? ''};
}

export type ActivityIn = {cardId: number; kind: string; meta: object};

/**
 * Finish a link write in ONE statement: the parent stamped with the write's rev (its progress and panel refresh),
 * activity on both cards (ids only in `meta`) plus `extra` rows, and for a made card its maker following it (the list
 * composer's rule).
 */
export async function linkWritten(tx: Tx, ctx: Ctx, userId: number, rev: bigint, subCardId: number, added: boolean, extra: ActivityIn[] = [], follow = false) {
  const {workspaceId, boardId, cardId: parentId} = ctx;
  const rows: ActivityIn[] = [
    ...extra,
    {cardId: parentId, kind: added ? 'card.subcard_added' : 'card.subcard_removed', meta: {subCardId}},
    {cardId: subCardId, kind: added ? 'card.subcard_parent_set' : 'card.subcard_parent_unset', meta: {parentId}},
  ];
  await tx.$executeRaw`
    WITH s AS (
      UPDATE cards SET updated_rev = ${rev}::bigint WHERE id = ${parentId}::int AND board_id = ${boardId}::int AND workspace_id = ${workspaceId}::int
      RETURNING id
    ), w AS (
      INSERT INTO card_watchers (card_id, user_id) SELECT ${subCardId}::int, ${userId}::int WHERE ${follow}::boolean
      ON CONFLICT DO NOTHING
    )
    INSERT INTO activity (workspace_id, board_id, card_id, actor_id, kind, meta)
    SELECT ${workspaceId}::int, ${boardId}::int, x.card_id, ${userId}::int, x.kind, x.meta::jsonb
    FROM unnest(${rows.map(r => r.cardId)}::int[], ${rows.map(r => r.kind)}::text[], ${rows.map(r => JSON.stringify(r.meta))}::text[]) AS x(card_id, kind, meta)`;
}

/** After a made card's answer, as the list composer does: its board's watchers first, then Flows, then webhooks. */
export async function announceMade(c: Parameters<typeof webhooksAfterResponse>[0], db: PrismaClient, ctx: Ctx, userId: number, made: {id: number; laneId: number}) {
  const {workspaceId, boardId} = ctx;
  await afterResponse(c, 'sub-card created', async () => {
    await notifyWatchers(db, {workspaceId, boardId, cardId: made.id}, userId, 'card_created');
    await runFlows(db, [{kind: 'card_created', workspaceId, boardId, cardId: made.id, laneId: made.laneId}]);
  });
  await webhooksAfterResponse(c, db, [{type: 'card.created', workspaceId, boardId, cardId: made.id, actorId: userId}]);
}

/* ------------------------------------------------------------- operations */

export async function cardSubCards(c: SiteReq, cardId: number | undefined) {
  const db = c.var.db;
  const ctx = await cardCtx(db, c.var.viewer.id!, cardId, 'read');
  if (refused(ctx)) return send(c, ctx);
  const {parent, subCards} = await subCardsOf(db, ctx.workspaceId, ctx.boardId, ctx.cardId);
  const open = subCards.filter(s => !s.archived);
  return c.json({
    parent,
    subCards,
    done: open.filter(s => s.completed).length,
    total: open.length,
    max: SUB_CARDS_PER_PARENT,
    canWrite: ctx.access.canWrite && !ctx.access.archived && !ctx.card.archivedAt,
  });
}

export async function addSubCard(c: SiteReq, cardId: number | undefined, input: SubCardInput) {
  const db = c.var.db;
  const userId = c.var.viewer.id!;
  const [demo, ctx] = await Promise.all([isDemoViewer(c), cardCtx(db, userId, cardId, 'write')]);
  if (demo) return refuseDemo(c);
  if (refused(ctx)) return send(c, ctx);
  const {workspaceId, boardId, cardId: parentId} = ctx;
  if ('title' in input) {
    const out = await attempt(db, async tx => {
      const rev = await bumpRev(tx, boardId, workspaceId);
      const made = await makeSubCard(tx, ctx, userId, rev, input.title, false);
      await linkWritten(tx, ctx, userId, rev, made.id, true, [{cardId: made.id, kind: 'card.created', meta: {title: made.title}}], true);
      return {made, rev};
    });
    if (out instanceof Refuse) return answer(c, out);
    await announceMade(c, db, ctx, userId, out.made);
    const subCard = shown(ctx, {...out.made, completed: false});
    return c.json({subCard, rev: String(out.rev)}, 201);
  }
  const childId = input.cardId;
  const out = await attempt(db, async tx => {
    const rev = await bumpRev(tx, boardId, workspaceId);
    const state = await linkState(tx, workspaceId, boardId, parentId, childId);
    if (state.parentLaneId === null) throw gone();
    const why = linkRefusal({parentId, ...state});
    if (why) throw refusal(why);
    // ONE statement: the link, only for a card of this board with no parent (what was just checked, under the lock).
    // An archived card may be linked: that is how Undo puts back a removed archived sub-card (not counted while archived).
    const [linked] = await tx.$queryRaw<{id: number; number: number | null; title: string; lane_id: number; lane_name: string; completed: boolean; archived: boolean}[]>`
      UPDATE cards c SET parent_card_id = ${parentId}::int, updated_rev = ${rev}::bigint
      FROM lanes l
      WHERE c.id = ${childId}::int AND c.board_id = ${boardId}::int AND c.workspace_id = ${workspaceId}::int
        AND c.parent_card_id IS NULL AND l.id = c.lane_id
      RETURNING c.id, c.number, c.title, c.lane_id, l.name AS lane_name, (c.completed_at IS NOT NULL) AS completed, (c.archived_at IS NOT NULL) AS archived`;
    if (!linked) throw refusal('not_on_board');
    await linkWritten(tx, ctx, userId, rev, childId, true);
    return {linked, rev};
  });
  if (out instanceof Refuse) return answer(c, out);
  const {linked} = out;
  const subCard = shown(ctx, {id: linked.id, number: linked.number, title: linked.title, laneId: linked.lane_id, laneName: linked.lane_name, completed: linked.completed, archived: linked.archived});
  return c.json({subCard, rev: String(out.rev)}, 201);
}
