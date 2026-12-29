import {Prisma, type PrismaClient} from '../generated/prisma/client';

/**
 * Of `ids`, the people who can see the board now, with their names (ONE query, names only, never an email): active
 * workspace members who can see it (everyone on a workspace board; board members and the workspace's owners/admins on
 * a private one; the owner only on an Inbox) and guests seated on it: the rule of card-detail.ts `nameable` /
 * `seatFilter` for a member caller, written here so background jobs need no route module. Whoever reads the card, the
 * same audience: a person value is "former" for everyone or for no one.
 */
export async function boardPeople(
  db: Pick<PrismaClient, '$queryRaw'>,
  board: {workspaceId: number; boardId: number; visibility: string; inboxOf: number | null},
  ids: number[]
): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  const seats =
    board.inboxOf !== null ? Prisma.sql`AND m.user_id = ${board.inboxOf}`
    : board.visibility === 'private' ? Prisma.sql`AND (m.role IN ('owner', 'admin') OR EXISTS (SELECT 1 FROM board_members b WHERE b.board_id = ${board.boardId} AND b.user_id = m.user_id))`
    : Prisma.empty;
  const guests = board.inboxOf === null ? Prisma.sql`UNION SELECT g.user_id FROM board_members g WHERE g.board_id = ${board.boardId}` : Prisma.empty;
  const rows = await db.$queryRaw<{id: number; name: string}[]>`
    SELECT u.id, u.name
    FROM (SELECT m.user_id FROM workspace_members m WHERE m.workspace_id = ${board.workspaceId} ${seats} ${guests}) p
    JOIN users u ON u.id = p.user_id
    WHERE u.status = 'active' AND u.id IN (${Prisma.join(ids)})
    LIMIT ${ids.length}`;
  return new Map(rows.map(r => [r.id, r.name]));
}
