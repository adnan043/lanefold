import {Hono} from 'hono';

import {requireAuth, withDb, withViewer} from '../../platform/guards';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {linkRefusal, parseSubCardBody, subCardTitle} from '../sub-cards';
import {idOf} from '../validation';
import {notFound} from '../workspaces';
import {bumpRev} from './boards';
import {body, cardCtx, noStore, refused, send} from './card-detail';
import {addSubCard, announceMade, answer, attempt, cardSubCards, gone, linkWritten, makeSubCard, Refuse, shown} from '../services/sub-cards';

/**
 * Sub-cards (docs/product/features/sub-cards.md, roadmap item 10). Mounted ONCE at `/` in `app.ts`.
 *
 *   GET    /cards/:id/sub-cards                     the card's parent (same board) and sub-cards (the panel)
 *   POST   /cards/:id/sub-cards  {title} | {cardId}  a new card at the bottom of the card's list, or an existing card of
 *                                                    the same board, becomes a sub-card of this card
 *   DELETE /cards/:id/sub-cards/:subCardId           the card stops being a sub-card of this card (it stays where it is)
 *   POST   /checklist-items/:id/to-sub-card          the item becomes a sub-card of its card (one transaction)
 *
 * Who: reading needs read on the card (cardCtx 'read'); every write needs write on the card's board (cardCtx 'write': no
 * access or another workspace 404, a viewer 403, an archived board or a read-only workspace 409, an archived card 404).
 * The other card is always on the SAME board, so write on it follows. The store's read-only demo admin is refused on
 * every write (403, ROADMAP D11), checked in parallel with the access read.
 * Writes: one transaction each, the board's row lock FIRST (`bumpRev`): parent and sub-card share the board, so every
 * write that could change one parent's sub-cards, its one-level state or its board queues on that lock, and the checks
 * after it (the cap, one level, same board: sub-cards.ts `linkRefusal`) read committed rows. Both cards are stamped
 * with the new rev and get an activity row (ids only in `meta`), so open boards and panels update through the changes
 * delta (which also carries the parents of changed cards: boards.ts). No notification, webhook or search change beyond
 * a made card's own `card.created` (watchers, Flows and webhooks run as for the list composer).
 */

const subCardBody = body(parseSubCardBody);

export const subCardRoutes = new Hono()
  .get('/cards/:id/sub-cards', withViewer, requireAuth, withDb, noStore, async c => cardSubCards(c, idOf(c.req.param('id'))))

  .post('/cards/:id/sub-cards', subCardBody, withViewer, requireAuth, withDb, noStore, async c => addSubCard(c, idOf(c.req.param('id')), c.req.valid('json')))

  .delete('/cards/:id/sub-cards/:subCardId', withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const subCardId = idOf(c.req.param('subCardId'));
    const [demo, ctx] = await Promise.all([isDemoViewer(c), cardCtx(db, userId, idOf(c.req.param('id')), 'write')]);
    if (demo) return refuseDemo(c);
    if (refused(ctx)) return send(c, ctx);
    if (!subCardId) return notFound(c, 'card');
    const {workspaceId, boardId, cardId: parentId} = ctx;
    const out = await attempt(db, async tx => {
      const rev = await bumpRev(tx, boardId, workspaceId);
      // ONE statement: only a sub-card OF THIS CARD, on its board and in its workspace (archived ones too).
      const freed = await tx.card.updateMany({
        where: {id: subCardId, parentCardId: parentId, boardId, workspaceId},
        data: {parentCardId: null, updatedRev: rev},
      });
      if (!freed.count) throw gone();
      await linkWritten(tx, ctx, userId, rev, subCardId, false);
      return {rev};
    });
    if (out instanceof Refuse) return answer(c, out);
    return c.json({ok: true, rev: String(out.rev)});
  })

  .post('/checklist-items/:id/to-sub-card', withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const itemId = idOf(c.req.param('id'));
    // The demo admin first, before anything is read: its answer never depends on whether the item exists.
    if (await isDemoViewer(c)) return refuseDemo(c);
    if (!itemId) return notFound(c, 'item');
    // The item names its card; access is the card's (the same 404 for an item of a board the person can't see).
    const item = await db.checklistItem.findFirst({where: {id: itemId}, select: {id: true, workspaceId: true, checklist: {select: {id: true, cardId: true, workspaceId: true}}}});
    if (!item || item.checklist.workspaceId !== item.workspaceId) return notFound(c, 'item');
    const ctx = await cardCtx(db, userId, item.checklist.cardId, 'write');
    // A card the person can't reach answers exactly like a missing item (never "No such card": no oracle on item ids).
    if (refused(ctx)) return ctx.status === 404 ? notFound(c, 'item') : send(c, ctx);
    if (ctx.workspaceId !== item.workspaceId) return notFound(c, 'item');
    const {workspaceId, boardId, cardId: parentId} = ctx;
    const checklistId = item.checklist.id;
    const out = await attempt(db, async tx => {
      const rev = await bumpRev(tx, boardId, workspaceId);
      // The item goes first, read and removed in ONE statement under the lock: only an item of this card's checklist.
      const [removed] = await tx.$queryRaw<{text: string; done: boolean}[]>`
        DELETE FROM checklist_items ci USING checklists cl
        WHERE ci.id = ${itemId}::int AND ci.workspace_id = ${workspaceId}::int AND ci.checklist_id = cl.id
          AND cl.id = ${checklistId}::int AND cl.card_id = ${parentId}::int AND cl.workspace_id = ${workspaceId}::int
        RETURNING ci.text, (ci.done_at IS NOT NULL) AS done`;
      if (!removed) throw new Refuse(404, 'not_found', 'No such item.');
      const made = await makeSubCard(tx, ctx, userId, rev, subCardTitle(removed.text), removed.done);
      // The parent's checklist counters follow the removed item (the item delete route's rule).
      await tx.card.updateMany({
        where: {id: parentId, boardId, workspaceId},
        data: {checklistTotal: {decrement: 1}, ...(removed.done ? {checklistDone: {decrement: 1}} : {})},
      });
      await linkWritten(tx, ctx, userId, rev, made.id, true, [
        {cardId: parentId, kind: 'checklist.item_deleted', meta: {itemId, checklistId}},
        {cardId: made.id, kind: 'card.created', meta: {title: made.title}},
      ], true);
      return {made, rev, done: removed.done};
    });
    if (out instanceof Refuse) return answer(c, out);
    await announceMade(c, db, ctx, userId, out.made);
    const subCard = shown(ctx, {...out.made, completed: out.done});
    return c.json({subCard, rev: String(out.rev), checklistId, itemId}, 201);
  });
