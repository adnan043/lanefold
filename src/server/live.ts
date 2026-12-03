import {AsyncLocalStorage} from 'node:async_hooks';

import {createMiddleware} from 'hono/factory';

import type {PrismaClient} from '../generated/prisma/client';
import {getDb} from '../platform/db';
import {publishBatch, type RealtimeEvent} from '../platform/realtime';
import {
  adminChatChannel,
  type BoardEvent,
  boardChannel,
  type ChatEvent,
  LIVE_EVENTS,
  userChannel,
  workspaceChatChannel,
} from '../lib/live-channels';

/**
 * PERF-1: live updates through the platform's realtime (docs/agent/realtime.md) instead of every open tab polling.
 *
 * Writes NOTE what they changed while they run (`noteBoardChanged` in board-rev.ts and the two fused CTEs of boards.ts,
 * `noteConversationChanged` in chat, `noteNotified` in notifications.ts). The notes live in a per-request scope
 * (AsyncLocalStorage, like src/platform/request-scope.ts), never in module memory. After the answer
 * (`afterResponse`, waitUntil) ONE flush reads who may hear about each change (two bounded queries at most, only when
 * something changed) and publishes small events: ids and counters, never titles or names. Browsers then re-fetch
 * through the routes that check access again, so an event is only ever a hint.
 *
 * A publish that fails never fails the write: it is logged, and the browsers' slow safety poll catches up. While the
 * owner has not turned Realtime on (`not_enabled`), the flush skips its queries for a few minutes per isolate.
 */

/** One request's (or one job's) changes. */
type Scope = {
  boards: Map<number, number>; // boardId -> workspaceId
  conversations: Map<number, {workspaceId: number; senderId: number | null}>;
  users: Set<number>;
};

const storage = new AsyncLocalStorage<Scope>();
const newScope = (): Scope => ({boards: new Map(), conversations: new Map(), users: new Set()});
const isEmpty = (s: Scope) => s.boards.size === 0 && s.conversations.size === 0 && s.users.size === 0;

/** A board's revision moved (called where the rev is bumped). Outside a scope: nothing (the safety poll covers it). */
export function noteBoardChanged(boardId: number, workspaceId: number): void {
  storage.getStore()?.boards.set(boardId, workspaceId);
}

/** A conversation's `last_seq` or `edit_rev` moved. `senderId`: who wrote a new message (their own tabs stay read). */
export function noteConversationChanged(conversationId: number, workspaceId: number, senderId: number | null = null): void {
  const scope = storage.getStore();
  if (!scope) return;
  const had = scope.conversations.get(conversationId);
  scope.conversations.set(conversationId, {workspaceId, senderId: had ? (had.senderId ?? senderId) : senderId});
}

/** These people got a new notification. */
export function noteNotified(userIds: readonly number[]): void {
  const scope = storage.getStore();
  if (!scope) return;
  for (const id of userIds) scope.users.add(id);
}

/* ------------------------------------------------------------------------------------------ when realtime is off */

/** How long a `not_enabled` answer is believed before the flush tries again (per isolate; public, tiny). */
const OFF_FOR_MS = 5 * 60_000;
/**
 * How long a `try_later` / `rate_limited` answer pauses publishing (per isolate): while the platform is busy or not
 * answering, a write must not add its audience queries and a failing call every time. The safety poll catches up.
 */
const BUSY_FOR_MS = 30_000;
let offUntil = 0;
let offLogged = false;
let busyLogged = false;

/** The token route and the flush tell this when the platform says Realtime is off (or on again). */
export function realtimeAnswered(enabled: boolean): void {
  offUntil = enabled ? 0 : Date.now() + OFF_FOR_MS;
}
const realtimeOff = () => Date.now() < offUntil;

/* ------------------------------------------------------------------------------------------------ who is told */

/** The most deliveries one flush makes (a big private board's seats, a bulk notify): bounded work after the answer. */
export const MAX_DELIVERIES = 1000;
/** The most people one board's or conversation's fan-out names (seats on a private board, guests, a group's members). */
const MAX_FANOUT = 500;
/** The platform's limits: channels per event and deliveries per batch call. */
const PER_CALL = 100;

type BoardRow = {id: number; workspace_id: number; visibility: string; inbox_of: number | null; rev: bigint; users: number[]};
type ConvRow = {id: number; workspace_id: number; kind: string; board_id: number | null; last_seq: bigint; edit_rev: bigint; users: number[]};

/**
 * Who hears about a board, by boardAccess()'s rules (workspaces.ts): an Inbox only its owner; a private board its
 * seats (owners and admins listen on the workspace's admin channel); any other board every workspace member (the
 * workspace channel) plus its guests (seats of people who are not workspace members). ONE bounded query.
 */
async function boardAudience(db: PrismaClient, ids: number[]): Promise<BoardRow[]> {
  if (ids.length === 0) return [];
  return db.$queryRaw<BoardRow[]>`
    SELECT b.id, b.workspace_id, b.visibility, b.inbox_of, b.rev,
      CASE
        WHEN b.inbox_of IS NOT NULL THEN ARRAY[b.inbox_of]
        WHEN b.visibility = 'private' THEN ARRAY(
          SELECT bm.user_id FROM board_members bm WHERE bm.board_id = b.id ORDER BY bm.user_id LIMIT ${MAX_FANOUT})
        ELSE ARRAY(
          SELECT bm.user_id FROM board_members bm
          WHERE bm.board_id = b.id
            AND NOT EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = b.workspace_id AND wm.user_id = bm.user_id)
          ORDER BY bm.user_id LIMIT ${MAX_FANOUT})
      END AS users
    FROM boards b
    WHERE b.id = ANY(${ids}::int[])`;
}

/** The conversations' counters, and for a DM or group its members who are still in the workspace. ONE bounded query. */
async function conversationRows(db: PrismaClient, ids: number[]): Promise<ConvRow[]> {
  if (ids.length === 0) return [];
  return db.$queryRaw<ConvRow[]>`
    SELECT cv.id, cv.workspace_id, cv.kind, cv.board_id, cv.last_seq, cv.edit_rev,
      CASE WHEN cv.kind IN ('dm', 'group') THEN ARRAY(
        SELECT cm.user_id FROM conversation_members cm
        JOIN workspace_members wm ON wm.workspace_id = cv.workspace_id AND wm.user_id = cm.user_id
        WHERE cm.conversation_id = cv.id
        ORDER BY cm.user_id LIMIT ${MAX_FANOUT})
      ELSE ARRAY[]::int[] END AS users
    FROM conversations cv
    WHERE cv.id = ANY(${ids}::int[])`;
}

type Delivery = {channels: string[]; event: string; data: BoardEvent | ChatEvent | Record<string, never>};

/** The events of one flush (pure: the rows in, the deliveries out). Exported for tests. */
export function plan(scope: Scope, boards: BoardRow[], conversations: ConvRow[]): Delivery[] {
  const out: Delivery[] = [];
  const byBoard = new Map(boards.map(b => [b.id, b]));
  for (const [boardId, workspaceId] of scope.boards) {
    const b = byBoard.get(boardId);
    if (!b || b.workspace_id !== workspaceId) continue; // gone: the browsers' own reads answer 404
    const users = b.users.map(userChannel);
    const channels = b.inbox_of !== null ? users : [boardChannel(b.workspace_id, b.id, b.visibility), ...users];
    out.push({channels, event: LIVE_EVENTS.board, data: {boardId: b.id, rev: String(b.rev)}});
  }
  for (const cv of conversations) {
    const noted = scope.conversations.get(cv.id);
    if (!noted || noted.workspaceId !== cv.workspace_id) continue;
    const data: ChatEvent = {
      conversationId: cv.id,
      workspaceId: cv.workspace_id,
      lastSeq: Number(cv.last_seq),
      editRev: Number(cv.edit_rev),
      senderId: noted.senderId,
    };
    let channels: string[];
    if (cv.kind === 'channel') channels = [workspaceChatChannel(cv.workspace_id)];
    else if (cv.kind === 'board') {
      // A board chat follows its board (chat.ts: boardAccess), never an Inbox's.
      const b = cv.board_id === null ? undefined : byBoard.get(cv.board_id);
      if (!b || b.inbox_of !== null) continue;
      const chat = b.visibility === 'private' ? adminChatChannel(cv.workspace_id) : workspaceChatChannel(cv.workspace_id);
      channels = [chat, ...b.users.map(userChannel)];
    } else channels = cv.users.map(userChannel);
    if (channels.length) out.push({channels, event: LIVE_EVENTS.chat, data});
  }
  if (scope.users.size) out.push({channels: [...scope.users].map(userChannel), event: LIVE_EVENTS.notification, data: {}});
  return out;
}

/** Splits deliveries into batch calls: at most PER_CALL channels an event and PER_CALL deliveries a call. */
export function batches(deliveries: Delivery[], cap = MAX_DELIVERIES): RealtimeEvent[][] {
  const calls: RealtimeEvent[][] = [];
  let call: RealtimeEvent[] = [];
  let inCall = 0;
  let total = 0;
  for (const d of deliveries) {
    for (let at = 0; at < d.channels.length && total < cap; at += PER_CALL) {
      const channels = d.channels.slice(at, Math.min(at + PER_CALL, at + cap - total));
      if (inCall + channels.length > PER_CALL) {
        calls.push(call);
        call = [];
        inCall = 0;
      }
      call.push({channels, event: d.event, data: d.data});
      inCall += channels.length;
      total += channels.length;
    }
  }
  if (call.length) calls.push(call);
  return calls;
}

/** Reads the audiences and publishes. Never throws. */
async function flush(requestUrl: string, db: PrismaClient | null, scope: Scope): Promise<void> {
  if (isEmpty(scope) || realtimeOff()) return;
  try {
    const conversations = db ? await conversationRows(db, [...scope.conversations.keys()]) : [];
    const boardIds = new Set(scope.boards.keys());
    for (const cv of conversations) if (cv.kind === 'board' && cv.board_id !== null) boardIds.add(cv.board_id);
    const boards = db ? await boardAudience(db, [...boardIds]) : [];
    for (const events of batches(plan(scope, boards, conversations))) {
      const res = await publishBatch(requestUrl, events);
      if (res.ok) {
        offLogged = false;
        busyLogged = false;
        continue;
      }
      if (res.problem === 'not_enabled') {
        realtimeAnswered(false);
        if (!offLogged) console.info('[live] Realtime is off for this site (Plugins → Realtime): browsers keep polling.');
        offLogged = true;
        return;
      }
      // limit_reached / rate_limited / try_later: nothing to retry here; the safety poll catches up.
      if (res.problem === 'try_later' || res.problem === 'rate_limited') {
        offUntil = Math.max(offUntil, Date.now() + BUSY_FOR_MS);
        if (busyLogged) return;
        busyLogged = true;
      }
      console.warn(`[live] publish not sent: ${res.problem} ${res.code}`);
      if (res.problem !== 'invalid') return;
    }
  } catch (err) {
    console.warn(`[live] publish failed: ${err instanceof Error ? err.name : 'error'}`);
  }
}

/**
 * Runs `work` with its own scope and publishes what it changed when it is done (a job, the work after an answer).
 * Nested scopes are fine: each flushes its own notes.
 */
export async function withLiveEvents<T>(requestUrl: string | null, work: () => Promise<T>): Promise<T> {
  const scope = newScope();
  const result = await storage.run(scope, work);
  if (requestUrl) await flush(requestUrl, getDb(), scope);
  return result;
}

type AfterCtx = {readonly executionCtx: {waitUntil(promise: Promise<unknown>): void}};

/**
 * Site API middleware: a write's notes are published after its answer (waitUntil; inline where there is no execution
 * context: tests, in-process calls). Reads note nothing and pass straight through.
 */
export const liveEvents = createMiddleware(async (c, next) => {
  const method = c.req.method;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
  const scope = newScope();
  await storage.run(scope, next);
  if (isEmpty(scope) || realtimeOff()) return;
  const db = (c.get('db' as never) as PrismaClient | undefined) ?? getDb();
  const url = c.req.url;
  const run = flush(url, db, scope);
  let ctx: AfterCtx['executionCtx'] | undefined;
  try {
    ctx = c.executionCtx;
  } catch {
    ctx = undefined;
  }
  if (ctx) ctx.waitUntil(run);
  else await run;
});
