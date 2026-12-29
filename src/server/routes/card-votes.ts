import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {idOf, invalid, objectOf} from '../validation';
import {notFound} from '../workspaces';
import {isForeignKeyViolation} from '../db-errors';
import {atomically, cardCtx, finishLate, Gone, noStore, refused, send} from './card-detail';

/**
 * Voting on cards (docs/product/features/card-voting.md). Mounted ONCE at `/` in `app.ts`.
 *
 *   PUT /cards/:id/vote {voted}    give the card my vote, or take it back
 *
 * Who: people who can write to the card's board (`cardCtx(..., 'write')`: no access 404, a viewer 403, an archived
 * board or a read-only workspace 409, an archived card 404), never the store's read-only demo admin (403, ROADMAP
 * D11). The board's Voting setting must be on (else 409 `voting_off`). One vote per person per card: the key
 * (card_id, user_id) makes it idempotent, so a repeat (or a retried request) changes nothing. The insert re-checks the
 * access inside the transaction (a vote racing a removal never outlives its cleanup); a card deleted meanwhile is 404. `cards.vote_count`
 * moves in the same transaction, by one, only when a row was really added or removed (never read-check-write), and
 * the board's rev is bumped so other open boards see the new count through the changes delta. No activity row and no
 * notification (votes would be noise there).
 */

type Tx = Parameters<Parameters<typeof atomically>[1]>[0];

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
  /** A row was really added (+1) or removed (-1): only my own row changed, so the board lock comes late, then the count. */
  const changed = async (tx: Tx, by: 1 | -1) => {
    const done = await finishLate(tx, ctx, userId, null, null, {voteCount: by > 0 ? {increment: 1} : {decrement: 1}});
    return {voteCount: done.card.voteCount, card: done.card, rev: done.rev};
  };
  const out = await atomically(db, async tx => {
    if (voted) {
      // Access was checked above, before the transaction; the insert checks it again AS IT STANDS NOW, so a vote racing a
      // removal from the workspace or a lost seat can never outlive the cleanup: it locks (FOR SHARE) the membership or
      // seat row it relies on, so a removal that already deleted that row is waited for and then seen, and one that comes
      // later waits for this vote and its cleanup removes it. Voting must still be on. ON CONFLICT DO NOTHING on the key.
      const inserted = await tx.$executeRaw`
        INSERT INTO card_votes (card_id, user_id, workspace_id)
        SELECT c.id, ${userId}::int, c.workspace_id
        FROM cards c JOIN boards b ON b.id = c.board_id AND b.workspace_id = c.workspace_id
        WHERE c.id = ${cardId}::int AND c.board_id = ${boardId}::int AND c.workspace_id = ${workspaceId}::int AND c.archived_at IS NULL
          AND b.voting AND (b.inbox_of IS NULL OR b.inbox_of = ${userId}::int)
          AND (
            EXISTS (SELECT 1 FROM board_members bm WHERE bm.board_id = b.id AND bm.user_id = ${userId}::int FOR SHARE)
            OR EXISTS (
              SELECT 1 FROM workspace_members m
              WHERE m.workspace_id = c.workspace_id AND m.user_id = ${userId}::int AND (b.visibility <> 'private' OR m.role IN ('owner', 'admin'))
              FOR SHARE))
        ON CONFLICT (card_id, user_id) DO NOTHING`;
      if (inserted > 0) return changed(tx, 1);
    } else {
      // Taking back my own vote needs no more than the access checked above.
      const removed = await tx.cardVote.deleteMany({where: {cardId, userId, workspaceId}});
      if (removed.count > 0) return changed(tx, -1);
    }
    // Nothing changed: a repeat, or (voting) the access or the setting went meanwhile. No rev bump either way.
    const [now] = await tx.$queryRaw<{vote_count: number; voting: boolean; mine: boolean}[]>`
      SELECT c.vote_count, b.voting,
             EXISTS (SELECT 1 FROM card_votes v WHERE v.card_id = c.id AND v.user_id = ${userId}::int) AS mine
      FROM cards c JOIN boards b ON b.id = c.board_id
      WHERE c.id = ${cardId}::int AND c.board_id = ${boardId}::int AND c.workspace_id = ${workspaceId}::int AND c.archived_at IS NULL`;
    if (!now) throw new Gone();
    if (voted && !now.mine) return now.voting ? ('lost' as const) : ('off' as const);
    return {voteCount: now.vote_count, card: undefined, rev: undefined};
  }).catch(error => {
    // The card was deleted between the access read and the insert (its foreign key): the same 404 as a missing card.
    if (isForeignKeyViolation(error)) return null;
    throw error;
  });
  if (out === 'off') return c.json(problem('voting_off', 'Voting is turned off on this board.'), 409);
  if (!out || out === 'lost') return notFound(c, 'card');
  return c.json({voted, voteCount: out.voteCount, ...(out.card ? {card: out.card, rev: out.rev} : {})});
});
