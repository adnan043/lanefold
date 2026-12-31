import {Hono} from 'hono';
import {generateKeyBetween} from 'fractional-indexing';

import {Prisma} from '../../generated/prisma/client';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {LINK_KINDS, MIRRORS_PER_BOARD, MIRRORS_PER_CARD, type LinkKind} from '../card-links';
import {lockNamed} from '../soft-limit';
import {idOf} from '../validation';
import {notFound} from '../workspaces';
import {boardFor, bumpRev, refused as boardRefused} from './boards';
import {body, cardCtx, errAt, noStore, refused, send} from './card-detail';
import {addCardLink, answer, attempt, bumpBoards, cardLinks, mirrorFor, Refuse, stampCards, stampSource} from '../services/card-links';

/**
 * Card links and mirror cards (docs/product/features/card-links.md, roadmap item 9). Mounted ONCE at `/` in `app.ts`.
 *
 *   GET    /cards/:id/links                    the card's links and the boards it is mirrored on (the panel)
 *   POST   /cards/:id/links      {cardId, kind}  link another card: relates | duplicates | duplicated_by
 *   DELETE /cards/:id/links/:linkId           remove a link (Undo posts it again)
 *   POST   /cards/:id/mirrors    {boardId, laneId}   show the card on another board of the workspace
 *   DELETE /mirrors/:id                       remove a mirror (never the card)
 *   POST   /mirrors/:id/move     {laneId, afterId?}  move a mirror on its board (never the card)
 *
 * Who:
 *  - Reading links: whoever may read the card (cardCtx 'read'). A linked card whose board they can't open comes back
 *    as `card: null`, with no title, number or board name (the SQL never selects them for it: card-links.ts).
 *  - Adding or removing a link: write on the card's board (cardCtx 'write': no access 404, a viewer 403, an archived
 *    board or a read-only workspace 409, an archived card 404) AND read on the other card (else 404, never confirming
 *    it exists). Same workspace only. Never a `blocks` link (blocking dependencies stay removed, ROADMAP D1).
 *  - Mirroring: read on the source card (open, on an open board) AND write on the target board (boardFor 'write'),
 *    the same workspace, another board than the card's own. Moving or removing a mirror: write on the mirror's board.
 *  - The store's read-only demo admin is refused on every write (403, ROADMAP D11), checked in parallel with access.
 * Writes: one transaction; links write an activity row on both cards and bump both boards' revs (in id order, after
 * the named lock that keeps the per-card cap honest), so open panels re-read; mirrors bump the mirror board's rev, so
 * open copies of it get the change through the existing changes sync, and write an activity row on the source card;
 * they bump the source card's board too and stamp the card, so its open panels refresh "Mirrored on". A change to a
 * mirrored card bumps the mirror boards after the answer (live.ts `bumpMirrorBoards`), so their faces stay live.
 * Activity `meta` holds the link's or mirror's own id only (`/cards/:id/activity` returns it as is): a reader of one card
 * never learns the other card or the other board from it.
 */

const LINK_KIND_SET = new Set<string>(LINK_KINDS);
const MAX_ID = 2_147_483_647;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= MAX_ID;

const linkBody = body(v => {
  if (!isId(v.cardId)) return errAt('cardId', {code: 'required', message: 'Choose a card.'});
  if (typeof v.kind !== 'string' || !LINK_KIND_SET.has(v.kind)) return errAt('kind', {code: 'invalid', message: 'Choose how the cards are linked.'});
  return {ok: true, value: {cardId: v.cardId, kind: v.kind as LinkKind}};
});

const mirrorBody = body(v => {
  if (!isId(v.boardId)) return errAt('boardId', {code: 'required', message: 'Choose a board.'});
  if (!isId(v.laneId)) return errAt('laneId', {code: 'required', message: 'Choose a list.'});
  return {ok: true, value: {boardId: v.boardId, laneId: v.laneId}};
});

/** `afterId` missing: the end of the list; null: the top; a mirror id: right after that mirror. */
const moveBody = body(v => {
  if (!isId(v.laneId)) return errAt('laneId', {code: 'required', message: 'Choose a list.'});
  if (v.afterId !== undefined && v.afterId !== null && !isId(v.afterId)) return errAt('afterId', {code: 'invalid', message: 'Unknown position.'});
  return {ok: true, value: {laneId: v.laneId, afterId: v.afterId === undefined ? undefined : (v.afterId as number | null)}};
});

export const cardLinkRoutes = new Hono()
  /* ------------------------------------------------------------ links */
  .get('/cards/:id/links', withViewer, requireAuth, withDb, noStore, async c => cardLinks(c, idOf(c.req.param('id'))))

  .post('/cards/:id/links', linkBody, withViewer, requireAuth, withDb, noStore, async c => addCardLink(c, idOf(c.req.param('id')), c.req.valid('json')))

  .delete('/cards/:id/links/:linkId', withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const linkId = idOf(c.req.param('linkId'));
    const [demo, ctx] = await Promise.all([isDemoViewer(c), cardCtx(db, userId, idOf(c.req.param('id')), 'write')]);
    if (demo) return refuseDemo(c);
    if (refused(ctx)) return send(c, ctx);
    if (!linkId) return notFound(c, 'link');
    const workspaceId = ctx.workspaceId;
    const out = await attempt(db, async tx => {
      // ONE statement: only a link OF THIS CARD, in its workspace; the other card's board comes back for its rev.
      const removed = await tx.$queryRaw<{other_id: number; other_board: number; kind: string}[]>`
        DELETE FROM card_links k USING cards o
        WHERE k.id = ${linkId}::int AND k.workspace_id = ${workspaceId}::int AND (k.card_id = ${ctx.cardId}::int OR k.linked_card_id = ${ctx.cardId}::int)
          AND k.kind IN ('relates', 'duplicates')
          AND o.id = CASE WHEN k.card_id = ${ctx.cardId}::int THEN k.linked_card_id ELSE k.card_id END AND o.workspace_id = k.workspace_id
        RETURNING o.id AS other_id, o.board_id AS other_board, k.kind`;
      const gone = removed[0];
      if (!gone) throw new Refuse(404, 'not_found', 'No such link.');
      const meta = {linkId, kind: gone.kind};
      await tx.activity.createMany({
        data: [
          {workspaceId, boardId: ctx.boardId, cardId: ctx.cardId, actorId: userId, kind: 'card.link_removed', meta},
          {workspaceId, boardId: gone.other_board, cardId: gone.other_id, actorId: userId, kind: 'card.link_removed', meta},
        ],
      });
      const revs = await bumpBoards(tx, [ctx.boardId, gone.other_board], workspaceId);
      await stampCards(tx, [{id: ctx.cardId, boardId: ctx.boardId}, {id: gone.other_id, boardId: gone.other_board}], revs, workspaceId);
      return {rev: String(revs.get(ctx.boardId))};
    });
    if (out instanceof Refuse) return answer(c, out);
    return c.json({ok: true, rev: out.rev});
  })

  /* ---------------------------------------------------------- mirrors */
  .post('/cards/:id/mirrors', mirrorBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const {boardId, laneId} = c.req.valid('json');
    // The demo check, the source card (read) and the target board (write) in parallel: one round trip.
    const [demo, ctx, target] = await Promise.all([isDemoViewer(c), cardCtx(db, userId, idOf(c.req.param('id')), 'read'), boardFor(db, userId, boardId, 'write')]);
    if (demo) return refuseDemo(c);
    if (refused(ctx)) return send(c, ctx);
    // An archived card, or a card of an archived board, is not offered to other boards.
    if (ctx.card.archivedAt) return notFound(c, 'card');
    if (ctx.access.archived) return c.json(problem('board_archived', 'This board is archived.'), 409);
    // A private board's (or an Inbox's) card may be shown on another board only by someone who may WRITE it at the
    // source, exactly as moving or copying it requires (card-move-board.ts): a read-only seat must not re-expose
    // private content to a board whose members were never granted access to it.
    if ((ctx.access.visibility === 'private' || ctx.inboxOf !== null) && boardId !== ctx.boardId && !ctx.access.canWrite) {
      return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    }
    if (boardRefused(target)) return c.json(target.body, target.status);
    if (target.access.workspaceId !== ctx.workspaceId) return notFound(c, 'board');
    if (target.boardId === ctx.boardId) {
      return c.json({...problem('invalid_input', 'Choose another board: the card is already on this one.'), fields: {boardId: 'Choose another board: the card is already on this one.'}, fieldCodes: {boardId: 'invalid'}}, 422);
    }
    const workspaceId = ctx.workspaceId;
    const out = await attempt(db, async tx => {
      // The card's named lock FIRST (named locks before board locks, as in soft-limit.ts): two boards mirroring one card
      // at once queue here, so the per-card cap holds. Then both boards' locks in id order: the target's keeps the
      // per-board cap and the end key, the source's stamps the card so its open panels refresh "Mirrored on".
      await lockNamed(tx, [`card-mirrors:${ctx.cardId}`]);
      const revs = await bumpBoards(tx, [ctx.boardId, target.boardId], workspaceId);
      const rev = revs.get(target.boardId)!;
      const [state] = await tx.$queryRaw<{lane_name: string | null; on_board: bigint; of_card: bigint; mine: boolean; last: string | null}[]>`
        SELECT (SELECT name FROM lanes WHERE id = ${laneId}::int AND board_id = ${target.boardId}::int AND workspace_id = ${workspaceId}::int AND archived_at IS NULL) AS lane_name,
               (SELECT count(*) FROM (SELECT 1 FROM card_mirrors WHERE board_id = ${target.boardId}::int LIMIT ${MIRRORS_PER_BOARD}) x) AS on_board,
               (SELECT count(*) FROM (SELECT 1 FROM card_mirrors WHERE card_id = ${ctx.cardId}::int LIMIT ${MIRRORS_PER_CARD}) y) AS of_card,
               EXISTS (SELECT 1 FROM card_mirrors WHERE card_id = ${ctx.cardId}::int AND board_id = ${target.boardId}::int) AS mine,
               (SELECT position FROM card_mirrors WHERE board_id = ${target.boardId}::int AND lane_id = ${laneId}::int
                ORDER BY position COLLATE "C" DESC, id DESC LIMIT 1) AS last`;
      if (state!.lane_name === null) throw new Refuse(422, 'required', 'Choose an open list of that board.', 'laneId');
      if (state!.mine) throw new Refuse(409, 'already_mirrored', 'This card is already mirrored on that board.');
      if (Number(state!.on_board) >= MIRRORS_PER_BOARD) throw new Refuse(409, 'mirror_limit', `A board can show at most ${MIRRORS_PER_BOARD} mirrors.`);
      if (Number(state!.of_card) >= MIRRORS_PER_CARD) throw new Refuse(409, 'mirror_limit', `A card can be mirrored on at most ${MIRRORS_PER_CARD} boards.`);
      // The source must still be open and on its own board (it never moves; only the mirror does).
      const made = await tx.$queryRaw<{id: number}[]>`
        INSERT INTO card_mirrors (workspace_id, card_id, board_id, lane_id, position, created_by)
        SELECT ${workspaceId}::int, c.id, ${target.boardId}::int, ${laneId}::int, ${generateKeyBetween(state!.last, null)}, ${userId}::int
        FROM cards c WHERE c.id = ${ctx.cardId}::int AND c.workspace_id = ${workspaceId}::int AND c.archived_at IS NULL AND c.board_id <> ${target.boardId}::int
        ON CONFLICT (card_id, board_id) DO NOTHING
        RETURNING id`;
      const id = made[0]?.id;
      if (id === undefined) throw new Refuse(404, 'not_found', 'No such card.');
      await tx.activity.create({
        data: {workspaceId, boardId: ctx.boardId, cardId: ctx.cardId, actorId: userId, kind: 'card.mirror_added', meta: {mirrorId: id}},
        select: {id: true},
      });
      await stampSource(tx, ctx.cardId, ctx.boardId, revs.get(ctx.boardId)!, workspaceId);
      return {id, rev: String(rev), laneName: state!.lane_name};
    });
    if (out instanceof Refuse) return answer(c, out);
    // The person can write the target board, so they may see its name and the list's (no read again).
    return c.json({mirror: {id: out.id, boardId: target.boardId, boardName: target.access.name, laneName: out.laneName}, rev: out.rev}, 201);
  })

  .delete('/mirrors/:id', withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const [demo, found] = await Promise.all([isDemoViewer(c), mirrorFor(db, userId, idOf(c.req.param('id')))]);
    if (demo) return refuseDemo(c);
    if ('status' in found) return c.json(found.body, found.status);
    const {mirror} = found;
    const out = await attempt(db, async tx => {
      // Both boards in id order: the mirror's, and the source card's (stamped, so "Mirrored on" refreshes there).
      const revs = await bumpBoards(tx, [mirror.boardId, mirror.card.boardId], mirror.workspaceId);
      const rev = revs.get(mirror.boardId)!;
      const removed = await tx.cardMirror.deleteMany({where: {id: mirror.id, boardId: mirror.boardId, workspaceId: mirror.workspaceId}});
      if (!removed.count) throw new Refuse(404, 'not_found', 'No such mirror.');
      // On the source card's history (its board's own id; the mirror's board by id only).
      await tx.$executeRaw`
        INSERT INTO activity (workspace_id, board_id, card_id, actor_id, kind, meta)
        SELECT c.workspace_id, c.board_id, c.id, ${userId}::int, 'card.mirror_removed', ${JSON.stringify({mirrorId: mirror.id})}::jsonb
        FROM cards c WHERE c.id = ${mirror.cardId}::int AND c.workspace_id = ${mirror.workspaceId}::int`;
      await stampSource(tx, mirror.cardId, mirror.card.boardId, revs.get(mirror.card.boardId)!, mirror.workspaceId);
      return {rev: String(rev)};
    });
    if (out instanceof Refuse) return answer(c, out);
    return c.json({ok: true, rev: out.rev});
  })

  .post('/mirrors/:id/move', moveBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const {laneId, afterId} = c.req.valid('json');
    const [demo, found] = await Promise.all([isDemoViewer(c), mirrorFor(db, userId, idOf(c.req.param('id')))]);
    if (demo) return refuseDemo(c);
    if ('status' in found) return c.json(found.body, found.status);
    const {mirror} = found;
    if (afterId === mirror.id) return c.json({ok: true, laneId: mirror.laneId, position: null});
    const out = await attempt(db, async tx => {
      const rev = await bumpRev(tx, mirror.boardId, mirror.workspaceId);
      // The neighbours in the target list (this mirror left out), read under the board lock: one statement.
      const others = Prisma.sql`board_id = ${mirror.boardId}::int AND lane_id = ${laneId}::int AND id <> ${mirror.id}::int`;
      const [at] = await tx.$queryRaw<{lane_ok: boolean; after_pos: string | null; after_ok: boolean; next_pos: string | null; first_pos: string | null; last_pos: string | null}[]>`
        WITH a AS (SELECT position, id FROM card_mirrors WHERE ${others} AND id = ${afterId ?? 0}::int)
        SELECT EXISTS (SELECT 1 FROM lanes WHERE id = ${laneId}::int AND board_id = ${mirror.boardId}::int AND workspace_id = ${mirror.workspaceId}::int AND archived_at IS NULL) AS lane_ok,
               (SELECT position FROM a) AS after_pos,
               EXISTS (SELECT 1 FROM a) AS after_ok,
               (SELECT m.position FROM card_mirrors m, a WHERE m.board_id = ${mirror.boardId}::int AND m.lane_id = ${laneId}::int AND m.id <> ${mirror.id}::int
                  AND (m.position COLLATE "C", m.id) > (a.position COLLATE "C", a.id) ORDER BY m.position COLLATE "C", m.id LIMIT 1) AS next_pos,
               (SELECT position FROM card_mirrors WHERE ${others} ORDER BY position COLLATE "C", id LIMIT 1) AS first_pos,
               (SELECT position FROM card_mirrors WHERE ${others} ORDER BY position COLLATE "C" DESC, id DESC LIMIT 1) AS last_pos`;
      if (!at!.lane_ok) throw new Refuse(422, 'required', 'Choose an open list of this board.', 'laneId');
      if (typeof afterId === 'number' && !at!.after_ok) throw new Refuse(409, 'stale', 'That changed while you were working. Reloading the board.');
      let position: string;
      try {
        position =
          afterId === undefined
            ? generateKeyBetween(at!.last_pos, null)
            : afterId === null
              ? generateKeyBetween(null, at!.first_pos)
              : generateKeyBetween(at!.after_pos, at!.next_pos);
      } catch {
        // Two mirrors share a key (never written by this route): the client reloads and tries again.
        throw new Refuse(409, 'stale', 'That changed while you were working. Reloading the board.');
      }
      const moved = await tx.cardMirror.updateMany({where: {id: mirror.id, boardId: mirror.boardId, workspaceId: mirror.workspaceId}, data: {laneId, position}});
      if (!moved.count) throw new Refuse(404, 'not_found', 'No such mirror.');
      return {rev: String(rev), position};
    });
    if (out instanceof Refuse) return answer(c, out);
    return c.json({ok: true, laneId, position: out.position, rev: out.rev});
  });
