import type {PrismaClient} from '../generated/prisma/client';

/**
 * PRIV-3: caps on invite EMAILS beyond the per-hour ones in routes/members.ts (`emailLimited`), so the owner's sender
 * cannot be used to mail one stranger again and again, or many strangers in a day.
 *
 *   per recipient  at most `RECIPIENT_MAX_SENDS` invite emails to one address in `RECIPIENT_WINDOW_MS` (7 days),
 *                  across EVERY workspace and board, counted on the invite rows that carry its keyed hash
 *                  (`email_hash`; the address itself is never stored). Resends of one row count by `email_attempts`.
 *   per inviter    at most `INVITER_MAX_PER_DAY` invite emails a day across all their workspaces, and
 *                  `NEW_ACCOUNT_MAX_PER_DAY` while their account is younger than a day.
 *
 * Wiring (routes/members.ts `POST /workspaces/:id/invites`, `POST /workspaces/:id/invites/:inviteId/email`, and
 * routes/board-members.ts `POST /boards/:id/invites`), BEFORE the row is queued, after `emailLimited`:
 *
 *   const hashes = [await inviteEmailHash(email), await sha256Hex(email)];   // the keyed hash and the legacy one
 *   const cap = await inviteEmailCapped(db, {emailHashes: hashes, inviterId: me, inviterCreatedAt});
 *   if (cap) return c.json(problem('rate_limited', INVITE_CAP_MESSAGE[cap]), 429);
 *
 * The answer never says whether that address has an account. Both reads are bounded (`take`).
 * The per-recipient read needs the index `workspace_invites(email_hash, email_queued_at)` to stay cheap.
 */
export const RECIPIENT_WINDOW_MS = 7 * 24 * 3600_000;
export const RECIPIENT_MAX_SENDS = 3;
export const INVITER_WINDOW_MS = 24 * 3600_000;
export const INVITER_MAX_PER_DAY = 50;
export const NEW_ACCOUNT_MAX_PER_DAY = 10;
const NEW_ACCOUNT_MS = 24 * 3600_000;

export type InviteCap = 'recipient' | 'inviter_daily';

export const INVITE_CAP_MESSAGE: Record<InviteCap, string> = {
  recipient: 'This address has had enough invite emails this week. Share the invite link with them another way.',
  inviter_daily: 'You have sent the most invite emails for today. Try again tomorrow, or share the invite link instead.',
};

type Db = Pick<PrismaClient, 'workspaceInvite'>;

/** Pure: is the per-recipient cap reached, from the rows queued to that address in the window? */
export function recipientCapReached(rows: {emailAttempts: number}[]): boolean {
  const sends = rows.reduce((n, r) => n + Math.max(1, r.emailAttempts), 0);
  return sends >= RECIPIENT_MAX_SENDS;
}

/** Pure: the inviter's daily limit for an account created at `createdAt`. */
export function inviterDailyLimit(createdAt: Date | null, now = Date.now()): number {
  return createdAt && now - createdAt.getTime() < NEW_ACCOUNT_MS ? NEW_ACCOUNT_MAX_PER_DAY : INVITER_MAX_PER_DAY;
}

/** Which cap one more invite email would break, or `null` when it may be sent. Two bounded reads, in parallel. */
export async function inviteEmailCapped(
  db: Db,
  opts: {emailHashes: string[]; inviterId: number; inviterCreatedAt: Date | null; now?: number},
): Promise<InviteCap | null> {
  const now = opts.now ?? Date.now();
  const hashes = [...new Set(opts.emailHashes.filter(h => typeof h === 'string' && h.length > 0))].slice(0, 4);
  const limit = inviterDailyLimit(opts.inviterCreatedAt, now);
  const [toRecipient, mine] = await Promise.all([
    hashes.length
      ? db.workspaceInvite.findMany({
          where: {emailHash: {in: hashes}, emailQueuedAt: {gt: new Date(now - RECIPIENT_WINDOW_MS)}},
          select: {emailAttempts: true},
          take: RECIPIENT_MAX_SENDS,
        })
      : Promise.resolve([]),
    db.workspaceInvite.findMany({
      where: {createdBy: opts.inviterId, emailQueuedAt: {gt: new Date(now - INVITER_WINDOW_MS)}}, // @@index([createdBy, emailQueuedAt])
      select: {id: true},
      take: limit,
    }),
  ]);
  if (recipientCapReached(toRecipient)) return 'recipient';
  if (mine.length >= limit) return 'inviter_daily';
  return null;
}
