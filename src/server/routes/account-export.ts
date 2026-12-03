import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';

import {audit} from '../../platform/auth';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {dbLimited} from '../soft-limit';

/**
 * PRIV-4: the signed-in person's own data, as one JSON download (right of access / portability, GDPR Art. 15/20).
 *
 *   GET /account/export   → `lanefold-my-data-<date>.json` (attachment)
 *
 * OWN rows only: every read is `where: {userId | authorId | senderId: viewer.id}`; no id from the request is used.
 * Never another person's email or name: memberships carry the workspace/board name, content carries only ids.
 * Bounded: each list is the newest `LIMIT` rows (`truncated` says when there were more), all reads in parallel
 * on indexed columns. Rate limited to one export per hour per person with `dbLimited` (taken before the reads, so it
 * holds under a parallel burst: API-1); the export is audited (`account_data_exported`). HEAD is refused (405).
 */
const HOUR_MS = 3600_000;
const LIMIT = 2000;
const NOTIFICATIONS_LIMIT = 1000;
export const EXPORT_ACTION = 'account_data_exported';

/** `take` one more than the limit, so `truncated` is known without a count. */
function page<T>(rows: T[], limit: number): {items: T[]; truncated: boolean} {
  return {items: rows.slice(0, limit), truncated: rows.length > limit};
}

/** JSON cannot carry a BigInt: ids become strings. */
const plain = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)));

/** Hono answers HEAD with the GET handler: a HEAD would run the whole export (and take the hour's slot). Refused first. */
const getOnly = createMiddleware(async (c, next) => {
  if (c.req.method !== 'GET') {
    c.header('Allow', 'GET');
    return c.json(problem('not_supported', 'Use GET to download your data.'), 405);
  }
  await next();
});

export const accountExportRoutes = new Hono().get('/account/export', getOnly, withViewer, requireAuth, withDb, async c => {
  const {db, viewer} = c.var;
  const me = viewer.id!;
  c.header('Cache-Control', 'private, no-store');

  // API-1: the hour's slot is TAKEN, atomically, before anything is read (soft-limit.ts dbLimited: a per-person lock and
  // one counting insert), so a parallel burst gets exactly one export. The audit row below stays the record of it.
  if (await dbLimited(db, me, 'export', 1, HOUR_MS / 1000)) {
    c.header('Retry-After', '3600');
    return c.json(problem('rate_limited', 'You can download your data once an hour. Try again later.'), 429);
  }

  const take = LIMIT + 1;
  const [user, profile, workspaces, boards, comments, messages, commentReactions, messageReactions, savedFilters, lanePrefs, starredBoards, notifications, accessRequests, timeEntries] =
    await Promise.all([
      db.user.findUnique({
        where: {id: me},
        select: {id: true, name: true, email: true, status: true, emailVerifiedAt: true, lastLoginAt: true, totpEnabledAt: true, createdAt: true, updatedAt: true},
      }),
      db.userProfile.findUnique({
        where: {userId: me},
        select: {
          locale: true, timezone: true, firstDayOfWeek: true, themeMode: true, accentHex: true, density: true, fontScale: true,
          radius: true, reduceMotion: true, emailNotifyMode: true, emailNotifiedAt: true, digestHour: true, digestTz: true,
          digestLastOn: true, createdAt: true, updatedAt: true,
        },
      }),
      db.workspaceMember.findMany({
        where: {userId: me},
        select: {workspaceId: true, role: true, createdAt: true, workspace: {select: {name: true}}},
        orderBy: {workspaceId: 'asc'},
        take,
      }),
      db.boardMember.findMany({
        where: {userId: me},
        select: {boardId: true, workspaceId: true, role: true, createdAt: true, board: {select: {name: true}}},
        orderBy: [{workspaceId: 'asc'}],
        take,
      }),
      db.comment.findMany({
        where: {authorId: me},
        select: {id: true, cardId: true, workspaceId: true, bodyMd: true, createdAt: true, editedAt: true},
        orderBy: {createdAt: 'desc'},
        take,
      }),
      db.message.findMany({
        where: {senderId: me},
        select: {id: true, conversationId: true, workspaceId: true, parentId: true, bodyMd: true, createdAt: true, editedAt: true, deletedAt: true},
        orderBy: {createdAt: 'desc'},
        take,
      }),
      db.commentReaction.findMany({where: {userId: me}, select: {commentId: true, emoji: true, createdAt: true}, take}),
      db.messageReaction.findMany({where: {userId: me}, select: {messageId: true, emoji: true, createdAt: true}, take}),
      db.savedFilter.findMany({
        where: {userId: me},
        select: {id: true, workspaceId: true, boardId: true, name: true, filter: true, scope: true, createdAt: true, updatedAt: true},
        orderBy: [{boardId: 'asc'}, {id: 'asc'}],
        take,
      }),
      db.lanePref.findMany({where: {userId: me}, select: {laneId: true, boardId: true, workspaceId: true, pinned: true, watching: true, updatedAt: true}, take}),
      db.boardStar.findMany({where: {userId: me}, select: {boardId: true, createdAt: true}, take}),
      db.notification.findMany({
        where: {userId: me},
        select: {id: true, workspaceId: true, kind: true, boardId: true, cardId: true, conversationId: true, readAt: true, createdAt: true},
        orderBy: {id: 'desc'},
        take: NOTIFICATIONS_LIMIT + 1,
      }),
      db.boardAccessRequest.findMany({
        where: {userId: me},
        select: {id: true, boardId: true, workspaceId: true, status: true, requestedAt: true, decidedAt: true},
        orderBy: {requestedAt: 'desc'},
        take,
      }),
      db.timeEntry.findMany({
        where: {userId: me},
        select: {id: true, cardId: true, boardId: true, workspaceId: true, minutes: true, spentOn: true, note: true, createdAt: true},
        take,
      }),
    ]);
  if (!user) return c.json(problem('not_found', 'No such account.'), 404);

  const body = {
    exportedAt: new Date().toISOString(),
    about:
      'Your own data in this app: your account, settings, memberships and what you wrote or did. Ids refer to cards, boards, conversations and workspaces you can open in the app. Other people are never named here.',
    account: {...user, twoStepOn: user.totpEnabledAt !== null, totpEnabledAt: undefined},
    preferences: profile,
    workspaces: page(workspaces.map(w => ({workspaceId: w.workspaceId, name: w.workspace.name, role: w.role, joinedAt: w.createdAt})), LIMIT),
    boards: page(boards.map(b => ({boardId: b.boardId, workspaceId: b.workspaceId, name: b.board.name, role: b.role, joinedAt: b.createdAt})), LIMIT),
    comments: page(comments, LIMIT),
    messages: page(messages, LIMIT),
    reactions: {comments: page(commentReactions, LIMIT), messages: page(messageReactions, LIMIT)},
    savedFilters: page(savedFilters, LIMIT),
    lanePreferences: page(lanePrefs, LIMIT),
    starredBoards: page(starredBoards, LIMIT),
    notifications: page(notifications, NOTIFICATIONS_LIMIT),
    boardAccessRequests: page(accessRequests, LIMIT),
    timeEntries: page(timeEntries, LIMIT),
  };

  await audit(db, {actorUserId: me, action: EXPORT_ACTION, target: ['user', me]});
  const day = new Date().toISOString().slice(0, 10);
  c.header('Content-Disposition', `attachment; filename="lanefold-my-data-${day}.json"`);
  return c.json(plain(body) as Record<string, unknown>);
});
