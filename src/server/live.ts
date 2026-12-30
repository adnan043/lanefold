import {AsyncLocalStorage} from 'node:async_hooks';

import {createMiddleware} from 'hono/factory';

import type {PrismaClient} from '../generated/prisma/client';
import {getDb} from '../platform/db';
import {publishBatch, type RealtimeEvent} from '../platform/realtime';
import {type BoardEvent, boardChannel, LIVE_EVENTS, userChannel} from '../lib/live-channels';

/**
 * PERF-1: live updates through the platform's realtime (docs/agent/realtime.md) instead of every open tab polling.
 *
 * Writes NOTE what they changed while they run (`noteBoardChanged` in board-rev.ts and the two fused CTEs of boards.ts,
 * `noteNotified` in notifications.ts). The notes live in a per-request scope
 * (AsyncLocalStorage, like src/platform/request-scope.ts), never in module memory. After the answer
 * (`afterResponse`, waitUntil) ONE flush reads who may hear about each change (one bounded query at most, only when
 * something changed) and publishes small events: ids and counters, never titles or names. Browsers then re-fetch
 * through the routes that check access again, so an event is only ever a hint.
 *
 * A publish that fails never fails the write: it is logged, and the browsers' slow safety poll catches up. While the
 * owner has not turned Realtime on (`not_enabled`), the flush skips its queries for a few minutes per isolate.
 */

/** One request's (or one job's) changes. */
type Scope = {
  boards: Map<number, number>; // boardId -> workspaceId
  users: Set<number>;
  /** boardId -> the FIRST rev this request gave it: cards stamped since then changed here (mirror boards, below). */
  since?: Map<number, bigint>;
};

const storage = new AsyncLocalStorage<Scope>();
const newScope = (): Scope => ({boards: new Map(), users: new Set(), since: new Map()});
const isEmpty = (s: Scope) => s.boards.size === 0 && s.users.size === 0;

/**
 * A board's revision moved (called where the rev is bumped), to `rev` when the caller knows it. Outside a scope: nothing
 * (the safety poll covers it).
 */
export function noteBoardChanged(boardId: number, workspaceId: number, rev?: bigint): void {
  const scope = storage.getStore();
  if (!scope) return;
  scope.boards.set(boardId, workspaceId);
  if (rev !== undefined && scope.since) {
    const had = scope.since.get(boardId);
    if (had === undefined || rev < had) scope.since.set(boardId, rev);
  }
}

/* ---------------------------------------------------------------------------------------------- mirror boards */

/**
 * Mirror cards (docs/product/features/card-links.md): a board showing a mirror of a card that changed in this request
 * gets its rev bumped too, so its open copies re-read the mirror's live face through the changes delta. ONE statement
 * after the answer, never inside the write's own transaction (locking board B while holding board A could deadlock):
 * the cards of the changed boards stamped since this request's first rev on that board, their mirrors' boards (not
 * the changed boards themselves), locked in id order with SKIP LOCKED (a board being written right now sends its own
 * delta, with fresh mirrors). Also the boards mirroring the PARENT of a changed sub-card (its progress moved:
 * docs/product/features/sub-cards.md). One index probe per changed board; nothing comes back when no card has a mirror.
 * Runs whether or not Realtime is on (polling browsers need the rev too). Never throws.
 */
async function bumpMirrorBoards(db: PrismaClient | null, scope: Scope): Promise<void> {
  const since = scope.since;
  if (!db || !since || since.size === 0) return;
  const ids: number[] = [];
  const workspaces: number[] = [];
  const revs: string[] = [];
  for (const [boardId, rev] of since) {
    const workspaceId = scope.boards.get(boardId);
    if (workspaceId === undefined) continue;
    ids.push(boardId);
    workspaces.push(workspaceId);
    revs.push(String(rev));
  }
  if (ids.length === 0) return;
  try {
    const bumped = await db.$queryRaw<{id: number; workspace_id: number}[]>`
      WITH changed AS (
        SELECT * FROM unnest(${ids}::int[], ${workspaces}::int[], ${revs}::bigint[]) AS t(board_id, workspace_id, since)
      ), targets AS (
        SELECT b.id FROM boards b
        WHERE b.id IN (
            SELECT m.board_id FROM changed ch
            JOIN cards c ON c.board_id = ch.board_id AND c.workspace_id = ch.workspace_id AND c.updated_rev >= ch.since
            JOIN card_mirrors m ON m.card_id = c.id AND m.workspace_id = c.workspace_id
            UNION
            -- A changed sub-card moves its parent's progress (docs/product/features/sub-cards.md): the parent's mirrors too.
            SELECT m.board_id FROM changed ch
            JOIN cards c ON c.board_id = ch.board_id AND c.workspace_id = ch.workspace_id AND c.updated_rev >= ch.since AND c.parent_card_id IS NOT NULL
            JOIN cards p ON p.id = c.parent_card_id AND p.board_id = c.board_id AND p.workspace_id = c.workspace_id
            JOIN card_mirrors m ON m.card_id = p.id AND m.workspace_id = p.workspace_id)
          AND b.id <> ALL(${ids}::int[])
        ORDER BY b.id
        FOR UPDATE SKIP LOCKED
      )
      UPDATE boards SET rev = rev + 1, updated_at = now() FROM targets WHERE boards.id = targets.id
      RETURNING boards.id, boards.workspace_id`;
    // Published like any other change of this request (no `since`: their own cards did not change).
    for (const b of bumped) scope.boards.set(b.id, b.workspace_id);
  } catch (err) {
    console.warn(`[live] mirror boards not bumped: ${err instanceof Error ? err.name : 'error'}`);
  }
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
/** The most people one board's fan-out names (seats on a private board, guests). */
const MAX_FANOUT = 500;
/** The platform's limits: channels per event and deliveries per batch call. */
const PER_CALL = 100;

type BoardRow = {id: number; workspace_id: number; visibility: string; inbox_of: number | null; rev: bigint; users: number[]};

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

type Delivery = {channels: string[]; event: string; data: BoardEvent | Record<string, never>};

/** The events of one flush (pure: the rows in, the deliveries out). Exported for tests. */
export function plan(scope: Scope, boards: BoardRow[]): Delivery[] {
  const out: Delivery[] = [];
  const byBoard = new Map(boards.map(b => [b.id, b]));
  for (const [boardId, workspaceId] of scope.boards) {
    const b = byBoard.get(boardId);
    if (!b || b.workspace_id !== workspaceId) continue; // gone: the browsers' own reads answer 404
    const users = b.users.map(userChannel);
    const channels = b.inbox_of !== null ? users : [boardChannel(b.workspace_id, b.id, b.visibility), ...users];
    out.push({channels, event: LIVE_EVENTS.board, data: {boardId: b.id, rev: String(b.rev)}});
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
    const boards = db ? await boardAudience(db, [...scope.boards.keys()]) : [];
    for (const events of batches(plan(scope, boards))) {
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
  await bumpMirrorBoards(getDb(), scope);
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
  // Mirror boards are bumped even while Realtime is off (polling browsers read the rev); then the usual publish.
  if (isEmpty(scope) || (realtimeOff() && (scope.since?.size ?? 0) === 0)) return;
  const db = (c.get('db' as never) as PrismaClient | undefined) ?? getDb();
  const url = c.req.url;
  const run = bumpMirrorBoards(db, scope).then(() => flush(url, db, scope));
  let ctx: AfterCtx['executionCtx'] | undefined;
  try {
    ctx = c.executionCtx;
  } catch {
    ctx = undefined;
  }
  if (ctx) ctx.waitUntil(run);
  else await run;
});
