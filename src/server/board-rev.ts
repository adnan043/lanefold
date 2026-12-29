import type {PrismaClient} from '../generated/prisma/client';
import {noteBoardChanged} from './live';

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

/**
 * DATA-6: how long a write waits for a busy board's row lock before giving up. A burst on one board queues on that
 * row, and every waiting request keeps its database connection; past this wait the statement fails with 55P03
 * (lock_not_available), which app.ts answers 503 `busy` + Retry-After, the connection is given back, and the client
 * tries the write once more after a short random pause (src/app/api.ts). Set with `set_config(..., true)` (SET LOCAL:
 * this transaction only) INSIDE the statement that takes the lock, so it costs no extra round trip; it bounds the
 * transaction's later lock waits too.
 */
export const BOARD_LOCK_TIMEOUT = '2000ms';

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
    WITH lt AS (SELECT set_config('lock_timeout', ${BOARD_LOCK_TIMEOUT}, true))
    UPDATE boards SET rev = rev + 1, updated_at = now()
    WHERE id = ${boardId} AND workspace_id = ${workspaceId} AND EXISTS (SELECT 1 FROM lt) RETURNING rev`;
  const rev = rows[0]?.rev ?? null;
  // PERF-1: the browsers on this board hear about it after the answer (live.ts).
  if (rev !== null) noteBoardChanged(boardId, workspaceId, rev);
  return rev;
}

/** `boards.rev + 1`, row-locked; throws `BoardGone` when the board is gone. */
export async function bumpRev(tx: Tx, boardId: number, workspaceId: number): Promise<bigint> {
  const rev = await bumpRevIfLive(tx, boardId, workspaceId);
  if (rev === null) throw new BoardGone();
  return rev;
}
