import {Hono, type Context} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {Prisma, type PrismaClient} from '../../generated/prisma/client';
import {audit} from '../../platform/auth/audit';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {distinctCardNumbers, MAX_REFS_PER_PAGE} from '../../lib/card-number-refs';
import {mentionsAll} from '../../lib/mention-all';
import {getEntitlements} from '../entitlements';
import {notify} from '../notifications';
import {boardAccess, notFound, rankOf, requireWorkspaceRole, resolveBoardRole, type BoardRole, type WorkspaceRole} from '../workspaces';

const BOARD_ROLES = new Set<string>(['admin', 'member', 'viewer']);
import {idOf, invalid, objectOf, textField, type FieldError} from '../validation';
import {afterResponse, notifyAfterResponse, type WithExecutionCtx} from '../after-response';
import {noteConversationChanged} from '../live';
import {dbLimited, softCheck} from '../soft-limit';
import {CHAT_FILES_PER_MESSAGE, chatFileShape, type ChatFileRow} from '../../lib/chat-files';

/**
 * Phase 4b: chat. Mounted ONCE at `/` in `app.ts`. Real time is polling (SPEC §8): `pulse` says which
 * conversations moved, `messages?after=<seq>` fetches only what is new.
 *
 *   GET  /chat/pulse                           my conversations: last_seq, last_read_seq, unread (one query)
 *   GET  /workspaces/:id/conversations         channels + my DMs, groups and board chats
 *   POST /workspaces/:id/conversations         new channel / group, or open a DM (idempotent)
 *   GET  /boards/:id/conversation              the board's chat and my seat in it (read only: null before its first open)
 *   POST /boards/:id/conversation              open the board's chat: create it on first use and join it (idempotent)
 *   GET  /conversations/:id/messages           ?before=<seq> (older) | ?after=<seq> (poll) | ?parent=<id> (a thread)
 *   POST /conversations/:id/messages           send (client_id makes a retry idempotent; rate limited)
 *   POST /conversations/:id/read               move my read marker {seq}
 *   PUT|DELETE /conversations/:id/mute         mute / unmute for me
 *   PUT|DELETE /conversations/:id/archive      archive / restore a channel (workspace owners and admins)
 *   GET  /conversations/:id/members            the people of a DM or group (one query)
 *   GET  /workspaces/:id/chat-people           names and roles of the workspace (mentions, role badges; never emails)
 *   PATCH|DELETE /messages/:id                 edit / soft-delete (own; moderators may delete)
 *   PUT|DELETE /messages/:id/reactions         {emoji} (one per person: PUT with another emoji replaces mine)
 *   PUT|DELETE /messages/:id/pin               pin (moderators, or any participant of a DM / group)
 *
 * Access (`conversationAccess`): the workspace membership is IN the query, so a conversation of another
 * workspace is a 404 exactly like a missing one. Channels: every workspace member reads, member and up
 * write. Board chats follow `boardAccess` (viewers read only). DMs and groups: only their members.
 * Every write carries `conversation_id` AND `workspace_id` in its `where`. Never returns emails: people
 * are `{id, name}`.
 */

const PAGE = 50;
const MAX_BODY = 4000;
const MAX_MENTIONS = 20;
const MAX_CARD_REFS = 10;
const MAX_GROUP = 40;
const MAX_CHANNELS = 50;
/** Groups and DMs one person may start in one workspace per hour. */
const CONVERSATIONS_PER_HOUR = 30;
const LIST_CAP = 100;
const PULSE_CAP = 200;
const MAX_EMOJI_PER_MESSAGE = 20;
/** The most people `GET /workspaces/:id/chat-people` answers with (one bounded query). */
export const CHAT_PEOPLE_CAP = 500;
/** Sending: at most this many messages per user per minute / hour (bounded read of messages(sender_id, created_at)). */
const SEND_PER_MINUTE = 20;
const SEND_PER_HOUR = 300;
/** The first key of the per-sender advisory lock that serialises one person's sends (the second is their user id). */
const SEND_LOCK = 4002;

export const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

/* ------------------------------------------------------------- pure helpers */

/** Strips control characters (keeps newline and tab), normalizes line ends and trims. The text is Markdown, escaped on render. */
export function cleanBody(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‎‏‪-‮⁦-⁩]/g, '')
    .trim();
}

const EMOJI_RE = /^(?:\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}‍️])+$/u;
const HAS_PICTOGRAPH = /\p{Extended_Pictographic}/u;
/** At least one visible pictograph: a string of only joiners / variation selectors / skin-tone modifiers is an invisible reaction. */
export const isEmoji = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 16 && EMOJI_RE.test(v) && HAS_PICTOGRAPH.test(v);

/** Unread math: messages after my read marker, never negative. */
export const unreadOf = (lastSeq: bigint | number, lastReadSeq: bigint | number): number => {
  const n = Number(lastSeq) - Number(lastReadSeq);
  return n > 0 ? n : 0;
};

/** The DM key for a pair of users: `<smaller>:<larger>`. */
export const dmKeyOf = (a: number, b: number) => `${Math.min(a, b)}:${Math.max(a, b)}`;

export const messageIdOf = (value: unknown): bigint | undefined => {
  if (typeof value !== 'string' || !/^\d{1,18}$/.test(value)) return undefined;
  const n = BigInt(value);
  return n > 0n ? n : undefined;
};

const seqOf = (value: unknown): number | undefined => {
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) return undefined;
  return Number(value);
};

/** Prisma's "raw query failed" (never sent to the client). */
const RAW_QUERY_FAILED = 'P2010';

/** A unique violation: P2002 from a model query, or P2010 carrying Postgres 23505 from a raw one. */
const isUnique = (error: unknown) => {
  const e = error as {code?: unknown; message?: unknown; meta?: {driverAdapterError?: {cause?: {kind?: unknown}}}} | null;
  if (e?.code === 'P2002') return true;
  return (
    e?.code === RAW_QUERY_FAILED &&
    (e.meta?.driverAdapterError?.cause?.kind === 'UniqueConstraintViolation' || /\b23505\b/.test(String(e.message ?? '')))
  );
};

/* ------------------------------------------------------------------ access */

type Access = {
  conversationId: number;
  workspaceId: number;
  kind: string;
  boardId: number | null;
  lastSeq: number;
  /** `conversations.edit_rev`: moves on edits, deletes, reactions, pins, linked cards and new replies. */
  editRev: number;
  workspaceRole: WorkspaceRole;
  canRead: true;
  /** May send, react and edit own messages. */
  canWrite: boolean;
  /** May delete anyone's message and pin (admins of the workspace or the board). */
  canModerate: boolean;
  /** A board chat of an archived board, or an archived channel: nothing is written there. */
  archived: boolean;
  /** Has a `conversation_members` row (channels and board chats: created on first read or send). */
  joined: boolean;
  lastReadSeq: number;
  muted: boolean;
};

type AccessRow = {
  id: number;
  workspace_id: number;
  kind: string;
  board_id: number | null;
  last_seq: bigint;
  edit_rev: bigint;
  role: string;
  last_read_seq: bigint | null;
  muted_at: Date | null;
  joined: boolean;
  channel_archived: boolean;
  /** A board chat's board, read in the same query (null otherwise, or when it is in another workspace). */
  b_id: number | null;
  b_visibility: string | null;
  b_inbox_of: number | null;
  b_archived: boolean | null;
  bm_role: string | null;
};

/**
 * What the visitor may do in one conversation, or null: missing, another workspace (or an archived one), a DM or
 * group they are not in, a board they cannot see. ONE query: the conversation, my workspace role, my
 * conversation_members row and, for a board chat, its board and my seat on it (resolved with boardAccess()'s rules).
 */
export async function conversationAccess(db: PrismaClient, conversationId: number, userId: number): Promise<Access | null> {
  // The workspace membership gates everything: another workspace's conversation is "missing" (INNER JOIN).
  const rows = await db.$queryRaw<AccessRow[]>`
    SELECT cv.id, cv.workspace_id, cv.kind, cv.board_id, cv.last_seq, cv.edit_rev, wm.role,
           cm.last_read_seq, cm.muted_at, (cm.user_id IS NOT NULL) AS joined,
           (cv.kind = 'channel' AND cv.archived_at IS NOT NULL) AS channel_archived,
           b.id AS b_id, b.visibility AS b_visibility, b.inbox_of AS b_inbox_of,
           (b.archived_at IS NOT NULL) AS b_archived, bm.role AS bm_role
    FROM conversations cv
    JOIN workspace_members wm ON wm.workspace_id = cv.workspace_id AND wm.user_id = ${userId}
    JOIN workspaces w ON w.id = cv.workspace_id AND w.archived_at IS NULL
    LEFT JOIN conversation_members cm ON cm.conversation_id = cv.id AND cm.user_id = ${userId}
    LEFT JOIN boards b ON cv.kind = 'board' AND b.id = cv.board_id AND b.workspace_id = cv.workspace_id
    LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = ${userId}
    WHERE cv.id = ${conversationId}
    LIMIT 1`;
  const conv = rows[0];
  if (!conv) return null;
  const role = conv.role as WorkspaceRole;
  if (!role) return null;
  const rank = rankOf(role);
  const base = {
    conversationId: conv.id,
    workspaceId: conv.workspace_id,
    kind: conv.kind,
    boardId: conv.board_id,
    lastSeq: Number(conv.last_seq),
    editRev: Number(conv.edit_rev),
    workspaceRole: role,
    canRead: true as const,
    archived: false,
    joined: conv.joined,
    lastReadSeq: conv.joined ? Number(conv.last_read_seq) : 0,
    muted: Boolean(conv.muted_at),
  };
  // An archived channel is read-only for everyone (restoring it is its own route, for owners and admins).
  if (conv.kind === 'channel') {
    if (conv.channel_archived) return {...base, archived: true, canWrite: false, canModerate: false};
    return {...base, canWrite: rank >= 2, canModerate: rank >= 3};
  }
  if (conv.kind === 'dm' || conv.kind === 'group') {
    if (!conv.joined) return null;
    return {...base, canWrite: true, canModerate: false};
  }
  if (conv.kind === 'board' && conv.board_id) {
    // boardAccess()'s rules on the joined row. I am a workspace member here (the INNER JOIN), so never a guest, and
    // the board is in this conversation's (live) workspace (the JOIN), which is what boardReachable() asks.
    if (conv.b_id === null || conv.b_visibility === null) return null;
    if (conv.b_inbox_of !== null && conv.b_inbox_of !== userId) return null;
    const override = conv.bm_role && BOARD_ROLES.has(conv.bm_role) ? (conv.bm_role as BoardRole) : null;
    const boardRole = conv.b_inbox_of === userId ? (role === 'viewer' ? 'viewer' : 'admin') : resolveBoardRole(role, conv.b_visibility, override);
    if (!boardRole) return null;
    const archived = Boolean(conv.b_archived);
    return {...base, archived, canWrite: boardRole !== 'viewer' && !archived, canModerate: boardRole === 'admin' && !archived};
  }
  return null;
}

type ChatVars = {viewer: {id: number | null}; db: PrismaClient; access: Access; limit: {limited: boolean; record: () => Promise<void>} | null};

/**
 * Per-user limits (per minute) on the chat writes other than sending, which has its own exact limit: a script cannot
 * hammer edits, reactions, pins, read markers or mute. Generous for people, a cost guard for scripts.
 *
 * `exact` limits are counted in the database and hold under a parallel burst (soft-limit.ts dbLimited, API-3 / MAP-11):
 * edits, reactions and pins change what every open chat reloads, mute is rare. The read marker stays a SOFT limit on
 * the Site Cache: it is the most frequent call, its write only ever moves the person's own marker forward (a burst
 * writes nothing new), and over the limit it is answered without writing, so an exact count would cost more than it saves.
 */
type ChatLimit = {name: string; max: number; exact: boolean};
const LIMIT_EDIT: ChatLimit = {name: 'chat-edit', max: 60, exact: true};
const LIMIT_REACT: ChatLimit = {name: 'chat-react', max: 120, exact: true};
const LIMIT_PIN: ChatLimit = {name: 'chat-pin', max: 60, exact: true};
const LIMIT_READ: ChatLimit = {name: 'chat-read', max: 300, exact: false};
const LIMIT_MUTE: ChatLimit = {name: 'chat-mute', max: 30, exact: true};

const NO_RECORD = () => Promise.resolve();

/** A limit's verdict: an exact one is counted now (in the database), a soft one is read now and recorded later. */
async function limitGate(db: PrismaClient, userId: number, limit: ChatLimit): Promise<{limited: boolean; record: () => Promise<void>}> {
  if (!limit.exact) return softCheck(userId, limit.name, limit.max, 60);
  return {limited: await dbLimited(db, userId, limit.name, limit.max, 60), record: NO_RECORD};
}

/** The 429 of a soft limit (the Retry-After lets the client's cooldown wait it out). */
function tooFast(c: {header: (k: string, v: string) => void; json: (b: unknown, s: 429) => Response}) {
  c.header('Retry-After', '30');
  return c.json(problem('rate_limited', 'You are doing that too fast. Wait a moment and try again.'), 429);
}

/** Moves the conversation's edit counter (never `updated_at`: that orders the list by new messages). */
export const bumpEditRev = (db: Pick<PrismaClient, '$executeRaw'>, a: {conversationId: number; workspaceId: number}) => {
  // PERF-1: the open chats re-read their window after the answer is sent (live.ts publishes it).
  noteConversationChanged(a.conversationId, a.workspaceId);
  return db.$executeRaw`UPDATE conversations SET edit_rev = edit_rev + 1 WHERE id = ${a.conversationId} AND workspace_id = ${a.workspaceId}`;
};

/**
 * Route guard: the `:id` conversation must be reachable (else 404); `write` / `moderate` raise it to 403.
 * `send` is `write` WITHOUT the read-only plan check: the route MUST call `readOnlyBlock` (or read the entitlements)
 * itself before it writes anything, so that read can share a round trip with its other reads.
 */
export const requireConversation = (need: 'read' | 'write' | 'send' | 'moderate' = 'read', limit?: ChatLimit) =>
  createMiddleware<{Variables: ChatVars}>(async (c, next) => {
    const id = idOf(c.req.param('id'));
    if (!id) return notFound(c, 'conversation');
    // A soft limit's cache read rides beside the access read; an exact one is counted once access is proven.
    const [access, soft] = await Promise.all([
      conversationAccess(c.var.db, id, c.var.viewer.id!),
      limit && !limit.exact ? softCheck(c.var.viewer.id!, limit.name, limit.max, 60) : null,
    ]);
    if (!access) return notFound(c, 'conversation');
    c.set('limit', limit?.exact ? await limitGate(c.var.db, c.var.viewer.id!, limit) : soft);
    if (((need === 'write' || need === 'send') && !access.canWrite) || (need === 'moderate' && !access.canModerate)) {
      return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    }
    if (need === 'write') {
      const blocked = await readOnlyBlock(c, c.var.db, access.workspaceId);
      if (blocked) return blocked;
    }
    c.set('access', access);
    await next();
  });

/** The 409 of a read-only workspace (plan limits), or null when writing is allowed. */
async function readOnlyBlock(c: {json: (b: unknown, s: 409) => Response}, db: PrismaClient, workspaceId: number): Promise<Response | null> {
  return readOnlyAnswer(c, await getEntitlements(db, workspaceId));
}

/** `readOnlyBlock` for entitlements already read (side by side with a route's other reads). */
function readOnlyAnswer(c: {json: (b: unknown, s: 409) => Response}, ent: {readOnly: boolean} | null): Response | null {
  return ent?.readOnly ? c.json(problem('workspace_read_only', 'This workspace is read-only until its plan limits are fixed.'), 409) : null;
}

/* ------------------------------------------------------------------ shapes */

type Person = {id: number; name: string};

/** Names only, one query. A deleted account shows as null (the client says "Deleted user"). */
async function namesOf(db: PrismaClient, ids: Iterable<number | null>): Promise<Map<number, string>> {
  const unique = [...new Set(ids)].filter((id): id is number => id !== null).slice(0, 400);
  if (unique.length === 0) return new Map();
  const rows = await db.user.findMany({where: {id: {in: unique}}, select: {id: true, name: true}, take: 400});
  return new Map(rows.map(r => [r.id, r.name]));
}

const messageCols = {
  id: true,
  seq: true,
  senderId: true,
  bodyMd: true,
  parentId: true,
  kind: true,
  editedAt: true,
  deletedAt: true,
  pinnedAt: true,
  replyCount: true,
  createdAt: true,
  mentions: {select: {userId: true}, take: MAX_MENTIONS},
  cardRefs: {select: {cardId: true}, take: MAX_CARD_REFS},
  // Files sent with it (relation join: no extra round trip). Only confirmed ones; never the platform file id.
  attachments: {where: {ready: true}, select: {id: true, name: true, contentType: true, size: true}, orderBy: {id: 'asc'}, take: CHAT_FILES_PER_MESSAGE},
} as const;

type MessageRow = {
  id: bigint;
  seq: bigint;
  senderId: number | null;
  bodyMd: string;
  parentId: bigint | null;
  kind: string;
  editedAt: Date | null;
  deletedAt: Date | null;
  pinnedAt: Date | null;
  replyCount: number;
  createdAt: Date;
  mentions: {userId: number}[];
  cardRefs: {cardId: number}[];
  attachments: ChatFileRow[];
};

type ReactionGroup = {emoji: string; count: number; mine: boolean};

/** A `#42` in a board chat that resolved to a card the reader may open (id and title only; the title is plain text). */
type NumberRef = {id: number; boardId: number; title: string};
type NumberRefs = Map<number, NumberRef>;

function messageShape(r: MessageRow, names: Map<number, string>, reactions: ReactionGroup[], conversationId: number, refs?: NumberRefs) {
  const deleted = r.deletedAt !== null;
  // Only the numbers THIS message names, and only the ones that resolved: nothing else about a card travels.
  const numberRefs: Record<number, NumberRef> = {};
  if (refs && refs.size > 0 && !deleted) {
    for (const n of distinctCardNumbers(r.bodyMd)) {
      const hit = refs.get(n);
      if (hit) numberRefs[n] = hit;
    }
  }
  return {
    id: String(r.id),
    conversationId,
    seq: Number(r.seq),
    sender: {id: r.senderId, name: r.senderId === null ? null : (names.get(r.senderId) ?? null)} as {id: number | null; name: string | null},
    kind: r.kind,
    // A deleted message keeps its place but never its text.
    body: deleted ? '' : r.bodyMd,
    parentId: r.parentId === null ? null : String(r.parentId),
    replyCount: r.replyCount,
    edited: r.editedAt !== null,
    deleted,
    pinned: r.pinnedAt !== null,
    mentions: deleted ? [] : r.mentions.map(m => m.userId),
    // The names of the people named, from the same names read as the sender's: a mention shows even when the
    // person is outside the directory the client holds.
    mentionNames: deleted ? [] : r.mentions.map(m => names.get(m.userId) ?? ''),
    cardIds: deleted ? [] : r.cardRefs.map(x => x.cardId),
    files: deleted ? [] : r.attachments.map(chatFileShape),
    numberRefs,
    reactions: deleted ? [] : reactions,
    createdAt: r.createdAt.toISOString(),
  };
}

/** Reaction groups for many messages in ONE grouped query (bounded to these messages; 20 emoji each at most). */
async function reactionsFor(db: PrismaClient, messageIds: bigint[], me: number): Promise<Map<string, ReactionGroup[]>> {
  const out = new Map<string, ReactionGroup[]>();
  if (messageIds.length === 0) return out;
  const ids = messageIds.slice(0, 200).map(String);
  const rows = await db.$queryRaw<{message_id: bigint; emoji: string; n: number; mine: boolean}[]>`
    SELECT message_id, emoji, count(*)::int AS n, bool_or(user_id = ${me}) AS mine
    FROM message_reactions
    WHERE message_id = ANY(${ids}::text[]::bigint[])
    GROUP BY message_id, emoji
    ORDER BY message_id ASC, min(created_at) ASC, emoji ASC
    LIMIT ${ids.length * MAX_EMOJI_PER_MESSAGE}`;
  for (const r of rows) {
    const key = String(r.message_id);
    const groups = out.get(key) ?? [];
    groups.push({emoji: r.emoji, count: r.n, mine: r.mine});
    out.set(key, groups);
  }
  return out;
}

/**
 * `#42` in a BOARD chat: the cards of that board with those numbers that the reader may open. At most ONE query per
 * page (none when no message has a `#`), the numbers are distinct, capped, and looked up on the unique
 * (board_id, number) index. Not a board chat (channel, DM, group): no meaning, no query. An archived card, an
 * unknown number and a card the reader may not see all look the same (absent), so a number is no oracle.
 */
export async function cardNumberRefs(db: PrismaClient, a: Pick<Access, 'kind' | 'boardId' | 'workspaceId' | 'workspaceRole'>, me: number, rows: MessageRow[]): Promise<NumberRefs> {
  const out: NumberRefs = new Map();
  if (a.kind !== 'board' || !a.boardId) return out;
  const wanted = new Set<number>();
  for (const r of rows) {
    if (r.deletedAt !== null || !r.bodyMd.includes('#')) continue;
    for (const n of distinctCardNumbers(r.bodyMd)) wanted.add(n);
    if (wanted.size >= MAX_REFS_PER_PAGE) break;
  }
  if (wanted.size === 0) return out;
  const found = await db.card.findMany({
    where: {
      boardId: a.boardId,
      workspaceId: a.workspaceId,
      archivedAt: null,
      number: {in: [...wanted].slice(0, MAX_REFS_PER_PAGE)},
      board: linkableBoardWhere(me, a.workspaceRole),
    },
    select: {id: true, number: true, title: true, boardId: true},
    take: MAX_REFS_PER_PAGE,
  });
  for (const card of found) if (card.number !== null) out.set(card.number, {id: card.id, boardId: card.boardId, title: card.title});
  return out;
}

async function shapeMessages(db: PrismaClient, rows: MessageRow[], a: Access, me: number) {
  const conversationId = a.conversationId;
  const [names, reactions, refs] = await Promise.all([
    namesOf(db, [...rows.map(r => r.senderId), ...rows.flatMap(r => r.mentions.map(m => m.userId))]),
    reactionsFor(db, rows.map(r => r.id), me),
    cardNumberRefs(db, a, me, rows),
  ]);
  return {
    items: rows.map(r => messageShape(r, names, reactions.get(String(r.id)) ?? [], conversationId, refs)),
    names,
  };
}

/* --------------------------------------------------------------- validation */

const listQuery = validator('query', value => ({
  before: typeof value.before === 'string' ? value.before : '',
  after: typeof value.after === 'string' ? value.after : '',
  parent: typeof value.parent === 'string' ? value.parent : '',
  limit: typeof value.limit === 'string' ? value.limit : '',
}));

type NewMessage = {body: string; clientId: string; parentId: bigint | null; mentions: number[]; cardIds: number[]; attachmentIds: number[]; lastSeenSeq: number | null};

const idList = (value: unknown, max: number): number[] | null => {
  if (value === undefined) return [];
  return strictIdList(value, max);
};

/** Absent stays `undefined` (leave as is); present is validated. `null` = invalid. */
const optionalIdList = (value: unknown, max: number): number[] | null | undefined => (value === undefined ? undefined : strictIdList(value, max));

const strictIdList = (value: unknown, max: number): number[] | null => {
  if (!Array.isArray(value) || value.length > max) return null;
  const out = new Set<number>();
  for (const v of value) {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0 || v > 2_147_483_647) return null;
    out.add(v);
  }
  return [...out];
};

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,40}$/;

const bodyField = (value: unknown): {ok: true; value: string} | {ok: false; error: FieldError} => {
  if (typeof value !== 'string') return {ok: false, error: {code: 'required', message: 'Write a message.'}};
  const text = textField(cleanBody(value.slice(0, MAX_BODY * 2)), 1, MAX_BODY);
  return text.ok ? text : {ok: false, error: {code: text.error.code, message: text.error.code === 'too_long' ? `Use at most ${MAX_BODY} characters.` : 'Write a message.'}};
};

const sendBody = validator('json', (value, c) => {
  const v = objectOf(value);
  const errors: Record<string, FieldError> = {};
  const attachmentIds = idList(v?.attachmentIds, CHAT_FILES_PER_MESSAGE);
  if (!attachmentIds) errors.attachmentIds = {code: 'out_of_range', message: `Send up to ${CHAT_FILES_PER_MESSAGE} files at once.`};
  // A message with files may have no text ("" or absent); without files it needs some.
  const withFiles = !!attachmentIds && attachmentIds.length > 0;
  const blank = v?.body === undefined || (typeof v.body === 'string' && cleanBody(v.body).trim() === '');
  const body = withFiles && blank ? ({ok: true, value: ''} as const) : bodyField(v?.body);
  if (!body.ok) errors.body = body.error;
  if (typeof v?.clientId !== 'string' || !CLIENT_ID_RE.test(v.clientId)) errors.clientId = {code: 'invalid', message: 'Missing message key.'};
  let parentId: bigint | null = null;
  if (v?.parentId !== undefined && v.parentId !== null) {
    parentId = messageIdOf(v.parentId) ?? null;
    if (parentId === null) errors.parentId = {code: 'invalid', message: 'Unknown thread.'};
  }
  const mentions = idList(v?.mentions, MAX_MENTIONS);
  if (!mentions) errors.mentions = {code: 'out_of_range', message: `Mention up to ${MAX_MENTIONS} people.`};
  const cardIds = idList(v?.cardIds, MAX_CARD_REFS);
  if (!cardIds) errors.cardIds = {code: 'out_of_range', message: `Link up to ${MAX_CARD_REFS} cards.`};
  let lastSeenSeq: number | null = null;
  if (v?.lastSeenSeq !== undefined && v.lastSeenSeq !== null) {
    if (typeof v.lastSeenSeq !== 'number' || !Number.isSafeInteger(v.lastSeenSeq) || v.lastSeenSeq < 0) errors.lastSeenSeq = {code: 'invalid', message: 'Unknown message.'};
    else lastSeenSeq = v.lastSeenSeq;
  }
  if (Object.keys(errors).length) return invalid(c, errors);
  return {body: (body as {value: string}).value, clientId: v!.clientId as string, parentId, mentions: mentions!, cardIds: cardIds!, attachmentIds: attachmentIds!, lastSeenSeq} satisfies NewMessage;
});

const editBody = validator('json', (value, c) => {
  const v = objectOf(value);
  const body = bodyField(v?.body);
  if (!body.ok) return invalid(c, {body: body.error});
  // Absent = keep what the message has; present (even []) = replace.
  const mentions = optionalIdList(v?.mentions, MAX_MENTIONS);
  if (mentions === null) return invalid(c, {mentions: {code: 'out_of_range', message: `Mention up to ${MAX_MENTIONS} people.`}});
  const cardIds = optionalIdList(v?.cardIds, MAX_CARD_REFS);
  if (cardIds === null) return invalid(c, {cardIds: {code: 'out_of_range', message: `Link up to ${MAX_CARD_REFS} cards.`}});
  return {body: body.value, mentions, cardIds};
});

const emojiBody = validator('json', (value, c) => {
  const v = objectOf(value);
  if (!isEmoji(v?.emoji)) return invalid(c, {emoji: {code: 'invalid', message: 'Choose an emoji.'}});
  return {emoji: v!.emoji as string};
});

const readBody = validator('json', (value, c) => {
  const v = objectOf(value);
  if (typeof v?.seq !== 'number' || !Number.isSafeInteger(v.seq) || v.seq < 0) return invalid(c, {seq: {code: 'invalid', message: 'Unknown message.'}});
  return {seq: v.seq};
});

type NewConversation = {kind: 'channel' | 'group' | 'dm'; name: string | null; userIds: number[]};
const conversationBody = validator('json', (value, c) => {
  const v = objectOf(value);
  const errors: Record<string, FieldError> = {};
  const kind = v?.kind;
  if (kind !== 'channel' && kind !== 'group' && kind !== 'dm') return invalid(c, {kind: {code: 'invalid', message: 'Choose channel, group or direct message.'}});
  let name: string | null = null;
  if (kind !== 'dm') {
    const n = textField(typeof v?.name === 'string' ? v.name.replace(/[\u0000-\u001F\u007F]/g, ' ') : v?.name, 1, 80);
    if (n.ok) name = n.value;
    else errors.name = n.error;
  }
  let userIds: number[] = [];
  if (kind !== 'channel') {
    const ids = idList(v?.userIds, MAX_GROUP);
    if (!ids || ids.length < 1 || (kind === 'dm' && ids.length !== 1)) {
      errors.userIds = {code: 'out_of_range', message: kind === 'dm' ? 'Choose one person.' : `Choose 1 to ${MAX_GROUP} people.`};
    } else userIds = ids;
  }
  if (Object.keys(errors).length) return invalid(c, errors);
  return {kind, name, userIds} satisfies NewConversation;
});

/* ----------------------------------------------------------------- helpers */

type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

/**
 * Of `ids`, the ones who may be mentioned in this conversation: workspace members (and, in a DM or
 * group, its members). ONE query.
 */
async function mentionable(db: PrismaClient, a: Access, ids: number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  if (a.kind === 'dm' || a.kind === 'group') {
    // A member of the conversation who is STILL a member of the workspace.
    const [rows, current] = await Promise.all([
      db.conversationMember.findMany({
        where: {conversationId: a.conversationId, workspaceId: a.workspaceId, userId: {in: ids}},
        select: {userId: true},
        take: MAX_MENTIONS,
      }),
      db.workspaceMember.findMany({where: {workspaceId: a.workspaceId, userId: {in: ids}}, select: {userId: true}, take: MAX_MENTIONS}),
    ]);
    const live = new Set(current.map(r => r.userId));
    return rows.filter(r => live.has(r.userId)).map(r => r.userId);
  }
  const [rows, board] = await Promise.all([
    db.workspaceMember.findMany({where: {workspaceId: a.workspaceId, userId: {in: ids}}, select: {userId: true, role: true}, take: MAX_MENTIONS}),
    a.kind === 'board' && a.boardId
      ? db.board.findFirst({
          where: {id: a.boardId, workspaceId: a.workspaceId},
          select: {visibility: true, inboxOf: true, boardMembers: {where: {userId: {in: ids}}, select: {userId: true}, take: MAX_MENTIONS}},
        })
      : null,
  ]);
  // A personal Inbox is seen by its owner alone (boardAccess() refuses everyone else, owners and admins too).
  if (board && board.inboxOf !== null) return rows.filter(r => r.userId === board.inboxOf).map(r => r.userId);
  // A private board's chat names only people who can see the board (workspace owners/admins and board members), like card mentions.
  if (board && board.visibility === 'private') {
    const seated = new Set(board.boardMembers.map(m => m.userId));
    return rows.filter(r => r.role === 'owner' || r.role === 'admin' || seated.has(r.userId)).map(r => r.userId);
  }
  return rows.map(r => r.userId);
}

/** At most this many people read for one `@all` (the notify helper sends to its own MAX_RECIPIENTS of them). */
const MAX_ALL = 200;

/**
 * Who `@all` names: everyone who can read this conversation (members of a DM or group; the workspace for a channel;
 * for a board chat everyone who can see the board, as `resolveBoardRole` decides). Bounded reads, at most two queries.
 */
async function everyoneHere(db: PrismaClient, a: Access): Promise<number[]> {
  if (a.kind === 'dm' || a.kind === 'group') {
    const rows = await db.conversationMember.findMany({
      where: {conversationId: a.conversationId, workspaceId: a.workspaceId},
      select: {userId: true},
      take: MAX_ALL,
    });
    return rows.map(r => r.userId);
  }
  const [members, board] = await Promise.all([
    db.workspaceMember.findMany({where: {workspaceId: a.workspaceId}, select: {userId: true, role: true}, orderBy: {userId: 'asc'}, take: MAX_ALL}),
    a.kind === 'board' && a.boardId
      ? db.board.findFirst({
          where: {id: a.boardId, workspaceId: a.workspaceId},
          select: {visibility: true, inboxOf: true, boardMembers: {select: {userId: true}, take: MAX_ALL}},
        })
      : null,
  ]);
  if (a.kind === 'channel') return members.map(m => m.userId);
  if (!board) return [];
  // A personal Inbox is seen by its owner only.
  if (board.inboxOf !== null) return [];
  if (board.visibility !== 'private') return members.map(m => m.userId);
  const seated = new Set(board.boardMembers.map(m => m.userId));
  return members.filter(m => m.role === 'owner' || m.role === 'admin' || seated.has(m.userId)).map(m => m.userId);
}

/**
 * `@all` in a new message: a `message_mention` for everyone here but the sender and those already named one by one.
 * Through `notify`, so the per-actor hourly caps hold (no notification storm) and a failure never fails the send.
 */
async function notifyEveryone(db: PrismaClient, a: Access, me: number, named: readonly number[]): Promise<void> {
  try {
    const skip = new Set([me, ...named]);
    const ids = (await everyoneHere(db, a)).filter(id => !skip.has(id));
    if (ids.length === 0) return;
    await notify(db, ids, {workspaceId: a.workspaceId, kind: 'message_mention', actorId: me, boardId: a.boardId, conversationId: a.conversationId});
  } catch (err) {
    console.error(`chat @all: ${(err as Error).message}`);
  }
}

/** What may stand right before an `@`: whitespace or an opening/markup character. */
const MENTION_PREFIX = /[\s(\["'>*_;]/;

/**
 * Of `ids`, the people whose display name (in `names`) stands in the body as `@Name` (at the start or after whitespace or one of
 * ( [ " ' > * _ ;, not followed by a letter or digit; longest names first, so "@Ann Lee" does not also mention Ann).
 */
export function mentionIdsIn(body: string, names: Map<number, string>, ids: number[]): number[] {
  const isWord = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}\p{M}_]/u.test(ch);
  const sorted = ids.filter(id => names.get(id)).sort((x, y) => names.get(y)!.length - names.get(x)!.length);
  let work = body;
  const out: number[] = [];
  for (const id of sorted) {
    const needle = `@${names.get(id)}`;
    let from = 0;
    for (;;) {
      const i = work.indexOf(needle, from);
      if (i < 0) break;
      const after = work[i + needle.length];
      // A closing markdown `_` ends the name; an `_` followed by more letters continues it (`@Ann_x`).
      const continues = after === '_' ? isWord(work[i + needle.length + 1]) : isWord(after);
      if ((i === 0 || MENTION_PREFIX.test(work[i - 1]!)) && !continues) {
        out.push(id);
        work = work.slice(0, i) + '\u0000'.repeat(needle.length) + work.slice(i + needle.length);
        break;
      }
      from = i + 1;
    }
  }
  return out;
}

/** Groups and DMs this person started in this workspace in the last hour (bounded read). */
const CHANNELS_PER_HOUR = 5;
const MEMBER_CHANNELS = 10;

async function startedTooMany(db: PrismaClient, workspaceId: number, userId: number): Promise<boolean> {
  const rows = await db.conversation.findMany({
    where: {workspaceId, kind: {in: ['dm', 'group']}, createdBy: userId, createdAt: {gt: new Date(Date.now() - 3_600_000)}},
    select: {id: true},
    take: CONVERSATIONS_PER_HOUR,
  });
  return rows.length >= CONVERSATIONS_PER_HOUR;
}

/**
 * The board filter of a card the viewer may link: not another person's Inbox, and (unless workspace owner/admin)
 * not a private board without a seat for them. Same rule as `/cards/refs` and search.
 */
export function linkableBoardWhere(userId: number, role: WorkspaceRole) {
  const open = {OR: [{inboxOf: null}, {inboxOf: userId}]};
  if (rankOf(role) >= 3) return open;
  return {AND: [open, {OR: [{visibility: {not: 'private'}}, {inboxOf: userId}, {boardMembers: {some: {userId}}}]}]};
}

/** Of `ids`, the cards of THIS workspace the sender may see (a card id of a private board or another's Inbox is dropped, so ids are no oracle). ONE query. */
async function cardsInWorkspace(db: PrismaClient, a: Pick<Access, 'workspaceId' | 'workspaceRole'>, userId: number, ids: number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const rows = await db.card.findMany({
    where: {workspaceId: a.workspaceId, id: {in: ids}, board: linkableBoardWhere(userId, a.workspaceRole)},
    select: {id: true},
    take: MAX_CARD_REFS,
  });
  return rows.map(r => r.id);
}

/**
 * Joins the conversation (channels and board chats join on first use) and moves my read marker forward, never back.
 * ONE statement: insert my row, or raise its marker only when `seq` is higher (no write otherwise).
 */
async function markRead(db: PrismaClient | Tx, a: Pick<Access, 'conversationId' | 'workspaceId'>, userId: number, seq: number) {
  await db.$executeRaw`
    INSERT INTO conversation_members (conversation_id, user_id, workspace_id, last_read_seq)
    VALUES (${a.conversationId}, ${userId}, ${a.workspaceId}, ${seq})
    ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_seq = EXCLUDED.last_read_seq
    WHERE conversation_members.workspace_id = EXCLUDED.workspace_id AND conversation_members.last_read_seq < EXCLUDED.last_read_seq`;
}

/**
 * Joins the conversation (marker 0 for a new row, an existing one untouched) and returns my row: ONE statement, no
 * write when I already sit in it.
 */
async function joinConversation(db: PrismaClient, conversationId: number, workspaceId: number, userId: number) {
  const rows = await db.$queryRaw<{last_read_seq: bigint; muted_at: Date | null}[]>`
    WITH ins AS (
      INSERT INTO conversation_members (conversation_id, user_id, workspace_id, last_read_seq)
      VALUES (${conversationId}, ${userId}, ${workspaceId}, 0)
      ON CONFLICT (conversation_id, user_id) DO NOTHING
      RETURNING last_read_seq, muted_at
    )
    SELECT last_read_seq, muted_at FROM ins
    UNION ALL
    SELECT last_read_seq, muted_at FROM conversation_members
    WHERE conversation_id = ${conversationId} AND user_id = ${userId} AND workspace_id = ${workspaceId} AND NOT EXISTS (SELECT 1 FROM ins)
    LIMIT 1`;
  const row = rows[0];
  return row ? {lastReadSeq: row.last_read_seq, mutedAt: row.muted_at} : undefined;
}

const conversationShape = (
  r: {id: number; kind: string; name: string | null; boardId: number | null; lastSeq: bigint; dmKey: string | null},
  mine: {lastReadSeq: bigint; mutedAt: Date | null} | undefined,
  names: Map<number, string>,
  me: number
) => {
  let name = r.name;
  let peer: Person | null = null;
  if (r.kind === 'dm' && r.dmKey) {
    // Every DM shape is built with its people's names read (namesOf). A person missing from them deleted their
    // account: `peer: null` (the client says "Deleted user"), never their old id with an empty name (PRIV-10).
    const other = r.dmKey.split(':').map(Number).find(n => n !== me);
    const otherName = other === undefined ? undefined : names.get(other);
    if (other !== undefined && otherName !== undefined) peer = {id: other, name: otherName};
    name = peer?.name || null;
  }
  return {
    id: r.id,
    kind: r.kind,
    name,
    boardId: r.boardId,
    peer,
    lastSeq: Number(r.lastSeq),
    unread: mine ? unreadOf(r.lastSeq, mine.lastReadSeq) : 0,
    joined: Boolean(mine),
    muted: Boolean(mine?.mutedAt),
  };
};

const convCols = {id: true, kind: true, name: true, boardId: true, lastSeq: true, dmKey: true} as const;

type ConvRow = {id: number; kind: string; name: string | null; boardId: number | null; lastSeq: bigint; dmKey: string | null};

/**
 * The board's access and its chat with MY seat in it, side by side (board_id is unique). The chat is dropped unless it
 * belongs to the board's workspace, so it is only ever used once the access check passed.
 */
async function boardChatOf(db: PrismaClient, boardId: number, me: number) {
  const [access, found] = await Promise.all([
    boardAccess(db, boardId, me),
    db.conversation.findFirst({
      where: {boardId, kind: 'board'},
      select: {...convCols, workspaceId: true, members: {where: {userId: me}, select: {lastReadSeq: true, mutedAt: true}, take: 1}},
    }),
  ]);
  if (!access) return [null, null] as const;
  if (!found || found.workspaceId !== access.workspaceId) return [access, null] as const;
  return [access, found] as const;
}

/* ------------------------------------------------------------------ routes */

/**
 * My conversations for the poll: the newest PULSE_CAP by last activity (a new message bumps `updatedAt`).
 * ONE round trip (the poll is the hottest route): my live workspaces, the board-visibility rule and the order are all in
 * one tagged query, so no board list is read per poll. Same rule as `pulseHiddenBoards` + `pulseWhere`: a board chat
 * is dropped for an Inbox board, or a private board without my seat unless I am owner/admin of that workspace.
 */
export async function pulseRows(db: PrismaClient, me: number, cap = PULSE_CAP) {
  const rows = await db.$queryRaw<{id: number; workspace_id: number; last_seq: bigint; edit_rev: bigint; last_read_seq: bigint; muted_at: Date | null}[]>`
    SELECT cv.id, cv.workspace_id, cv.last_seq, cv.edit_rev, cm.last_read_seq, cm.muted_at
    FROM conversation_members cm
    JOIN conversations cv ON cv.id = cm.conversation_id
    JOIN workspace_members wm ON wm.workspace_id = cm.workspace_id AND wm.user_id = ${me}
    JOIN workspaces w ON w.id = wm.workspace_id AND w.archived_at IS NULL
    WHERE cm.user_id = ${me}
      AND cv.archived_at IS NULL
      AND (cv.board_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM boards b
        WHERE b.id = cv.board_id
          AND (b.inbox_of IS NOT NULL
            OR (b.visibility = 'private' AND wm.role NOT IN ('owner', 'admin')
              AND NOT EXISTS (SELECT 1 FROM board_members bm WHERE bm.board_id = b.id AND bm.user_id = ${me})))))
    ORDER BY cv.updated_at DESC, cv.id DESC
    LIMIT ${cap}`;
  return rows.map(r => ({
    lastReadSeq: r.last_read_seq,
    mutedAt: r.muted_at,
    conversation: {id: r.id, workspaceId: r.workspace_id, lastSeq: r.last_seq, editRev: r.edit_rev},
  }));
}

export const chatRoutes = new Hono()
  .use('/chat/*', noStore)
  .use('/conversations/*', noStore)
  .use('/messages/*', noStore)

  /* ---- the poll: one query ------------------------------------------------------------------- */
  .get('/chat/pulse', withViewer, requireAuth, withDb, async c => {
    const rows = await pulseRows(c.var.db, c.var.viewer.id!);
    return c.json({
      items: rows.map(r => ({
        conversationId: r.conversation.id,
        workspaceId: r.conversation.workspaceId,
        lastSeq: Number(r.conversation.lastSeq),
        editRev: Number(r.conversation.editRev),
        lastReadSeq: Number(r.lastReadSeq),
        unread: unreadOf(r.conversation.lastSeq, r.lastReadSeq),
        muted: r.mutedAt !== null,
      })),
    });
  })

  /* ---- conversations ------------------------------------------------------------------------- */
  .get('/workspaces/:id/conversations', withViewer, requireAuth, withDb, requireWorkspaceRole('viewer'), noStore, async c => {
    const me = c.var.viewer.id!;
    const {workspaceId} = c.var;
    const {db} = c.var;
    const [channels, mineRows] = await Promise.all([
      db.conversation.findMany({
        where: {workspaceId, kind: 'channel', archivedAt: null},
        select: {...convCols, members: {where: {userId: me}, select: {lastReadSeq: true, mutedAt: true}, take: 1}},
        orderBy: {id: 'asc'},
        take: LIST_CAP,
      }),
      db.conversationMember.findMany({
        where: {userId: me, workspaceId, conversation: {kind: {in: ['dm', 'group', 'board']}}},
        select: {lastReadSeq: true, mutedAt: true, conversation: {select: convCols}},
        // The most recently active ones, like the pulse: a busy DM is never the one left out (and re-fetched on each poll).
        orderBy: [{conversation: {updatedAt: 'desc'}}, {conversationId: 'desc'}],
        take: LIST_CAP,
      }),
    ]);
    mineRows.sort((a, b) => a.conversation.id - b.conversation.id);
    // Board chats only for boards I can still see: workspace admins see all, others every non-private board or one they sit on.
    const boardIds = mineRows.filter(r => r.conversation.kind === 'board' && r.conversation.boardId).map(r => r.conversation.boardId!);
    // The names of the people in DMs and groups do not depend on which boards are visible (a board chat has no dmKey):
    // both reads in ONE round trip.
    const [seen, names] = await Promise.all([
      boardIds.length
        ? db.board.findMany({
            where: {
              workspaceId,
              id: {in: boardIds},
              inboxOf: null,
              ...(c.var.member.rank >= 3 ? {} : {OR: [{visibility: {not: 'private'}}, {boardMembers: {some: {userId: me}}}]}),
            },
            select: {id: true},
            take: LIST_CAP,
          })
        : Promise.resolve([] as {id: number}[]),
      namesOf(
        db,
        mineRows.flatMap(r => (r.conversation.kind !== 'board' && r.conversation.dmKey ? r.conversation.dmKey.split(':').map(Number) : []))
      ),
    ]);
    const visible = new Set(seen.map(b => b.id));
    const kept = mineRows.filter(r => r.conversation.kind !== 'board' || (r.conversation.boardId && visible.has(r.conversation.boardId)));
    const items = [
      ...channels.map(r => conversationShape(r, r.members[0], names, me)),
      ...kept.map(r => conversationShape(r.conversation, r, names, me)),
    ];
    return c.json({items});
  })

  .post('/workspaces/:id/conversations', conversationBody, withViewer, requireAuth, withDb, requireWorkspaceRole('viewer'), noStore, async c => {
    const me = c.var.viewer.id!;
    const {workspaceId, db, member} = c.var;
    const input = c.req.valid('json');
    // Viewers read and may message people directly, but do not start channels or groups.
    if (input.kind !== 'dm' && member.rank < 2) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    // Read alongside the DM/group checks below (independent reads: one round trip, not three).
    const entitlements = getEntitlements(db, workspaceId);
    entitlements.catch(() => undefined); // awaited on every path that goes on; an early answer must not leave it unhandled
    const readOnly = () => c.json(problem('workspace_read_only', 'This workspace is read-only until its plan limits are fixed.'), 409);

    if (input.kind === 'channel') {
      const isGeneral = input.name!.trim().toLowerCase() === 'general';
      // Independent reads, one round trip: the plan, this member's channels (below) and the workspace's open channels.
      const [ent, mine, existing] = await Promise.all([
        entitlements,
        !isGeneral && member.rank < 3
          ? db.conversation.findMany({
              where: {workspaceId, kind: 'channel', createdBy: me},
              select: {createdAt: true},
              orderBy: {id: 'desc'},
              take: MEMBER_CHANNELS,
            })
          : Promise.resolve(null),
        // Archived channels free their slot.
        db.conversation.findMany({where: {workspaceId, kind: 'channel', archivedAt: null}, select: {id: true, name: true}, take: MAX_CHANNELS}),
      ]);
      if (ent?.readOnly) return readOnly();
      // Only owners and admins archive channels, so the workspace's 50 slots are guarded: a member (not an admin) starts at
      // most CHANNELS_PER_HOUR an hour and MEMBER_CHANNELS in all; one bounded read on (workspace, kind, created_by).
      if (mine) {
        const lastHour = mine.filter(r => r.createdAt.getTime() > Date.now() - 3_600_000).length;
        if (lastHour >= CHANNELS_PER_HOUR) return c.json(problem('conversation_rate_limited', 'You started many channels in the last hour. Try again later.'), 429);
        if (mine.length >= MEMBER_CHANNELS) return c.json(problem('limit_reached', `You can start up to ${MEMBER_CHANNELS} channels here. Ask an admin for more.`), 409);
      }
      if (!isGeneral && existing.length >= MAX_CHANNELS) return c.json(problem('limit_reached', `A workspace can have ${MAX_CHANNELS} channels.`), 409);
      const findGeneral = (client: PrismaClient | Tx) =>
        client.conversation.findFirst({where: {workspaceId, kind: 'channel', archivedAt: null, name: {equals: 'general', mode: 'insensitive'}}, select: convCols, orderBy: {id: 'asc'}});
      const result = await db.$transaction(async tx => {
        if (isGeneral) {
          // #general is made once per workspace: concurrent creators queue on this lock, the second finds the first.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(4001, ${workspaceId}::int)`;
          const there = await findGeneral(tx);
          if (there) return {conv: there, created: false};
          if (existing.length >= MAX_CHANNELS) return null;
        }
        const conv = await tx.conversation.create({data: {workspaceId, kind: 'channel', name: input.name, createdBy: me}, select: convCols});
        await tx.conversationMember.create({data: {conversationId: conv.id, userId: me, workspaceId}, select: {userId: true}});
        return {conv, created: true};
      });
      if (!result) return c.json(problem('limit_reached', `A workspace can have ${MAX_CHANNELS} channels.`), 409);
      if (!result.created) {
        const mine = await db.conversationMember.findUnique({where: {conversationId_userId: {conversationId: result.conv.id, userId: me}}, select: {lastReadSeq: true, mutedAt: true}});
        return c.json({conversation: conversationShape(result.conv, mine ?? undefined, new Map(), me)}, 200);
      }
      const row = result.conv;
      await audit(db, {actorUserId: me, action: 'chat.channel_created', target: ['conversation', row.id], meta: {workspaceId}});
      return c.json({conversation: conversationShape(row, {lastReadSeq: 0n, mutedAt: null}, new Map(), me)}, 201);
    }

    // DM and group: everyone must belong to THIS workspace.
    const others = input.userIds.filter(id => id !== me);
    if (others.length === 0) return invalid(c, {userIds: {code: 'invalid', message: 'Choose someone else.'}});
    const dmKey = input.kind === 'dm' ? dmKeyOf(me, others[0]!) : null;
    const [ent, found, existingDm] = await Promise.all([
      entitlements,
      db.workspaceMember.findMany({where: {workspaceId, userId: {in: others}}, select: {userId: true}, take: MAX_GROUP}),
      dmKey ? db.conversation.findUnique({where: {workspaceId_dmKey: {workspaceId, dmKey}}, select: convCols}) : null,
    ]);
    if (ent?.readOnly) return readOnly();
    if (found.length !== others.length) return invalid(c, {userIds: {code: 'invalid', message: 'Choose people from this workspace.'}});

    if (input.kind === 'dm' && dmKey) {
      const existing = existingDm;
      let row = existing;
      if (!row) {
        if (await startedTooMany(db, workspaceId, me)) return c.json(problem('conversation_rate_limited', 'You started many chats in the last hour. Try again later.'), 429);
        try {
          row = await db.$transaction(async tx => {
            const conv = await tx.conversation.create({data: {workspaceId, kind: 'dm', dmKey, createdBy: me}, select: convCols});
            await tx.conversationMember.createMany({
              data: [me, others[0]!].map(userId => ({conversationId: conv.id, userId, workspaceId})),
            });
            return conv;
          });
        } catch (error) {
          if (!isUnique(error)) throw error;
          row = await db.conversation.findUnique({where: {workspaceId_dmKey: {workspaceId, dmKey}}, select: convCols});
        }
      }
      if (!row) return c.json(problem('internal_error', 'Something went wrong.'), 500);
      if (existing) {
        // Removing someone from the workspace deletes their conversation rows; when they come back, the same DM
        // (same pair, same key) must take them in again, or it answers 404 forever. Both were checked above as
        // members of THIS workspace. A rejoined member starts read up to now, not with the whole history unread.
        await db.conversationMember.createMany({
          data: [me, others[0]!].map(userId => ({conversationId: row!.id, userId, workspaceId, lastReadSeq: row!.lastSeq})),
          skipDuplicates: true,
        });
      }
      // The real read marker (an existing DM has history); a new one has none yet.
      const [names, mine] = await Promise.all([
        namesOf(db, [me, others[0]!]),
        existing
          ? db.conversationMember.findUnique({where: {conversationId_userId: {conversationId: row.id, userId: me}}, select: {lastReadSeq: true, mutedAt: true}})
          : null,
      ]);
      return c.json({conversation: conversationShape(row, mine ?? {lastReadSeq: 0n, mutedAt: null}, names, me)}, existing ? 200 : 201);
    }

    if (await startedTooMany(db, workspaceId, me)) return c.json(problem('conversation_rate_limited', 'You started many chats in the last hour. Try again later.'), 429);
    const row = await db.$transaction(async tx => {
      const conv = await tx.conversation.create({data: {workspaceId, kind: 'group', name: input.name, createdBy: me}, select: convCols});
      await tx.conversationMember.createMany({
        data: [me, ...others].map(userId => ({conversationId: conv.id, userId, workspaceId})),
      });
      return conv;
    });
    return c.json({conversation: conversationShape(row, {lastReadSeq: 0n, mutedAt: null}, new Map(), me)}, 201);
  })

  /**
   * The board's chat as it is: read only, never a write (this GET runs every time a board's Chat tab opens).
   * `conversation` is null before anyone opened it; `joined: false` means POST it to take a seat (unread counts).
   * A guest (a seat on the board, no workspace membership) gets 404: the chat belongs to the workspace.
   */
  .get('/boards/:id/conversation', withViewer, requireAuth, withDb, noStore, async c => {
    const me = c.var.viewer.id!;
    const boardId = idOf(c.req.param('id'));
    if (!boardId) return notFound(c, 'board');
    const [access, found] = await boardChatOf(c.var.db, boardId, me);
    if (!access || access.guest) return notFound(c, 'board');
    const canWrite = access.canWrite && !access.archived;
    if (!found) return c.json({conversation: null, canWrite});
    return c.json({conversation: {...conversationShape(found, found.members[0], new Map(), me), canWrite}});
  })

  /**
   * Opens the board's chat: creates it on first use and joins it (marker 0 when new). Idempotent and cheap: when the
   * chat and my seat already exist (read side by side with the access check) nothing is written.
   */
  .post('/boards/:id/conversation', withViewer, requireAuth, withDb, noStore, async c => {
    const me = c.var.viewer.id!;
    const {db} = c.var;
    const boardId = idOf(c.req.param('id'));
    if (!boardId) return notFound(c, 'board');
    const [access, found] = await boardChatOf(db, boardId, me);
    if (!access || access.guest) return notFound(c, 'board');
    const canWrite = access.canWrite && !access.archived;
    if (found && found.members[0]) return c.json({conversation: {...conversationShape(found, found.members[0], new Map(), me), canWrite}});
    let conv: ConvRow | null = found;
    if (!conv) {
      try {
        conv = await db.conversation.create({data: {workspaceId: access.workspaceId, boardId, kind: 'board', createdBy: me}, select: convCols});
      } catch (error) {
        if (!isUnique(error)) throw error;
        conv = await db.conversation.findFirst({where: {boardId, workspaceId: access.workspaceId, kind: 'board'}, select: convCols});
      }
    }
    if (!conv) return c.json(problem('internal_error', 'Something went wrong.'), 500);
    // I join it (marker 0 when new; an existing row is left as it is) and my row comes back in the same statement.
    const mine = await joinConversation(db, conv.id, access.workspaceId, me);
    return c.json({conversation: {...conversationShape(conv, mine, new Map(), me), canWrite}}, found ? 200 : 201);
  })

  /* ---- messages ------------------------------------------------------------------------------ */
  .get('/conversations/:id/messages', listQuery, withViewer, requireAuth, withDb, requireConversation('read'), noStore, async c => {
    const a = c.var.access;
    const q = c.req.valid('query');
    const limit = Math.min(Math.max(seqOf(q.limit) ?? PAGE, 1), PAGE);
    const before = seqOf(q.before);
    const after = seqOf(q.after);
    const parent = q.parent ? messageIdOf(q.parent) : undefined;
    if (q.parent && !parent) return invalid(c, {parent: {code: 'invalid', message: 'Unknown thread.'}});

    // Top level (parentId null) or ONE thread; keyset on seq (index conversation_id, seq).
    const where = {
      conversationId: a.conversationId,
      workspaceId: a.workspaceId,
      parentId: parent ?? null,
      ...(after !== undefined ? {seq: {gt: BigInt(after)}} : before !== undefined ? {seq: {lt: BigInt(before)}} : {}),
    };
    const polling = after !== undefined;
    const rows = await c.var.db.message.findMany({
      where,
      select: messageCols,
      orderBy: {seq: polling ? 'asc' : 'desc'},
      take: limit + 1,
    });
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    if (!polling) page.reverse();
    const {items} = await shapeMessages(c.var.db, page, a, c.var.viewer.id!);
    return c.json({
      items,
      // Older pages: pass `nextBefore` as `before`. Polling: pass the last item's `seq` as `after`; `more` = fetch again now.
      nextBefore: !polling && more ? items[0]!.seq : null,
      more: polling ? more : false,
      lastSeq: a.lastSeq,
      editRev: a.editRev,
      lastReadSeq: a.lastReadSeq,
      canWrite: a.canWrite,
      canModerate: a.canModerate,
      archived: a.archived,
    });
  })

  .post('/conversations/:id/messages', sendBody, withViewer, requireAuth, withDb, requireConversation('send'), noStore, async c => {
    const me = c.var.viewer.id!;
    const {db, access: a} = c.var;
    const input = c.req.valid('json');

    const find = () =>
      db.message.findUnique({
        where: {conversationId_clientId: {conversationId: a.conversationId, clientId: input.clientId}},
        select: {...messageCols},
      });
    const replay = async (row: MessageRow | null) => {
      if (!row) return null;
      if (row.senderId !== me) return c.json(problem('conflict', 'That message key is taken.'), 409);
      const {items} = await shapeMessages(db, [row], a, me);
      return c.json({message: items[0]}, 200);
    };
    // Independent reads in ONE round trip: the plan's read-only state, replay lookup, rate limit (bounded read of
    // messages(sender_id, created_at): the early answer; the exact check is in the write), the reply target, who may be
    // named (and their names), the card refs and the `#number` card refs of the text (they depend only on the body).
    const now = Date.now();
    const [ent, found, lastMinute, lastHour, parent, allowed, cardIds, names, numberRefs, files] = await Promise.all([
      getEntitlements(db, a.workspaceId),
      find(),
      db.message.findMany({where: {senderId: me, createdAt: {gt: new Date(now - 60_000)}}, select: {id: true}, take: SEND_PER_MINUTE}),
      db.message.findMany({where: {senderId: me, createdAt: {gt: new Date(now - 3_600_000)}}, select: {id: true}, take: SEND_PER_HOUR}),
      // A reply goes to a top-level, live message of THIS conversation.
      input.parentId !== null
        ? db.message.findFirst({
            where: {id: input.parentId, conversationId: a.conversationId, workspaceId: a.workspaceId, parentId: null, deletedAt: null},
            select: {id: true},
          })
        : null,
      mentionable(db, a, input.mentions),
      cardsInWorkspace(db, a, me, input.cardIds),
      // The sender's own name rides along: the new message needs no second names/reactions read.
      namesOf(db, [me, ...input.mentions]),
      cardNumberRefs(db, a, me, [{bodyMd: input.body, deletedAt: null as Date | null} as MessageRow]),
      // The files: mine, confirmed, not sent yet, of THIS workspace. Never trust the ids alone.
      input.attachmentIds.length
        ? db.attachment.findMany({
            where: {id: {in: input.attachmentIds}, uploadedBy: me, workspaceId: a.workspaceId, ready: true, cardId: null, messageId: null, fileId: {not: null}},
            select: {id: true, name: true, contentType: true, size: true},
            orderBy: {id: 'asc'},
            take: CHAT_FILES_PER_MESSAGE,
          })
        : Promise.resolve([] as ChatFileRow[]),
    ]);
    // A read-only workspace (plan limits) refuses the send, a retried one included, before anything is written.
    const blocked = readOnlyAnswer(c, ent);
    if (blocked) return blocked;
    // Retried send: the same message comes back, nothing is written twice.
    const already = await replay(found);
    if (already) return already;
    // SEND_PER_MINUTE already sent in the last minute (or SEND_PER_HOUR in the hour): this one would be one too many.
    const sendingTooFast = (minuteFull: boolean) => {
      c.header('Retry-After', minuteFull ? '30' : '300');
      return c.json(problem('rate_limited', 'You are sending too fast. Wait a moment and try again.'), 429);
    };
    if (lastMinute.length >= SEND_PER_MINUTE || lastHour.length >= SEND_PER_HOUR) return sendingTooFast(lastMinute.length >= SEND_PER_MINUTE);
    if (input.parentId !== null && !parent) return notFound(c, 'message');
    if (files.length !== input.attachmentIds.length) {
      return invalid(c, {attachmentIds: {code: 'invalid', message: 'A file is still uploading or was removed. Wait for it, or remove it and try again.'}});
    }
    // Never trust the ids alone: only people really named as `@Name` in the text.
    const mentions = mentionIdsIn(input.body, names, allowed);

    try {
      // ONE atomic statement (its own transaction): the conversation's seq increment hands out the next seq
      // (concurrent senders queue on the row lock, and it bumps updated_at for the poll's order), then the message,
      // its mentions and card refs, the parent's reply count, and my read marker. A duplicate client id fails it as a
      // whole (nothing written, the seq not spent), exactly like the rolled-back transaction it replaces.
      // Read marker: only what the sender has seen, up to their known seq (or the marker they had), plus this message
      // when nothing unseen sits before it. Messages from others in between stay unread.
      const lastSeen = input.lastSeenSeq ?? a.lastReadSeq;
      const mentionRows = mentions.length
        ? Prisma.sql`, mm AS (INSERT INTO message_mentions (message_id, user_id) SELECT m.id, u FROM m, unnest(${mentions}::int[]) AS u)`
        : Prisma.empty;
      const refRows = cardIds.length
        ? Prisma.sql`, cr AS (INSERT INTO message_card_refs (message_id, card_id) SELECT m.id, x FROM m, unnest(${cardIds}::int[]) AS x)`
        : Prisma.empty;
      // The files join the message in the same statement, still only while they are mine and unsent (a second send
      // with the same files, racing this one, links them once).
      const fileIds = files.map(f => f.id);
      const fileRows = fileIds.length
        ? Prisma.sql`, fl AS (UPDATE attachments SET message_id = m.id FROM m
            WHERE attachments.id = ANY(${fileIds}::int[]) AND attachments.uploaded_by = ${me} AND attachments.workspace_id = ${a.workspaceId}
              AND attachments.ready AND attachments.card_id IS NULL AND attachments.message_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM boards b WHERE b.bg_file_id = attachments.file_id)
            RETURNING attachments.id)`
        : Prisma.empty;
      // Which files THIS send linked (a racing send with the same files may have taken some): the answer lists only those.
      const linkedCol = fileIds.length ? Prisma.sql`, ARRAY(SELECT id FROM fl)::int[] AS linked` : Prisma.sql`, ARRAY[]::int[] AS linked`;
      const replyRow =
        input.parentId !== null
          ? Prisma.sql`, rp AS (UPDATE messages SET reply_count = reply_count + 1
              WHERE id = ${input.parentId} AND conversation_id = ${a.conversationId} AND workspace_id = ${a.workspaceId}
                AND EXISTS (SELECT 1 FROM m))`
          : Prisma.empty;
      // The rate limit holds under a parallel burst (API-3 / DATA-3): a transaction-scoped lock per sender makes one
      // person's sends take turns, and the statement after it counts their messages (it sees every send that went
      // before) and writes nothing when the minute or the hour is full. Other people's sends never wait on it.
      const [, rows] = await db.$transaction([
        db.$executeRaw`SELECT pg_advisory_xact_lock(${SEND_LOCK}::int, ${me}::int)`,
        db.$queryRaw<{id: bigint | null; seq: bigint | null; created_at: Date | null; linked: number[] | null; minute: number; hour: number}[]>`
        WITH lim AS (
          SELECT
            (SELECT count(*) FROM (SELECT 1 FROM messages WHERE sender_id = ${me} AND created_at > now() - interval '1 minute' LIMIT ${SEND_PER_MINUTE}) x)::int AS minute,
            (SELECT count(*) FROM (SELECT 1 FROM messages WHERE sender_id = ${me} AND created_at > now() - interval '1 hour' LIMIT ${SEND_PER_HOUR}) y)::int AS hour
        ), s AS (
          UPDATE conversations SET last_seq = last_seq + 1, updated_at = CURRENT_TIMESTAMP${input.parentId !== null ? Prisma.sql`, edit_rev = edit_rev + 1` : Prisma.empty}
          WHERE id = ${a.conversationId} AND workspace_id = ${a.workspaceId}
            AND (SELECT minute < ${SEND_PER_MINUTE} AND hour < ${SEND_PER_HOUR} FROM lim)
          RETURNING last_seq
        ), m AS (
          INSERT INTO messages (conversation_id, workspace_id, seq, sender_id, body_md, parent_id, client_id, kind)
          SELECT ${a.conversationId}, ${a.workspaceId}, s.last_seq, ${me}, ${input.body}, ${input.parentId}::bigint, ${input.clientId}, 'user'
          FROM s
          RETURNING id, seq, created_at
        )${mentionRows}${refRows}${fileRows}${replyRow}, rd AS (
          INSERT INTO conversation_members (conversation_id, user_id, workspace_id, last_read_seq)
          SELECT ${a.conversationId}, ${me}, ${a.workspaceId},
                 CASE WHEN LEAST(${lastSeen}::bigint, m.seq - 1) >= m.seq - 1 THEN m.seq ELSE GREATEST(LEAST(${lastSeen}::bigint, m.seq - 1), 0) END
          FROM m
          ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_seq = EXCLUDED.last_read_seq
          WHERE conversation_members.workspace_id = EXCLUDED.workspace_id AND conversation_members.last_read_seq < EXCLUDED.last_read_seq
        )
        SELECT m.id, m.seq, m.created_at${linkedCol}, lim.minute, lim.hour FROM lim LEFT JOIN m ON true`,
      ]);
      const out = rows[0];
      if (out && (out.minute >= SEND_PER_MINUTE || out.hour >= SEND_PER_HOUR)) return sendingTooFast(out.minute >= SEND_PER_MINUTE);
      if (!out || out.id === null || out.seq === null || out.created_at === null) return notFound(c, 'conversation');
      const made = {id: out.id, seq: out.seq, created_at: out.created_at, linked: out.linked ?? []};
      noteConversationChanged(a.conversationId, a.workspaceId, me); // PERF-1: the members' chats hear it after the answer
      const linked = new Set(made.linked);
      const row: MessageRow = {
        id: made.id,
        seq: made.seq,
        senderId: me,
        bodyMd: input.body,
        parentId: input.parentId,
        kind: 'user',
        editedAt: null,
        deletedAt: null,
        pinnedAt: null,
        replyCount: 0,
        createdAt: made.created_at,
        mentions: mentions.map(userId => ({userId})),
        cardRefs: cardIds.map(cardId => ({cardId})),
        attachments: files.filter(f => linked.has(f.id)),
      };
      // Mentions go through notify() AFTER the commit, so its per-sender cap (20 an hour from one person) stops
      // mention spam. Muted members still get the mention; they asked to silence the chat, not people who name them.
      // They run after the answer: the sender is not kept waiting for them.
      const named = mentions.filter(id => id !== me);
      const everyone = mentionsAll(input.body);
      if (named.length || everyone) {
        await notifyAfterResponse(c, db, 'chat mentions', async () => {
          if (everyone) await notifyEveryone(db, a, me, mentions);
          return [{userIds: named, input: {kind: 'message_mention', workspaceId: a.workspaceId, actorId: me, boardId: a.boardId, conversationId: a.conversationId}}];
        });
      }
      // A brand-new message has no reactions, and its names (sender, mentions) were read above: shape it directly.
      return c.json({message: messageShape(row, names, [], a.conversationId, numberRefs)}, 201);
    } catch (error) {
      if (!isUnique(error)) throw error;
      // Two sends with the same key arrived together: the other one wrote it.
      const winner = await replay(await find());
      if (winner) return winner;
      throw error;
    }
  })

  .post('/conversations/:id/read', readBody, withViewer, requireAuth, withDb, requireConversation('read', LIMIT_READ), noStore, async c => {
    const a = c.var.access;
    // Never past the last message that exists.
    const seq = Math.min(c.req.valid('json').seq, a.lastSeq);
    // Over the soft limit: nothing written and no 429 (it would freeze every write button); the marker is unchanged.
    if (c.var.limit?.limited) return c.json({lastReadSeq: a.lastReadSeq, unread: unreadOf(a.lastSeq, a.lastReadSeq)});
    await afterResponse(c, 'chat limiter', () => c.var.limit?.record() ?? Promise.resolve());
    await markRead(c.var.db, a, c.var.viewer.id!, seq);
    return c.json({lastReadSeq: Math.max(seq, a.lastReadSeq), unread: unreadOf(a.lastSeq, Math.max(seq, a.lastReadSeq))});
  })

  .put('/conversations/:id/mute', withViewer, requireAuth, withDb, requireConversation('read', LIMIT_MUTE), noStore, async c => {
    const a = c.var.access;
    if (c.var.limit?.limited) return tooFast(c);
    await afterResponse(c, 'chat limiter', () => c.var.limit?.record() ?? Promise.resolve());
    // Joins (marker 0 when new) and mutes in ONE statement.
    await c.var.db.$executeRaw`
      INSERT INTO conversation_members (conversation_id, user_id, workspace_id, last_read_seq, muted_at)
      VALUES (${a.conversationId}, ${c.var.viewer.id!}, ${a.workspaceId}, 0, CURRENT_TIMESTAMP)
      ON CONFLICT (conversation_id, user_id) DO UPDATE SET muted_at = EXCLUDED.muted_at
      WHERE conversation_members.workspace_id = EXCLUDED.workspace_id`;
    return c.json({muted: true});
  })

  .delete('/conversations/:id/mute', withViewer, requireAuth, withDb, requireConversation('read', LIMIT_MUTE), noStore, async c => {
    const a = c.var.access;
    if (c.var.limit?.limited) return tooFast(c);
    await afterResponse(c, 'chat limiter', () => c.var.limit?.record() ?? Promise.resolve());
    await c.var.db.conversationMember.updateMany({
      where: {conversationId: a.conversationId, workspaceId: a.workspaceId, userId: c.var.viewer.id!},
      data: {mutedAt: null},
    });
    return c.json({muted: false});
  })

  /**
   * Archive (PUT) or restore (DELETE) a CHANNEL: workspace owners and admins only (the workspace role, the same rank
   * `canModerate` uses for channels). An archived channel leaves the list and the pulse and is read-only for everyone;
   * its history stays. DMs, groups and board chats are not archived here (404: there is no such channel). Restoring
   * respects the workspace's channel cap. One conditional write each, so a repeat changes nothing.
   */
  .put('/conversations/:id/archive', withViewer, requireAuth, withDb, requireConversation('read'), noStore, async c => {
    const a = c.var.access;
    if (rankOf(a.workspaceRole) < 3) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    if (a.kind !== 'channel') return notFound(c, 'conversation');
    const {count} = await c.var.db.conversation.updateMany({
      where: {id: a.conversationId, workspaceId: a.workspaceId, kind: 'channel', archivedAt: null},
      data: {archivedAt: new Date()},
    });
    if (count) await audit(c.var.db, {actorUserId: c.var.viewer.id!, action: 'chat.channel_archived', target: ['conversation', a.conversationId], meta: {workspaceId: a.workspaceId}});
    return c.json({archived: true});
  })

  .delete('/conversations/:id/archive', withViewer, requireAuth, withDb, requireConversation('read'), noStore, async c => {
    const a = c.var.access;
    if (rankOf(a.workspaceRole) < 3) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    if (a.kind !== 'channel') return notFound(c, 'conversation');
    if (!a.archived) return c.json({archived: false});
    const {db} = c.var;
    const [ent, live] = await Promise.all([
      getEntitlements(db, a.workspaceId),
      db.conversation.findMany({where: {workspaceId: a.workspaceId, kind: 'channel', archivedAt: null}, select: {id: true}, take: MAX_CHANNELS}),
    ]);
    const blocked = readOnlyAnswer(c, ent);
    if (blocked) return blocked;
    if (live.length >= MAX_CHANNELS) return c.json(problem('limit_reached', `A workspace can have ${MAX_CHANNELS} channels.`), 409);
    const {count} = await db.conversation.updateMany({
      where: {id: a.conversationId, workspaceId: a.workspaceId, kind: 'channel', archivedAt: {not: null}},
      data: {archivedAt: null},
    });
    if (count) await audit(db, {actorUserId: c.var.viewer.id!, action: 'chat.channel_restored', target: ['conversation', a.conversationId], meta: {workspaceId: a.workspaceId}});
    return c.json({archived: false});
  })

  /** Who is in this conversation. DMs and groups list their people (name and workspace role, never emails, current workspace members only);
   * a channel is the whole workspace and a board chat everyone with the board, so those answer with their scope and no list.
   * ONE query after the access check: conversation_members joined to the workspace membership (current members only) and the names. */
  .get('/conversations/:id/members', withViewer, requireAuth, withDb, requireConversation('read'), noStore, async c => {
    const a = c.var.access;
    if (a.kind !== 'dm' && a.kind !== 'group') return c.json({scope: a.kind === 'board' ? 'board' : 'workspace', items: []});
    const rows = await c.var.db.$queryRaw<{id: number; name: string; role: string}[]>`
      SELECT u.id, u.name, wm.role
      FROM conversation_members cm
      JOIN workspace_members wm ON wm.workspace_id = cm.workspace_id AND wm.user_id = cm.user_id
      JOIN users u ON u.id = cm.user_id
      WHERE cm.conversation_id = ${a.conversationId} AND cm.workspace_id = ${a.workspaceId}
      ORDER BY u.name ASC, u.id ASC
      LIMIT ${MAX_GROUP + 1}`;
    const items = rows.map(r => ({id: r.id, name: r.name, role: r.role})).sort((x, y) => x.name.localeCompare(y.name));
    return c.json({scope: 'members', items});
  })

  /**
   * The chat's directory of the workspace: id, name and workspace role of up to CHAT_PEOPLE_CAP members, ONE query, never
   * an email. Mentions in the composer and the role badges next to senders read it. Workspace members only
   * (`requireWorkspaceRole`): a guest with a seat on one board gets 404. Mention names in messages come with the
   * messages themselves, so a workspace past the cap still shows every mention.
   */
  .get('/workspaces/:id/chat-people', withViewer, requireAuth, withDb, requireWorkspaceRole('viewer'), noStore, async c => {
    const rows = await c.var.db.$queryRaw<{id: number; name: string; role: string}[]>`
      SELECT u.id, u.name, m.role
      FROM workspace_members m
      JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = ${c.var.workspaceId}
      ORDER BY u.name ASC, u.id ASC
      LIMIT ${CHAT_PEOPLE_CAP + 1}`;
    const me = c.var.viewer.id;
    return c.json({
      items: rows.slice(0, CHAT_PEOPLE_CAP).map(r => ({userId: r.id, name: r.name, role: r.role, isMe: r.id === me})),
      truncated: rows.length > CHAT_PEOPLE_CAP,
    });
  })

  /* ---- one message: edit, delete, react, pin ---------------------------------------------------- */
  .patch('/messages/:id', editBody, withViewer, requireAuth, withDb, noStore, async c => {
    const me = c.var.viewer.id!;
    const {db} = c.var;
    const found = await ownMessage(c, me, true, LIMIT_EDIT);
    if (found instanceof Response) return found;
    const {a, row, ent} = found;
    if (!a.canWrite) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    const blocked = readOnlyAnswer(c, ent);
    if (blocked) return blocked;
    const input = c.req.valid('json');
    // Absent = unchanged; present = replaced (mentions only those really named in the new text).
    // The names are read alongside who may be mentioned (one round trip, as the send route does).
    const [allowed, names, cardIds] = await Promise.all([
      input.mentions === undefined ? undefined : mentionable(db, a, input.mentions),
      input.mentions === undefined ? undefined : namesOf(db, input.mentions),
      input.cardIds === undefined ? undefined : cardsInWorkspace(db, a, me, input.cardIds),
    ]);
    const mentions = allowed === undefined ? undefined : mentionIdsIn(input.body, names ?? new Map(), allowed);
    // ONE atomic statement (its own transaction), like the send: the text changes only while the message is still mine,
    // live and a user message, and the rest happens only when it did (`m` is empty otherwise). Mentions and card refs
    // are replaced by their DIFFERENCE: rows no longer named go, new ones are added (the primary keys skip those already
    // there). The two sets never share a row, so the order Postgres runs them in cannot matter. The mentions it really
    // added are the people newly named. The conversation's edit counter moves.
    const mentionRows =
      mentions !== undefined
        ? Prisma.sql`, dm AS (
            DELETE FROM message_mentions WHERE message_id IN (SELECT id FROM m) AND user_id <> ALL(${mentions}::int[])
          ), im AS (
            INSERT INTO message_mentions (message_id, user_id) SELECT m.id, u FROM m, unnest(${mentions}::int[]) AS u
            ON CONFLICT DO NOTHING RETURNING user_id
          )`
        : Prisma.empty;
    const refRows =
      cardIds !== undefined
        ? Prisma.sql`, dc AS (
            DELETE FROM message_card_refs WHERE message_id IN (SELECT id FROM m) AND card_id <> ALL(${cardIds}::int[])
          ), ic AS (
            INSERT INTO message_card_refs (message_id, card_id) SELECT m.id, x FROM m, unnest(${cardIds}::int[]) AS x
            ON CONFLICT DO NOTHING
          )`
        : Prisma.empty;
    const addedCol = mentions !== undefined ? Prisma.sql`ARRAY(SELECT user_id FROM im)` : Prisma.sql`ARRAY[]::int[]`;
    const [done] = await db.$queryRaw<{edited: boolean; added: number[]}[]>`
      WITH m AS (
        UPDATE messages SET body_md = ${input.body}, edited_at = CURRENT_TIMESTAMP
        WHERE id = ${row.id} AND conversation_id = ${a.conversationId} AND workspace_id = ${a.workspaceId}
          AND sender_id = ${me} AND deleted_at IS NULL AND kind = 'user'
        RETURNING id
      )${mentionRows}${refRows}, er AS (
        UPDATE conversations SET edit_rev = edit_rev + 1
        WHERE id = ${a.conversationId} AND workspace_id = ${a.workspaceId} AND EXISTS (SELECT 1 FROM m)
      )
      SELECT EXISTS (SELECT 1 FROM m) AS edited, ${addedCol} AS added`;
    if (!done?.edited) return notFound(c, 'message');
    noteConversationChanged(a.conversationId, a.workspaceId); // PERF-1 (live.ts)
    const message = await db.message.findFirst({where: {id: row.id, conversationId: a.conversationId}, select: messageCols});
    if (!message) return notFound(c, 'message');
    // Someone named only by the edit is told, as by a new message (the per-sender cap holds); those named before are not
    // told again. Never the sender.
    const added = done.added.filter(id => id !== me);
    if (added.length) {
      await notifyAfterResponse(c, db, 'chat mentions', () => [
        {userIds: added, input: {kind: 'message_mention', workspaceId: a.workspaceId, actorId: me, boardId: a.boardId, conversationId: a.conversationId}},
      ]);
    }
    const {items} = await shapeMessages(db, [message], a, me);
    return c.json({message: items[0]});
  })

  .delete('/messages/:id', withViewer, requireAuth, withDb, noStore, async c => {
    const me = c.var.viewer.id!;
    const {db} = c.var;
    const found = await ownMessage(c, me, false, LIMIT_EDIT);
    if (found instanceof Response) return found;
    const {a, row, ent} = found;
    const own = row.senderId === me;
    if (row.kind === 'system') return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    if (!own && !a.canModerate) return notFound(c, 'message');
    // An archived channel, or an archived board's chat, is read-only: not even its authors change it.
    if (a.archived) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    // Deleting your OWN message always works (it heals a read-only workspace); a moderator's delete does not.
    if (!own) {
      const blocked = readOnlyAnswer(c, ent);
      if (blocked) return blocked;
    }
    // ONE atomic statement (its own transaction), like the send: the message is blanked only while it is not deleted
    // yet, and everything else happens only when it was (`m` is empty for a second delete, so nothing runs twice):
    // its mentions, card refs and reactions go; its files go too (the triggers give the bytes back and queue the stored
    // files for deletion); the conversation's edit counter moves; a deleted reply leaves its thread's count honest.
    // The parent's row is another row of `messages` than `m`'s, so the two updates never touch the same row.
    noteConversationChanged(a.conversationId, a.workspaceId); // PERF-1 (live.ts): a repeat delete only costs a spare hint
    await db.$executeRaw`
      WITH m AS (
        UPDATE messages SET body_md = '', deleted_at = CURRENT_TIMESTAMP, pinned_at = NULL
        WHERE id = ${row.id} AND conversation_id = ${a.conversationId} AND workspace_id = ${a.workspaceId} AND deleted_at IS NULL
        RETURNING id, parent_id
      ), dm AS (
        DELETE FROM message_mentions WHERE message_id IN (SELECT id FROM m)
      ), dc AS (
        DELETE FROM message_card_refs WHERE message_id IN (SELECT id FROM m)
      ), dr AS (
        DELETE FROM message_reactions WHERE message_id IN (SELECT id FROM m)
      ), da AS (
        DELETE FROM attachments WHERE message_id IN (SELECT id FROM m) AND workspace_id = ${a.workspaceId}
      ), er AS (
        UPDATE conversations SET edit_rev = edit_rev + 1
        WHERE id = ${a.conversationId} AND workspace_id = ${a.workspaceId} AND EXISTS (SELECT 1 FROM m)
      )
      UPDATE messages SET reply_count = reply_count - 1
      WHERE id = (SELECT parent_id FROM m) AND conversation_id = ${a.conversationId} AND workspace_id = ${a.workspaceId}
        AND reply_count > 0`;
    if (!own) {
      await audit(db, {
        actorUserId: me,
        action: 'chat.message_deleted',
        target: ['message', String(row.id)],
        meta: {workspaceId: a.workspaceId, conversationId: a.conversationId, senderId: row.senderId},
      });
    }
    return c.json({ok: true});
  })

  .put('/messages/:id/reactions', emojiBody, withViewer, requireAuth, withDb, noStore, async c => {
    const me = c.var.viewer.id!;
    const {db} = c.var;
    // The emoji other people put on it are read with the access check: mine is replaced, so it never counts.
    const found = await ownMessage(c, me, false, LIMIT_REACT, id =>
      db.messageReaction.findMany({where: {messageId: id, userId: {not: me}}, select: {emoji: true}, distinct: ['emoji'], take: MAX_EMOJI_PER_MESSAGE + 1})
    );
    if (found instanceof Response) return found;
    const {a, row, ent, extra: others} = found;
    if (!a.canWrite || row.deletedAt) return row.deletedAt ? notFound(c, 'message') : c.json(problem('forbidden', 'You do not have access to this.'), 403);
    const blocked = readOnlyAnswer(c, ent);
    if (blocked) return blocked;
    const {emoji} = c.req.valid('json');
    // After this, the message holds the others' emoji plus mine: switching mine never counts against the cap.
    if (others.length >= MAX_EMOJI_PER_MESSAGE && !others.some(k => k.emoji === emoji)) {
      return c.json(problem('limit_reached', 'That message has enough different reactions.'), 409);
    }
    // One reaction per person per message: another emoji replaces mine. The (message_id, user_id) key holds the rule
    // under concurrent requests (the losing insert is skipped), so a person never ends up with two.
    await db.$transaction([
      db.messageReaction.deleteMany({where: {messageId: row.id, userId: me, emoji: {not: emoji}}}),
      db.messageReaction.createMany({data: [{messageId: row.id, userId: me, emoji}], skipDuplicates: true}),
    ]);
    // Telling the others and reading the answer are independent: one round trip.
    const [, byMessage] = await Promise.all([bumpEditRev(db, a), reactionsFor(db, [row.id], me)]);
    return c.json({reactions: byMessage.get(String(row.id)) ?? []});
  })

  .delete('/messages/:id/reactions', emojiBody, withViewer, requireAuth, withDb, noStore, async c => {
    const me = c.var.viewer.id!;
    const {db} = c.var;
    const found = await ownMessage(c, me, false, LIMIT_REACT);
    if (found instanceof Response) return found;
    const {a, row, ent} = found;
    if (!a.canWrite) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    const blocked = readOnlyAnswer(c, ent);
    if (blocked) return blocked;
    const {count} = await db.messageReaction.deleteMany({where: {messageId: row.id, userId: me, emoji: c.req.valid('json').emoji}});
    const [, byMessage] = await Promise.all([count ? bumpEditRev(db, a) : null, reactionsFor(db, [row.id], me)]);
    return c.json({reactions: byMessage.get(String(row.id)) ?? []});
  })

  .put('/messages/:id/pin', withViewer, requireAuth, withDb, noStore, pin(true))
  .delete('/messages/:id/pin', withViewer, requireAuth, withDb, noStore, pin(false));

type OwnRow = {id: bigint; senderId: number | null; parentId: bigint | null; deletedAt: Date | null; kind: string};

/**
 * Loads the message AND proves the visitor reaches its conversation; 404 otherwise. `ownOnly` = only the sender's.
 * After the message read, ONE parallel stage: the access check, the plan (read-only state), the soft limit and the
 * route's own `extra` read (by message id). Over the limit: 429 (the hit is counted after the answer).
 */
async function ownMessage<X = undefined>(
  c: WithExecutionCtx & {req: {param: (n: string) => string}; var: {db: PrismaClient}; json: (b: unknown, s: 404 | 429) => Response; header: (k: string, v: string) => void},
  me: number,
  ownOnly: boolean,
  limit: ChatLimit,
  extra?: (id: bigint) => Promise<X>
): Promise<Response | {a: Access; row: OwnRow; ent: Awaited<ReturnType<typeof getEntitlements>>; extra: X}> {
  const id = messageIdOf(c.req.param('id'));
  if (!id) return notFound(c, 'message');
  const {db} = c.var;
  const row = await db.message.findFirst({
    // Workspace membership is enforced right after, by conversationAccess.
    where: {id, ...(ownOnly ? {senderId: me} : {})},
    select: {id: true, senderId: true, parentId: true, deletedAt: true, kind: true, conversationId: true, workspaceId: true},
  });
  if (!row) return notFound(c, 'message');
  const [a, ent, soft, more] = await Promise.all([
    conversationAccess(db, row.conversationId, me),
    getEntitlements(db, row.workspaceId),
    limit.exact ? null : softCheck(me, limit.name, limit.max, 60),
    extra ? extra(row.id) : (undefined as X),
  ]);
  if (!a || a.workspaceId !== row.workspaceId) return notFound(c, 'message');
  if (ownOnly && row.deletedAt) return notFound(c, 'message');
  // An exact limit is counted only once the message proved reachable (a stranger's probe counts nothing).
  const gate = soft ?? (await limitGate(db, me, limit));
  if (gate.limited) return tooFast(c);
  await afterResponse(c, 'chat limiter', gate.record);
  return {a, row, ent, extra: more};
}

type PinContext = Context<{Variables: {viewer: {id: number | null}; db: PrismaClient}}, '/messages/:id/pin'>;

function pin(on: boolean) {
  return async (c: PinContext) => {
    const me = c.var.viewer.id!;
    const found = await ownMessage(c, me, false, LIMIT_PIN);
    if (found instanceof Response) return found;
    const {a, row, ent} = found;
    // Moderators in channels and board chats; any participant in a DM or group.
    const may = a.kind === 'dm' || a.kind === 'group' ? a.canWrite : a.canModerate;
    if (!may) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    const blocked = readOnlyAnswer(c, ent);
    if (blocked) return blocked;
    const {count} = await c.var.db.message.updateMany({
      where: {id: row.id, conversationId: a.conversationId, workspaceId: a.workspaceId, deletedAt: null},
      data: {pinnedAt: on ? new Date() : null},
    });
    if (count) await bumpEditRev(c.var.db, a);
    return count ? c.json({pinned: on}) : notFound(c, 'message');
  };
}
