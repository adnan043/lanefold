import type {PrismaClient} from '../generated/prisma/client';

/**
 * CODE-4: the ONE place that bumps a board's revision. `boards.rev + 1` row-locks the board, so concurrent writers on
 * one board queue here and every change gets its own rev (the sync's `?since=`). Take it FIRST in a transaction.
 *
 * A board that is gone (deleted, or not in that workspace) throws `BoardGone`. Every caller answers it the same way:
 * 404 `not_found` (app.ts `onError` maps an uncaught one; card-detail's `atomically` turns it into its own 404).
 * Jobs that must skip a vanished board use `bumpRevIfLive` (null instead of throwing).
 *
 * Only single statements that bump the rev together with another write in ONE round trip (a CTE: adding cards with
 * their numbers, moving a card; performance) may write `rev = rev + 1` elsewhere; tests/board-rev.test.ts lists them.
 */
type Tx = Pick<PrismaClient, '$queryRaw'>;

/** The board is gone (or not in that workspace): answered 404 everywhere. */
export class BoardGone extends Error {
  constructor() {
    super('board_gone');
    this.name = 'BoardGone';
  }
}

/** `boards.rev + 1`, row-locked; the new rev, or null when the board is gone. */
export async function bumpRevIfLive(tx: Tx, boardId: number, workspaceId: number): Promise<bigint | null> {
  const rows = await tx.$queryRaw<{rev: bigint}[]>`
    UPDATE boards SET rev = rev + 1, updated_at = now()
    WHERE id = ${boardId} AND workspace_id = ${workspaceId} RETURNING rev`;
  return rows[0]?.rev ?? null;
}

/** `boards.rev + 1`, row-locked; throws `BoardGone` when the board is gone. */
export async function bumpRev(tx: Tx, boardId: number, workspaceId: number): Promise<bigint> {
  const rev = await bumpRevIfLive(tx, boardId, workspaceId);
  if (rev === null) throw new BoardGone();
  return rev;
}
