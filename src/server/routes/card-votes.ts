import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {idOf, invalid, objectOf} from '../validation';
import {notFound} from '../workspaces';
import {atomically, cardCtx, finishLate, Gone, noStore, refused, send} from './card-detail';

/**
 * Voting on cards (docs/product/features/card-voting.md). Mounted ONCE at `/` in `app.ts`.
 *
 *   PUT /cards/:id/vote {voted}    give the card my vote, or take it back
 *
 * Who: people who can write to the card's board (`cardCtx(..., 'write')`: no access 404, a viewer 403, an archived
 * board or a read-only workspace 409, an archived card 404), never the store's read-only demo admin (403, ROADMAP
 * D11). The board's Voting setting must be on (else 409 `voting_off`). One vote per person per card: the key
 * (card_id, user_id) makes it idempotent, so a repeat (or a retried request) changes nothing. `cards.vote_count`
 * moves in the same transaction, by one, only when a row was really added or removed (never read-check-write), and
 * the board's rev is bumped so other open boards see the new count through the changes delta. No activity row and no
 * notification (votes would be noise there).
 */

/** Exactly `{voted: boolean}`. */
const voteBody = validator('json', (value, c) => {
  const v = objectOf(value);
  if (typeof v?.voted !== 'boolean') return invalid(c, {voted: {code: 'invalid', message: 'Use true or false.'}});
  return {voted: v.voted};
});

export const cardVoteRoutes = new Hono().put('/cards/:id/vote', voteBody, withViewer, requireAuth, withDb, noStore, async c => {
  const db = c.var.db;
  const userId = c.var.viewer.id!;
  const {voted} = c.req.valid('json');
  // The demo check and the card's access in parallel (one round trip); the demo admin is refused first (D11).
  const [demo, ctx] = await Promise.all([isDemoViewer(c), cardCtx(db, userId, idOf(c.req.param('id')), 'write')]);
  if (demo) return refuseDemo(c);
  if (refused(ctx)) return send(c, ctx);
  if (!ctx.access.voting) return c.json(problem('voting_off', 'Voting is turned off on this board.'), 409);
  const {cardId, boardId, workspaceId} = ctx;
  const out = await atomically(db, async tx => {
    // ON CONFLICT DO NOTHING on (card_id, user_id), or a delete of zero or one row: the count says what changed.
    const changed = voted
      ? (await tx.cardVote.createMany({data: [{cardId, userId, workspaceId}], skipDuplicates: true})).count
      : (await tx.cardVote.deleteMany({where: {cardId, userId, workspaceId}})).count;
    if (changed === 0) {
      // A repeat: nothing to tell anyone, so no rev bump; answer the count as it stands.
      const now = await tx.card.findFirst({where: {id: cardId, boardId, workspaceId, archivedAt: null}, select: {voteCount: true}});
      if (!now) throw new Gone();
      return {voteCount: now.voteCount, card: undefined, rev: undefined};
    }
    // Only adds or removes this person's own row (no other writer touches it), so the board lock comes late (finishLate).
    const done = await finishLate(tx, ctx, userId, null, null, {voteCount: voted ? {increment: 1} : {decrement: 1}});
    return {voteCount: done.card.voteCount, card: done.card, rev: done.rev};
  });
  if (!out) return notFound(c, 'card');
  return c.json({voted, voteCount: out.voteCount, ...(out.card ? {card: out.card, rev: out.rev} : {})});
});
