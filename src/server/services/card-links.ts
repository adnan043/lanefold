import {type PrismaClient} from '../../generated/prisma/client';
import {problem} from '../../platform/guards';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {isForeignKeyViolation} from '../db-errors';
import {LINKS_PER_CARD, linksOf, mirroredOn, storedLink, type LinkKind} from '../card-links';
import {lockNamed} from '../soft-limit';
import {notFound} from '../workspaces';
import {boardFor, bumpRev, refused as boardRefused, writeTx, type Tx} from './boards';
import {cardCtx, refused, send} from './card-detail';
import type {SiteReq} from './request';

/**
 * Card links and mirror cards (docs/product/features/card-links.md, roadmap item 9): the core the website's routes
 * (routes/card-links.ts, whose header has the full rules) and the token clients' routes (`mobile/v1/`, the MCP server)
 * share. Moved here as it was (roadmap item 21). Reading links needs read on the card (a linked card the viewer can't
 * open comes back as `card: null`); adding one needs write on this card and read on the other, the same workspace,
 * and refuses the store's read-only demo admin (ROADMAP D11).
 */

/** Link this card to `cardId` (`relates`, `duplicates` or `duplicated_by`). */
export type NewCardLink = {cardId: number; kind: LinkKind};

/** Thrown in a transaction to roll it back and answer with a named refusal. */
export class Refuse extends Error {
  constructor(readonly status: 404 | 409 | 422, readonly code: string, readonly words: string, readonly field?: string) {
    super(code);
  }
}

/** Runs a write; a Refuse becomes its answer, a row that vanished (a foreign key) a 404. */
export async function attempt<T>(db: PrismaClient, fn: (tx: Tx) => Promise<T>): Promise<T | Refuse> {
  try {
    return await writeTx(db, fn);
  } catch (error) {
    if (error instanceof Refuse) return error;
    if (isForeignKeyViolation(error)) return new Refuse(404, 'not_found', 'No such card.');
    throw error;
  }
}

export const answer = (c: {json: (b: unknown, s: 404 | 409 | 422) => Response}, r: Refuse) =>
  r.status === 422 && r.field
    ? c.json({...problem('invalid_input', r.words), fields: {[r.field]: r.words}, fieldCodes: {[r.field]: r.code}}, 422)
    : c.json(problem(r.code, r.words), r.status);

/** Bump each board's rev once, in id order (two writers locking the same two boards never deadlock). */
export async function bumpBoards(tx: Tx, boardIds: number[], workspaceId: number): Promise<Map<number, bigint>> {
  const revs = new Map<number, bigint>();
  for (const id of [...new Set(boardIds)].sort((a, b) => a - b)) revs.set(id, await bumpRev(tx, id, workspaceId));
  return revs;
}

/**
 * Stamp both linked cards with their boards' new revs, in ONE statement: open panels and boards see the change through
 * the delta. A card that moved boards meanwhile keeps its stamp (its own move stamped it).
 */
export async function stampCards(tx: Tx, cards: [{id: number; boardId: number}, {id: number; boardId: number}], revs: Map<number, bigint>, workspaceId: number) {
  const [a, b] = cards;
  await tx.$executeRaw`
    UPDATE cards SET updated_rev = CASE WHEN id = ${a.id}::int THEN ${revs.get(a.boardId)!}::bigint ELSE ${revs.get(b.boardId)!}::bigint END
    WHERE workspace_id = ${workspaceId}::int AND ((id = ${a.id}::int AND board_id = ${a.boardId}::int) OR (id = ${b.id}::int AND board_id = ${b.boardId}::int))`;
}

/** A mirror was added or removed: the source card takes its board's new rev (a card that moved meanwhile keeps its own). */
export async function stampSource(tx: Tx, cardId: number, boardId: number, rev: bigint, workspaceId: number) {
  await tx.$executeRaw`
    UPDATE cards SET updated_rev = ${rev}::bigint WHERE id = ${cardId}::int AND board_id = ${boardId}::int AND workspace_id = ${workspaceId}::int`;
}

/** The mirror and the access to its board, or the refusal (404 for a mirror of a board the viewer can't see). */
export async function mirrorFor(db: PrismaClient, userId: number, mirrorId: number | undefined) {
  if (!mirrorId) return {status: 404 as const, body: problem('not_found', 'No such mirror.')};
  const mirror = await db.cardMirror.findUnique({where: {id: mirrorId}, select: {id: true, boardId: true, workspaceId: true, cardId: true, laneId: true, card: {select: {boardId: true}}}});
  if (!mirror) return {status: 404 as const, body: problem('not_found', 'No such mirror.')};
  const ctx = await boardFor(db, userId, mirror.boardId, 'write');
  if (boardRefused(ctx)) return ctx.status === 404 ? {status: 404 as const, body: problem('not_found', 'No such mirror.')} : ctx;
  if (ctx.access.workspaceId !== mirror.workspaceId) return {status: 404 as const, body: problem('not_found', 'No such mirror.')};
  return {mirror, access: ctx.access};
}

/* ------------------------------------------------------------- operations */

export async function cardLinks(c: SiteReq, cardId: number | undefined) {
  const db = c.var.db;
  const userId = c.var.viewer.id!;
  const ctx = await cardCtx(db, userId, cardId, 'read');
  if (refused(ctx)) return send(c, ctx);
  // Links and "Mirrored on" in parallel: two statements, one round trip.
  const [links, mirrors] = await Promise.all([linksOf(db, ctx.workspaceId, ctx.cardId, userId), mirroredOn(db, ctx.workspaceId, ctx.cardId, userId)]);
  return c.json({links, mirrors, canWrite: ctx.access.canWrite && !ctx.access.archived && !ctx.card.archivedAt});
}

export async function addCardLink(c: SiteReq, cardId: number | undefined, input: NewCardLink) {
  const db = c.var.db;
  const userId = c.var.viewer.id!;
  const {cardId: otherId, kind} = input;
  // The demo check, this card (write) and the other card (read) in parallel: one round trip.
  const [demo, ctx, other] = await Promise.all([
    isDemoViewer(c),
    cardCtx(db, userId, cardId, 'write'),
    cardCtx(db, userId, otherId, 'read'),
  ]);
  if (demo) return refuseDemo(c);
  if (refused(ctx)) return send(c, ctx);
  // The other card: one this person can read, of the same workspace (anything else is the same 404).
  if (refused(other) || other.workspaceId !== ctx.workspaceId) return notFound(c, 'card');
  if (other.cardId === ctx.cardId) return c.json({...problem('invalid_input', 'A card cannot be linked to itself.'), fields: {cardId: 'A card cannot be linked to itself.'}, fieldCodes: {cardId: 'invalid'}}, 422);
  const row = storedLink(ctx.cardId, other.cardId, kind);
  const workspaceId = ctx.workspaceId;
  const out = await attempt(db, async tx => {
    // The per-card cap holds under a parallel burst: both cards' named locks (in id order), then count, then insert.
    const [lo, hi] = [Math.min(ctx.cardId, other.cardId), Math.max(ctx.cardId, other.cardId)];
    await lockNamed(tx, [`card-links:${lo}`, `card-links:${hi}`]);
    const [count] = await tx.$queryRaw<{a: bigint; b: bigint}[]>`
      SELECT (SELECT count(*) FROM (SELECT 1 FROM card_links WHERE workspace_id = ${workspaceId} AND (card_id = ${lo} OR linked_card_id = ${lo}) AND kind IN ('relates', 'duplicates') LIMIT ${LINKS_PER_CARD}) x) AS a,
             (SELECT count(*) FROM (SELECT 1 FROM card_links WHERE workspace_id = ${workspaceId} AND (card_id = ${hi} OR linked_card_id = ${hi}) AND kind IN ('relates', 'duplicates') LIMIT ${LINKS_PER_CARD}) y) AS b`;
    if (Number(count!.a) >= LINKS_PER_CARD || Number(count!.b) >= LINKS_PER_CARD) {
      throw new Refuse(409, 'link_limit', `A card can have at most ${LINKS_PER_CARD} links.`);
    }
    // ONE statement: the link (both cards still in this workspace, this card still open), or nothing when the pair is
    // already linked (the pair key, whatever the kind). A card deleted meanwhile is a foreign key error: 404.
    const inserted = await tx.$queryRaw<{id: number}[]>`
      INSERT INTO card_links (workspace_id, card_id, linked_card_id, kind)
      SELECT ${workspaceId}::int, ${row.cardId}::int, ${row.linkedCardId}::int, ${row.kind}
      WHERE EXISTS (SELECT 1 FROM cards WHERE id = ${ctx.cardId}::int AND workspace_id = ${workspaceId}::int AND archived_at IS NULL)
        AND EXISTS (SELECT 1 FROM cards WHERE id = ${other.cardId}::int AND workspace_id = ${workspaceId}::int)
      ON CONFLICT DO NOTHING
      RETURNING id`;
    const id = inserted[0]?.id;
    if (id === undefined) {
      const open = await tx.card.findFirst({where: {id: ctx.cardId, workspaceId, archivedAt: null}, select: {id: true}});
      if (!open) throw new Refuse(404, 'not_found', 'No such card.');
      throw new Refuse(409, 'already_linked', 'These cards are already linked.');
    }
    const meta = {linkId: id, kind: row.kind};
    await tx.activity.createMany({
      data: [
        {workspaceId, boardId: ctx.boardId, cardId: ctx.cardId, actorId: userId, kind: 'card.link_added', meta},
        {workspaceId, boardId: other.boardId, cardId: other.cardId, actorId: userId, kind: 'card.link_added', meta},
      ],
    });
    const revs = await bumpBoards(tx, [ctx.boardId, other.boardId], workspaceId);
    await stampCards(tx, [{id: ctx.cardId, boardId: ctx.boardId}, {id: other.cardId, boardId: other.boardId}], revs, workspaceId);
    return {id, rev: String(revs.get(ctx.boardId))};
  });
  if (out instanceof Refuse) return answer(c, out);
  const links = await linksOf(db, workspaceId, ctx.cardId, userId);
  return c.json({link: links.find(l => l.id === out.id) ?? null, rev: out.rev}, 201);
}
