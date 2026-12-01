import type {Prisma} from '../generated/prisma/client';

/**
 * The 10-workspace cap (SPEC §7): a person may OWN at most this many LIVE (not archived) workspaces. It counts
 * owner memberships, not `workspaces.created_by`: a workspace handed over to someone else counts for its new owner,
 * not for the person who once created it (REQ-5 / MAP-17).
 *
 * Every route that makes someone the owner of one more live workspace runs `ownedWorkspaceCapReached` INSIDE the
 * transaction that does it: create (`routes/boards.ts`), restore and transfer (`routes/workspace-settings.ts`). It locks
 * the person's `users` row first, so two parallel requests for the same person queue and cannot both pass the count.
 */
export const MAX_OWN_WORKSPACES = 10;

type Tx = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** Live workspaces this person owns, counted up to `MAX_OWN_WORKSPACES` (bounded; index workspace_members(user_id)). */
export async function ownedWorkspaceCount(tx: Tx, userId: number): Promise<number> {
  const [row] = await tx.$queryRaw<{n: number}[]>`
    SELECT count(*)::int AS n FROM (
      SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
      WHERE m.user_id = ${userId}::int AND m.role = 'owner' AND w.archived_at IS NULL
      LIMIT ${MAX_OWN_WORKSPACES}::int
    ) owned`;
  return row?.n ?? 0;
}

/** Locks the person's row for the rest of the transaction, then answers whether they already own the maximum. */
export async function ownedWorkspaceCapReached(tx: Tx, userId: number): Promise<boolean> {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::int FOR UPDATE`;
  return (await ownedWorkspaceCount(tx, userId)) >= MAX_OWN_WORKSPACES;
}

export const workspaceCapMessage = `You can own up to ${MAX_OWN_WORKSPACES} workspaces.`;
