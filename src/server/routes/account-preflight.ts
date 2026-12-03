import {Hono} from 'hono';

import {Prisma} from '../../generated/prisma/client';

import {requireAuth, withDb, withViewer} from '../../platform/guards';

/**
 * Account deletion PREFLIGHT (docs/product/delete-account-design.md §4). The managed
 * `POST /auth/delete-account` only runs `DELETE FROM users`; the database triggers (migration
 * 20261103130000_account_deletion_cleanup) refuse it for some reasons and `app.ts` answers 409 with the reason.
 * This read tells the signed-in person BEFORE they try, using the same conditions as the trigger (the current one is
 * migration 20261203100700_account_deletion_guests_and_subscriptions: change both together):
 *
 *   GET /site-api/account/delete-preflight   -> {canDelete, blockers[], summary}
 *
 * Own data only: the one id used is the session's (`viewer.id`), never a param, query or body. Nothing of any other
 * person is returned (no names of guests, no emails: only counts, and member names of a workspace the viewer owns).
 * Blocker reasons, in the trigger's order (one per workspace; paying_subscription one per subscription):
 *   last_workspace_owner   sole owner of a workspace that has other members (archived too) -> transfer ownership
 *   workspace_has_guests   sole member of a workspace whose boards have guests (DATA-2)    -> remove the guests
 *                          (`guests`: how many; `boards`: up to 5 of its boards with guests, to open each one)
 *   paid_workspace         sole member of a paid workspace whose plan still renews          -> cancel the plan
 *                          (`planEndsAt`: the end of the paid period; once cancelled, the account can be deleted at once)
 *   paying_subscription    a plan they bought that still renews, for a workspace NOT deleted with the account (REQ-2:
 *                          it would keep charging their card)                                -> cancel it (at period end)
 *                          (`subscriptionId`: their own subscription, for the in-place Cancel; `workspaceId` may be null)
 * A workspace where the viewer is the ONLY member is not a blocker by itself: it is deleted with the account, with
 * everything in it (boards, cards, chat, files), and listed in `summary.removed.workspaces` (`withContent` says whether
 * it holds any). `workspace_needs_action` is no longer returned (kept in the type for older clients).
 * `summary.anonymised` counts only what STAYS: rows in a workspace deleted with the account, or on their Inbox, are left
 * out (PRIV-7). The blockers and the summary use the same "deleted with the account" rule as the trigger (`SOLO`).
 * Three prepared statements in parallel, then at most two more in parallel; counts are capped (CAP).
 */

const CAP = 1000;
const MAX_BLOCKERS = 50;
const MAX_CANDIDATES = 5;
const MAX_GUEST_BOARDS = 5;
const MAX_SUBSCRIPTIONS = 20;

/** A subscription that still renews: the trigger's rule (cancelled at period end = `access_ends_at` set). */
const RENEWING = Prisma.sql`m.status IN ('active', 'trialing', 'past_due') AND m.access_ends_at IS NULL`;
/** The workspaces where `uid` is the only member: deleted with the account once nothing blocks it (the trigger's `solo`). */
const SOLO = (uid: number) => Prisma.sql`
  SELECT me.workspace_id FROM workspace_members me
   WHERE me.user_id = ${uid}
     AND NOT EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = me.workspace_id AND o.user_id <> ${uid})`;

type Reason = 'last_workspace_owner' | 'workspace_has_guests' | 'paid_workspace' | 'paying_subscription';

type BlockerRow = {
  id: number;
  name: string;
  plan: string;
  archived: boolean;
  others: number;
  /** People with a seat on its boards who are not workspace members (guests), capped. */
  guests: number;
  /** A solo workspace on a paid plan that still renews (or was never cancelled): paid_workspace covers its plan. */
  paid: boolean;
  reason: Reason | null;
  with_content: boolean;
  /** paid_workspace: the end of the period being paid for; a solo cancelled paid workspace: when its access ends. */
  plan_ends_at: Date | null;
};
type CandidateRow = {workspace_id: number; user_id: number; name: string | null};
type GuestBoardRow = {workspace_id: number; board_id: number; name: string};
type SummaryRow = {memberships: number; inbox_cards: number; comments: number; messages: number; cards: number};
type SubscriptionRow = {
  subscription_id: string;
  workspace_id: number | null;
  name: string | null;
  plan: string | null;
  archived: boolean | null;
  current_period_end: Date | null;
};

export const accountPreflightRoutes = new Hono().get('/account/delete-preflight', withViewer, requireAuth, withDb, async c => {
  const uid = c.var.viewer.id!;
  const db = c.var.db;

  const [rows, sums, subs] = await Promise.all([
    // The trigger's two sets: workspaces where the viewer is an owner and no other owner exists, and workspaces where
    // the viewer is the only member (any role). With the reason (null = deleted with the account) and, for those, whether
    // they hold anything (the old "empty" rule: cards outside the viewer's Inbox, files, chat beyond the default channel).
    db.$queryRaw<BlockerRow[]>`
      SELECT x.id, x.name, x.plan, x.archived, x.others, x.guests, (x.others = 0 AND x.paid) AS paid,
             -- The trigger's order: the first rule that applies is the reason.
             CASE
               WHEN x.others > 0 THEN 'last_workspace_owner'
               WHEN x.guests > 0 THEN 'workspace_has_guests'
               WHEN x.paid THEN 'paid_workspace'
               ELSE NULL
             END AS reason,
             (x.others = 0 AND (
                  EXISTS (SELECT 1 FROM cards k JOIN boards b ON b.id = k.board_id
                           WHERE k.workspace_id = x.id AND b.inbox_of IS DISTINCT FROM ${uid})
               OR EXISTS (SELECT 1 FROM attachments a
                           WHERE a.workspace_id = x.id
                             AND NOT coalesce(a.card_id IN (SELECT k.id FROM cards k JOIN boards b ON b.id = k.board_id WHERE b.inbox_of = ${uid}), false))
               OR EXISTS (SELECT 1 FROM conversations v WHERE v.workspace_id = x.id
                           AND NOT (v.kind = 'channel' AND v.name = 'general' AND v.board_id IS NULL))
               OR EXISTS (SELECT 1 FROM messages m WHERE m.workspace_id = x.id))) AS with_content,
             CASE WHEN x.plan = 'free' OR x.others > 0 THEN NULL WHEN x.renewing THEN x.renews_until ELSE x.cancelled_until END AS plan_ends_at
        FROM (
          SELECT w.id, w.name, w.plan, (w.archived_at IS NOT NULL) AS archived,
                 (SELECT count(*) FROM workspace_members o WHERE o.workspace_id = w.id AND o.user_id <> ${uid})::int AS others,
                 -- DATA-2: guests (seats on its boards of people who are not workspace members), capped.
                 (SELECT count(*) FROM (
                    SELECT DISTINCT bm.user_id FROM boards b JOIN board_members bm ON bm.board_id = b.id
                     WHERE b.workspace_id = w.id AND bm.user_id <> ${uid}
                       AND NOT EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = w.id AND o.user_id = bm.user_id)
                     LIMIT ${CAP + 1}) g)::int AS guests,
                 -- The trigger's paid rule: a paid plan with a subscription that still renews, or never cancelled.
                 (w.plan <> 'free' AND (
                    EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id = w.id AND ${RENEWING})
                    OR NOT EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id = w.id AND m.access_ends_at IS NOT NULL))) AS paid,
                 -- A subscription for this workspace that still renews (the trigger's rule), and the end of its period.
                 EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id = w.id AND ${RENEWING}) AS renewing,
                 (SELECT max(m.current_period_end) FROM memberships m WHERE m.workspace_id = w.id AND ${RENEWING}) AS renews_until,
                 -- Proof it was cancelled: the latest access end of a cancelled subscription (null = none).
                 (SELECT max(m.access_ends_at) FROM memberships m WHERE m.workspace_id = w.id AND m.access_ends_at IS NOT NULL) AS cancelled_until
            FROM workspace_members me
            JOIN workspaces w ON w.id = me.workspace_id
           WHERE me.user_id = ${uid}
             AND ((me.role = 'owner'
                   AND NOT EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = w.id AND o.role = 'owner' AND o.user_id <> ${uid}))
                  OR NOT EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = w.id AND o.user_id <> ${uid}))
           ORDER BY w.id
           LIMIT ${MAX_BLOCKERS}) x
       ORDER BY x.id`,
    // What goes and what stays anonymous, from the viewer's indexed columns, each count capped. "Stays" leaves out what
    // is deleted with the account: their solo workspaces (SOLO) and their Inbox boards, with everything on them (PRIV-7).
    db.$queryRaw<SummaryRow[]>`
      WITH solo AS (${SOLO(uid)}),
           inbox AS (SELECT b.id FROM boards b WHERE b.inbox_of = ${uid})
      SELECT (SELECT count(*) FROM (SELECT 1 FROM workspace_members WHERE user_id = ${uid} LIMIT ${CAP + 1}) s)::int AS memberships,
             (SELECT count(*) FROM (SELECT 1 FROM cards k WHERE k.board_id IN (SELECT id FROM inbox) LIMIT ${CAP + 1}) s)::int AS inbox_cards,
             (SELECT count(*) FROM (
                SELECT 1 FROM comments c
                 WHERE c.author_id = ${uid} AND c.workspace_id NOT IN (SELECT workspace_id FROM solo)
                   AND c.card_id NOT IN (SELECT k.id FROM cards k WHERE k.board_id IN (SELECT id FROM inbox))
                 LIMIT ${CAP + 1}) s)::int AS comments,
             (SELECT count(*) FROM (
                SELECT 1 FROM messages m
                 WHERE m.sender_id = ${uid} AND m.workspace_id NOT IN (SELECT workspace_id FROM solo)
                   AND m.conversation_id NOT IN (SELECT v.id FROM conversations v WHERE v.board_id IN (SELECT id FROM inbox))
                 LIMIT ${CAP + 1}) s)::int AS messages,
             (SELECT count(*) FROM (
                SELECT 1 FROM cards k
                 WHERE k.created_by = ${uid} AND k.workspace_id NOT IN (SELECT workspace_id FROM solo)
                   AND k.board_id NOT IN (SELECT id FROM inbox)
                 LIMIT ${CAP + 1}) s)::int AS cards`,
    // REQ-2: the plans they bought that still renew (their own rows only: user_id is the session's id).
    db.$queryRaw<SubscriptionRow[]>`
      SELECT m.subscription_id, m.workspace_id, w.name, w.plan, (w.archived_at IS NOT NULL) AS archived, m.current_period_end
        FROM memberships m LEFT JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = ${uid} AND ${RENEWING}
       ORDER BY m.id
       LIMIT ${MAX_SUBSCRIPTIONS}`,
  ]);

  // One query for every last-owner workspace: up to MAX_CANDIDATES other members each (admins first), NAMES ONLY
  // (never an email), for the one-click "Make <name> owner". The viewer is a member of each, so this reads only their own
  // workspaces. And one for every workspace blocked by guests: up to MAX_GUEST_BOARDS of its boards that have guests
  // (board names of the viewer's own solo workspace, never the guests), to open each board and remove them.
  const handoverIds = rows.filter(r => r.reason === 'last_workspace_owner').map(r => r.id);
  const guestIds = rows.filter(r => r.reason === 'workspace_has_guests').map(r => r.id);
  const [cands, guestBoards] = await Promise.all([
    handoverIds.length
      ? db.$queryRaw<CandidateRow[]>`
          SELECT x.workspace_id, x.user_id, x.name FROM (
            SELECT m.workspace_id, m.user_id, u.name,
                   row_number() OVER (PARTITION BY m.workspace_id ORDER BY (m.role = 'admin') DESC, m.user_id) AS rn
              FROM workspace_members m JOIN users u ON u.id = m.user_id
             WHERE m.workspace_id IN (${Prisma.join(handoverIds)}) AND m.user_id <> ${uid}) x
           WHERE x.rn <= ${MAX_CANDIDATES}
           ORDER BY x.workspace_id, x.rn`
      : Promise.resolve([] as CandidateRow[]),
    guestIds.length
      ? db.$queryRaw<GuestBoardRow[]>`
          SELECT x.workspace_id, x.board_id, x.name FROM (
            SELECT b.workspace_id, b.id AS board_id, b.name,
                   row_number() OVER (PARTITION BY b.workspace_id ORDER BY b.id) AS rn
              FROM boards b
             WHERE b.workspace_id IN (${Prisma.join(guestIds)})
               AND EXISTS (SELECT 1 FROM board_members bm WHERE bm.board_id = b.id AND bm.user_id <> ${uid})) x
           WHERE x.rn <= ${MAX_GUEST_BOARDS}
           ORDER BY x.workspace_id, x.rn`
      : Promise.resolve([] as GuestBoardRow[]),
  ]);

  const workspaceBlockers = rows
    .filter(r => r.reason !== null)
    .map(r => ({
      reason: r.reason as Reason,
      workspaceId: r.id as number | null,
      name: r.name,
      plan: r.plan,
      archived: r.archived,
      otherMembers: r.others,
      candidates: cands.filter(k => k.workspace_id === r.id).map(k => ({userId: k.user_id, name: k.name})),
      // paid_workspace: the end of the period being paid for (null when the platform did not say).
      planEndsAt: r.reason === 'paid_workspace' ? (r.plan_ends_at?.toISOString() ?? null) : null,
      // workspace_has_guests: how many guests, and some of the boards they are on.
      guests: r.reason === 'workspace_has_guests' ? r.guests : 0,
      boards: guestBoards.filter(k => k.workspace_id === r.id).map(k => ({boardId: k.board_id, name: k.name})),
      subscriptionId: null as string | null,
      // What the person can do about it (the UI links to the matching screen).
      actions: [
        ...(r.archived ? ['restore'] : []),
        r.reason === 'last_workspace_owner' ? 'transfer_ownership' : r.reason === 'workspace_has_guests' ? 'remove_guests' : 'cancel_plan',
      ],
    }));
  // REQ-2: one blocker per renewing plan they bought, except a solo workspace's own paid plan (paid_workspace covers it,
  // and the trigger checks that first).
  const ownPaid = new Set(rows.filter(r => r.paid).map(r => r.id));
  const subscriptionBlockers = subs
    .filter(m => m.workspace_id === null || !ownPaid.has(m.workspace_id))
    .map(m => ({
      reason: 'paying_subscription' as Reason,
      workspaceId: m.workspace_id,
      name: m.name ?? '',
      plan: m.plan ?? '',
      archived: m.archived === true,
      otherMembers: 0,
      candidates: [] as {userId: number; name: string | null}[],
      planEndsAt: m.current_period_end?.toISOString() ?? null,
      guests: 0,
      boards: [] as {boardId: number; name: string}[],
      subscriptionId: m.subscription_id as string | null,
      actions: ['cancel_plan'],
    }));
  const blockers = [...workspaceBlockers, ...subscriptionBlockers];
  // Deleted with the account: every workspace where the viewer is the only member and nothing blocks.
  const gone = rows.filter(r => r.reason === null && r.others === 0);
  const s = sums[0] ?? {memberships: 0, inbox_cards: 0, comments: 0, messages: 0, cards: 0};

  c.header('Cache-Control', 'private, no-store');
  return c.json({
    canDelete: blockers.length === 0,
    blockers,
    summary: {
      // Gone with the account: memberships, stars, notifications, saved filters, your Inbox and its cards, and each
      // workspace where you are the only member, with everything in it ("this workspace and its content will be deleted").
      removed: {
        memberships: Math.min(s.memberships, CAP),
        inboxCards: Math.min(s.inbox_cards, CAP),
        emptyWorkspaces: gone.filter(r => !r.with_content).length,
        workspaces: gone.map(r => ({
          workspaceId: r.id,
          name: r.name,
          archived: r.archived,
          plan: r.plan,
          withContent: r.with_content,
          // A cancelled paid plan: the paid time left ends with the workspace.
          planEndsAt: r.plan_ends_at?.toISOString() ?? null,
        })),
      },
      // Kept, shown as "Deleted user": what you wrote that stays (not what goes with a workspace or your Inbox).
      anonymised: {comments: Math.min(s.comments, CAP), messages: Math.min(s.messages, CAP), cards: Math.min(s.cards, CAP)},
      cap: CAP,
    },
  });
});
