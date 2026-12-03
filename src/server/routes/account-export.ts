import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import type {PrismaClient} from '../../generated/prisma/client';
import {audit} from '../../platform/auth';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {boardReadable} from '../board-access-via';
import {dbLimited} from '../soft-limit';

/**
 * PRIV-4 / PRIV-1: the signed-in person's own data, as JSON (right of access / portability, GDPR Art. 15/20).
 *
 *   GET /account/export                          → `lanefold-my-data-<date>.json` (attachment): every list's newest page
 *   GET /account/export/more?list=<name>&before=<cursor>
 *                                                → the next (older) page of ONE list: `{list, items, truncated, nextBefore}`
 *
 * What is in it: the account, settings, memberships, everything the person wrote (cards they created with their
 * checklists, comments, messages, uploaded files' details, templates, recurrences, flows, saved filters), what they
 * are on (card assignments and watches, conversations), reactions, notifications, board access requests, time entries,
 * orders and subscriptions, and their signed-in devices (browser and dates). Not in it: other people's content, the
 * card activity log (shown on each card in the app), and content others can edit (cards, checklists, card files,
 * templates, flows, recurrences) on boards the person can no longer open, e.g. in a workspace they left (`onReadableBoard`).
 *
 * OWN rows only: every read is keyed on the viewer's id (`userId | authorId | senderId | createdBy | uploadedBy`); the
 * only request input is the list name (a fixed map) and a numeric cursor. Never another person's email or name:
 * memberships carry the workspace/board name, content carries only ids. Never a password, token or hash.
 *
 * Bounded: each list is a keyset page (`LIMIT` rows, newest first, `nextBefore` when there is more), all reads in
 * parallel on indexed columns; long text pages smaller (`TEXT_LIMIT`, cards at 250) so the file stays small in the
 * Worker. Settings › Account walks the `nextBefore` pages into ONE file (`src/app/settings/account.tsx`), so nothing is
 * silently cut (PRIV-1 / DATA-5).
 *
 * Rate limited with `dbLimited` (taken before the reads, so it holds under a parallel burst: API-1): one full export an
 * hour, and up to 300 further pages an hour. The export is audited (`account_data_exported`). HEAD is refused (405).
 */
const HOUR_MS = 3600_000;
const LIMIT = 2000;
/** Comments (up to 5,000 characters) and messages (4,000) page at 1,000, cards (20,000) at 250: a page stays a few MB. */
const TEXT_LIMIT = 1000;
const MORE_PAGES_PER_HOUR = 300;
export const EXPORT_ACTION = 'account_data_exported';

type Db = PrismaClient;
type Row = Record<string, unknown>;

/** One exportable list: its page size, its read (newest first, older than `before`), and the cursor of a row. */
interface ListSpec {
  limit: number;
  /** Parses a `before` cursor from the request; null when malformed. */
  parse: (raw: string) => unknown;
  read: (db: Db, me: number, before: unknown, take: number) => Promise<Row[]>;
  cursor: (row: Row) => string;
}

const intCursor = (raw: string) => (/^\d{1,10}$/.test(raw) && Number(raw) <= 2_147_483_647 ? Number(raw) : null);
const bigCursor = (raw: string) => (/^\d{1,19}$/.test(raw) ? BigInt(raw) : null);
/** Comment reactions are keyed (commentId, emoji) for one person: `<commentId>:<emoji>`. */
const reactionCursor = (raw: string) => {
  const at = raw.indexOf(':');
  const id = intCursor(raw.slice(0, at));
  const emoji = raw.slice(at + 1);
  return at > 0 && id !== null && emoji.length >= 1 && emoji.length <= 16 ? {commentId: id, emoji} : null;
};
const by = (key: string) => (row: Row) => String(row[key]);

/**
 * Like Trello: content other people can also edit (a card's text, its checklists, a card file's name, a template, a
 * flow, a recurrence) is in the export only while the person can still open it in the app: the card read routes' rule
 * (boardAccess, as the `boardReadable` filter IN the query), or for a template, an active workspace membership. A
 * workspace they left (or a private board they lost their seat on) keeps its later edits by others out of their file.
 * Their OWN words stay wherever they are (comments, messages, time-entry notes, chat files): that is their data.
 */
const onReadableBoard = (me: number) => ({board: boardReadable(me)});

/** Card files are downloaded through the access-checked route (a fresh 5-minute link); chat files through chat's. */
function fileLink(a: {id: number; fileId: string | null; ready: boolean; cardId: number | null; messageId: bigint | null}): string | null {
  if (!a.fileId || !a.ready) return null;
  if (a.cardId !== null) return `/site-api/attachments/${a.id}/view?download=1`;
  if (a.messageId !== null) return `/site-api/chat/attachments/${a.id}/view`;
  return null;
}

export const EXPORT_LISTS = {
  workspaces: {
    limit: LIMIT, parse: intCursor, cursor: by('workspaceId'),
    read: async (db, me, before, take) =>
      (await db.workspaceMember.findMany({
        where: {userId: me, ...(before !== null ? {workspaceId: {lt: before as number}} : {})},
        select: {workspaceId: true, role: true, createdAt: true, workspace: {select: {name: true}}},
        orderBy: {workspaceId: 'desc'}, take,
      })).map(w => ({workspaceId: w.workspaceId, name: w.workspace.name, role: w.role, joinedAt: w.createdAt})),
  },
  boards: {
    limit: LIMIT, parse: intCursor, cursor: by('boardId'),
    read: async (db, me, before, take) =>
      (await db.boardMember.findMany({
        where: {userId: me, ...(before !== null ? {boardId: {lt: before as number}} : {})},
        select: {boardId: true, workspaceId: true, role: true, createdAt: true, board: {select: {name: true}}},
        orderBy: {boardId: 'desc'}, take,
      })).map(b => ({boardId: b.boardId, workspaceId: b.workspaceId, name: b.board.name, role: b.role, joinedAt: b.createdAt})),
  },
  cards: {
    limit: 250, parse: intCursor, cursor: by('id'),
    read: (db, me, before, take) =>
      db.card.findMany({
        where: {createdBy: me, ...onReadableBoard(me), ...(before !== null ? {id: {lt: before as number}} : {})},
        select: {
          id: true, workspaceId: true, boardId: true, laneId: true, number: true, title: true, descriptionMd: true, priority: true,
          startDate: true, dueDate: true, dueAt: true, completedAt: true, archivedAt: true, createdAt: true, updatedAt: true,
        },
        orderBy: {id: 'desc'}, take,
      }),
  },
  checklists: {
    limit: LIMIT, parse: intCursor, cursor: by('id'),
    read: (db, me, before, take) =>
      db.checklist.findMany({
        where: {card: {createdBy: me, ...onReadableBoard(me)}, ...(before !== null ? {id: {lt: before as number}} : {})},
        select: {id: true, cardId: true, title: true, createdAt: true},
        orderBy: {id: 'desc'}, take,
      }),
  },
  checklistItems: {
    limit: LIMIT, parse: intCursor, cursor: by('id'),
    read: (db, me, before, take) =>
      db.checklistItem.findMany({
        where: {checklist: {card: {createdBy: me, ...onReadableBoard(me)}}, ...(before !== null ? {id: {lt: before as number}} : {})},
        select: {id: true, checklistId: true, text: true, doneAt: true, dueDate: true, dueAt: true, createdAt: true},
        orderBy: {id: 'desc'}, take,
      }),
  },
  cardAssignments: {
    limit: LIMIT, parse: intCursor, cursor: by('cardId'),
    read: (db, me, before, take) =>
      db.cardMember.findMany({
        where: {userId: me, ...(before !== null ? {cardId: {lt: before as number}} : {})},
        select: {cardId: true, workspaceId: true, createdAt: true},
        orderBy: {cardId: 'desc'}, take,
      }),
  },
  cardWatches: {
    limit: LIMIT, parse: intCursor, cursor: by('cardId'),
    read: (db, me, before, take) =>
      db.cardWatcher.findMany({
        where: {userId: me, ...(before !== null ? {cardId: {lt: before as number}} : {})},
        select: {cardId: true, createdAt: true},
        orderBy: {cardId: 'desc'}, take,
      }),
  },
  attachments: {
    limit: LIMIT, parse: intCursor, cursor: by('id'),
    read: async (db, me, before, take) =>
      (await db.attachment.findMany({
        // A card's file only while its card can be opened; a chat file (or one not sent yet) is the person's own upload.
        where: {uploadedBy: me, OR: [{cardId: null}, {card: onReadableBoard(me)}], ...(before !== null ? {id: {lt: before as number}} : {})},
        select: {id: true, workspaceId: true, cardId: true, messageId: true, fileId: true, url: true, name: true, contentType: true, size: true, ready: true, createdAt: true},
        orderBy: {id: 'desc'}, take,
      })).map(({fileId, ...a}) => ({...a, download: fileLink({...a, fileId})})),
  },
  comments: {
    limit: TEXT_LIMIT, parse: intCursor, cursor: by('id'),
    read: (db, me, before, take) =>
      db.comment.findMany({
        where: {authorId: me, ...(before !== null ? {id: {lt: before as number}} : {})},
        select: {id: true, cardId: true, workspaceId: true, bodyMd: true, createdAt: true, editedAt: true},
        orderBy: {id: 'desc'}, take,
      }),
  },
  messages: {
    limit: TEXT_LIMIT, parse: bigCursor, cursor: by('id'),
    read: (db, me, before, take) =>
      db.message.findMany({
        where: {senderId: me, ...(before !== null ? {id: {lt: before as bigint}} : {})},
        select: {id: true, conversationId: true, workspaceId: true, parentId: true, bodyMd: true, createdAt: true, editedAt: true, deletedAt: true},
        orderBy: {id: 'desc'}, take,
      }),
  },
  conversations: {
    limit: LIMIT, parse: intCursor, cursor: by('conversationId'),
    read: async (db, me, before, take) =>
      (await db.conversationMember.findMany({
        where: {userId: me, ...(before !== null ? {conversationId: {lt: before as number}} : {})},
        // The kind only: a DM's or group's other people are never named here.
        select: {conversationId: true, workspaceId: true, mutedAt: true, createdAt: true, conversation: {select: {kind: true}}},
        orderBy: {conversationId: 'desc'}, take,
      })).map(m => ({conversationId: m.conversationId, workspaceId: m.workspaceId, kind: m.conversation.kind, mutedAt: m.mutedAt, joinedAt: m.createdAt})),
  },
  commentReactions: {
    limit: LIMIT, parse: reactionCursor, cursor: row => `${row.commentId as number}:${row.emoji as string}`,
    read: (db, me, before, take) => {
      const b = before as {commentId: number; emoji: string} | null;
      return db.commentReaction.findMany({
        where: {userId: me, ...(b ? {OR: [{commentId: {lt: b.commentId}}, {commentId: b.commentId, emoji: {lt: b.emoji}}]} : {})},
        select: {commentId: true, emoji: true, createdAt: true},
        orderBy: [{commentId: 'desc'}, {emoji: 'desc'}], take,
      });
    },
  },
  messageReactions: {
    limit: LIMIT, parse: bigCursor, cursor: by('messageId'),
    read: (db, me, before, take) =>
      db.messageReaction.findMany({
        where: {userId: me, ...(before !== null ? {messageId: {lt: before as bigint}} : {})},
        select: {messageId: true, emoji: true, createdAt: true},
        orderBy: {messageId: 'desc'}, take,
      }),
  },
  savedFilters: {
    limit: LIMIT, parse: intCursor, cursor: by('id'),
    read: (db, me, before, take) =>
      db.savedFilter.findMany({
        where: {userId: me, ...(before !== null ? {id: {lt: before as number}} : {})},
        select: {id: true, workspaceId: true, boardId: true, name: true, filter: true, scope: true, createdAt: true, updatedAt: true},
        orderBy: {id: 'desc'}, take,
      }),
  },
  lanePreferences: {
    limit: LIMIT, parse: intCursor, cursor: by('laneId'),
    read: (db, me, before, take) =>
      db.lanePref.findMany({
        where: {userId: me, ...(before !== null ? {laneId: {lt: before as number}} : {})},
        select: {laneId: true, boardId: true, workspaceId: true, pinned: true, watching: true, updatedAt: true},
        orderBy: {laneId: 'desc'}, take,
      }),
  },
  starredBoards: {
    limit: LIMIT, parse: intCursor, cursor: by('boardId'),
    read: (db, me, before, take) =>
      db.boardStar.findMany({
        where: {userId: me, ...(before !== null ? {boardId: {lt: before as number}} : {})},
        select: {boardId: true, createdAt: true},
        orderBy: {boardId: 'desc'}, take,
      }),
  },
  cardTemplates: {
    limit: LIMIT, parse: intCursor, cursor: by('id'),
    read: (db, me, before, take) =>
      db.cardTemplate.findMany({
        where: {createdBy: me, workspace: {archivedAt: null, members: {some: {userId: me}}}, ...(before !== null ? {id: {lt: before as number}} : {})},
        select: {id: true, workspaceId: true, kind: true, name: true, payload: true, createdAt: true},
        orderBy: {id: 'desc'}, take,
      }),
  },
  cardRecurrences: {
    limit: LIMIT, parse: intCursor, cursor: by('cardId'),
    read: (db, me, before, take) =>
      db.cardRecurrence.findMany({
        where: {createdBy: me, card: onReadableBoard(me), ...(before !== null ? {cardId: {lt: before as number}} : {})},
        select: {cardId: true, workspaceId: true, boardId: true, frequency: true, intervalCount: true, anchorOn: true, endsOn: true, nextRunOn: true, enabled: true, createdAt: true},
        orderBy: {cardId: 'desc'}, take,
      }),
  },
  flows: {
    limit: LIMIT, parse: intCursor, cursor: by('id'),
    read: (db, me, before, take) =>
      db.flow.findMany({
        where: {createdBy: me, ...onReadableBoard(me), ...(before !== null ? {id: {lt: before as number}} : {})},
        select: {id: true, workspaceId: true, boardId: true, name: true, triggerKind: true, enabled: true, config: true, createdAt: true, updatedAt: true},
        orderBy: {id: 'desc'}, take,
      }),
  },
  notifications: {
    limit: 1000, parse: bigCursor, cursor: by('id'),
    read: (db, me, before, take) =>
      db.notification.findMany({
        where: {userId: me, ...(before !== null ? {id: {lt: before as bigint}} : {})},
        select: {id: true, workspaceId: true, kind: true, boardId: true, cardId: true, conversationId: true, readAt: true, createdAt: true},
        orderBy: {id: 'desc'}, take,
      }),
  },
  boardAccessRequests: {
    limit: LIMIT, parse: intCursor, cursor: by('id'),
    read: (db, me, before, take) =>
      db.boardAccessRequest.findMany({
        where: {userId: me, ...(before !== null ? {id: {lt: before as number}} : {})},
        select: {id: true, boardId: true, workspaceId: true, status: true, requestedAt: true, decidedAt: true},
        orderBy: {id: 'desc'}, take,
      }),
  },
  timeEntries: {
    limit: LIMIT, parse: intCursor, cursor: by('id'),
    read: (db, me, before, take) =>
      db.timeEntry.findMany({
        where: {userId: me, ...(before !== null ? {id: {lt: before as number}} : {})},
        select: {id: true, cardId: true, boardId: true, workspaceId: true, minutes: true, spentOn: true, note: true, createdAt: true},
        orderBy: {id: 'desc'}, take,
      }),
  },
  orders: {
    limit: LIMIT, parse: intCursor, cursor: by('id'),
    read: (db, me, before, take) =>
      db.order.findMany({
        where: {userId: me, ...(before !== null ? {id: {lt: before as number}} : {})},
        select: {id: true, priceKey: true, mode: true, status: true, quantity: true, amountCents: true, currency: true, paidAt: true, createdAt: true},
        orderBy: {id: 'desc'}, take,
      }),
  },
  subscriptions: {
    limit: LIMIT, parse: intCursor, cursor: by('id'),
    read: (db, me, before, take) =>
      db.membership.findMany({
        where: {userId: me, ...(before !== null ? {id: {lt: before as number}} : {})},
        select: {id: true, workspaceId: true, priceKey: true, mode: true, status: true, currentPeriodEnd: true, accessEndsAt: true, createdAt: true},
        orderBy: {id: 'desc'}, take,
      }),
  },
} satisfies Record<string, ListSpec>;

export type ExportList = keyof typeof EXPORT_LISTS;
const LIST_NAMES = Object.keys(EXPORT_LISTS) as ExportList[];

/** One page of one list: `take` one more than the limit, so `nextBefore` is known without a count. */
async function readPage(db: Db, me: number, name: ExportList, before: unknown) {
  const spec: ListSpec = EXPORT_LISTS[name];
  const rows = await spec.read(db, me, before, spec.limit + 1);
  const items = rows.slice(0, spec.limit);
  const more = rows.length > spec.limit;
  return {items, truncated: more, nextBefore: more ? spec.cursor(items.at(-1)!) : null};
}

/**
 * Signed-in devices: one per sign-in (a refresh-token family; every rotation adds a row to it). The browser and the
 * dates only, never a token, hash or address hash. A person has a handful; bounded at 500 newest.
 */
async function readDevices(db: Db, me: number) {
  return db.$queryRaw<{userAgent: string | null; signedInAt: Date; lastUsedAt: Date; active: boolean}[]>`
    SELECT (array_agg(user_agent ORDER BY id DESC))[1] AS "userAgent",
           min(created_at) AS "signedInAt",
           max(created_at) AS "lastUsedAt",
           bool_or(revoked_at IS NULL AND expires_at > now()) AS "active"
      FROM refresh_tokens
     WHERE user_id = ${me}
     GROUP BY family_id
     ORDER BY max(created_at) DESC
     LIMIT 500`;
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

const moreQuery = validator('query', (value, c) => {
  const list = typeof value.list === 'string' ? value.list : '';
  const raw = typeof value.before === 'string' ? value.before : '';
  if (!Object.hasOwn(EXPORT_LISTS, list)) return c.json(problem('invalid_input', 'Unknown list.'), 422);
  const name = list as ExportList;
  const before = raw.length > 0 && raw.length <= 40 ? (EXPORT_LISTS[name] as ListSpec).parse(raw) : null;
  if (before === null) return c.json(problem('invalid_input', 'A page needs the `before` the previous page gave.'), 422);
  return {list: name, before};
});

export const accountExportRoutes = new Hono()
  .get('/account/export', getOnly, withViewer, requireAuth, withDb, async c => {
    const {db, viewer} = c.var;
    const me = viewer.id!;
    c.header('Cache-Control', 'private, no-store');

    // API-1: the hour's slot is TAKEN, atomically, before anything is read (soft-limit.ts dbLimited: a per-person lock and
    // one counting insert), so a parallel burst gets exactly one export. The audit row below stays the record of it.
    if (await dbLimited(db, me, 'export', 1, HOUR_MS / 1000)) {
      c.header('Retry-After', '3600');
      return c.json(problem('rate_limited', 'You can download your data once an hour. Try again later.'), 429);
    }

    const [user, profile, devices, ...pages] = await Promise.all([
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
      readDevices(db, me),
      ...LIST_NAMES.map(name => readPage(db, me, name, null)),
    ]);
    if (!user) return c.json(problem('not_found', 'No such account.'), 404);

    const body: Record<string, unknown> = {
      exportedAt: new Date().toISOString(),
      about:
        'Your own data in this app: your account, settings, memberships, signed-in devices, payments, and what you wrote or did (cards you created with their checklists, comments, messages, files you uploaded, templates, flows). Cards, their checklists and files, templates and flows are included only from boards and workspaces you can still open, like in the app; your own comments and messages are always included. Ids refer to cards, boards, conversations and workspaces you can open in the app. Other people are never named here. A list with "truncated": true has more: the Download my data button in Settings fetches every page into this file; the rest of a list can also be read with GET /site-api/account/export/more?list=<name>&before=<nextBefore>.',
      account: {...user, twoStepOn: user.totpEnabledAt !== null, totpEnabledAt: undefined},
      preferences: profile,
      devices,
    };
    LIST_NAMES.forEach((name, i) => (body[name] = pages[i]));

    await audit(db, {actorUserId: me, action: EXPORT_ACTION, target: ['user', me]});
    const day = new Date().toISOString().slice(0, 10);
    c.header('Content-Disposition', `attachment; filename="lanefold-my-data-${day}.json"`);
    return c.json(plain(body) as Record<string, unknown>);
  })
  .get('/account/export/more', getOnly, moreQuery, withViewer, requireAuth, withDb, async c => {
    const {db, viewer} = c.var;
    const me = viewer.id!;
    c.header('Cache-Control', 'private, no-store');
    if (await dbLimited(db, me, 'export-more', MORE_PAGES_PER_HOUR, HOUR_MS / 1000)) {
      c.header('Retry-After', '3600');
      return c.json(problem('rate_limited', 'Too many export pages this hour. Try again later.'), 429);
    }
    const {list, before} = c.req.valid('query');
    const page = await readPage(db, me, list, before);
    return c.json(plain({list, ...page}) as Record<string, unknown>);
  });
