import {generateKeyBetween} from 'fractional-indexing';

import {Prisma, type PrismaClient} from '../../generated/prisma/client';
import {bumpRevIfLive} from '../board-rev';
import {getEntitlements, MAX_CARDS_PER_LANE} from '../entitlements';
import {notify} from '../notifications';
import {type FlowAction, type FlowConfig, MAX_FLOWS_PER_BOARD, readConfig, type TriggerKind} from './config';
import {releaseFlowRuns, reserveFlowRuns} from './runs';
import {queueWebhookInputs} from '../webhooks/deliver';
import type {WebhookEventInput} from '../webhooks/events';

/**
 * The Flows engine (Phase 7). A small, bounded interpreter that runs AFTER a card write has committed
 * (create cards, move card) and, once a day, from the scheduled job (src/server/jobs/flows.ts).
 *
 * Rules it keeps:
 *  - NEVER throws into the caller: a broken flow must not fail the user's action. Failures are logged (no card text).
 *  - System actor: activity rows have `actor_id` null and `meta.flowId`; comments have `author_id` null.
 *  - Never exceeds the board: every read and write carries `board_id` and `workspace_id`; lanes, labels and people a
 *    flow names are re-checked at run time (they may have been deleted, archived or left since it was saved).
 *  - Loop-safe: chain depth <= MAX_DEPTH, a flow runs at most once per card per chain (`seen`), and one user action
 *    spends at most MAX_ACTIONS_PER_RUN actions per card it touched, never more than MAX_ACTIONS_PER_BATCH in total
 *    (`budget`). Cards a spent budget leaves out are logged (a count, never card text).
 *  - Idempotent actions: assigning or labelling twice is a no-op (no rev bump, no activity).
 *  - Each action is its own small transaction (board row lock via `bump`, same as every card write).
 */

export const MAX_DEPTH = 3;
/** Actions one card's events may spend, chained flows included (a single card's whole run). */
export const MAX_ACTIONS_PER_RUN = 20;
/** The safety cap for one user action, however many cards it carried (a bulk move sends up to 50). */
export const MAX_ACTIONS_PER_BATCH = 300;
/** Cards read and run together: events are processed in slices of this size, all of them. */
const MAX_EVENT_CARDS = 20;
const MAX_ASSIGNEES = 50;

export type FlowEvent = {
  kind: Exclude<TriggerKind, 'daily_due'>;
  workspaceId: number;
  boardId: number;
  cardId: number;
  /** The lane the card is in NOW (created in / moved into). */
  laneId: number;
  /** A move only: the lane it came from. */
  fromLaneId?: number;
};

export type Run = {
  depth: number;
  /** `flowId:cardId` pairs already run in this chain. */
  seen: Set<string>;
  budget: {left: number};
};

export const newRun = (depth = 0, budget = MAX_ACTIONS_PER_RUN): Run => ({depth, seen: new Set(), budget: {left: budget}});

/** The budget for a batch of `cards` event cards: what one card gets, per card, up to the safety cap. */
export const batchBudget = (cards: number): number => Math.min(MAX_ACTIONS_PER_BATCH, Math.max(1, cards) * MAX_ACTIONS_PER_RUN);

type StoredFlow = {id: number; name: string; config: unknown};
type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

/** Thrown inside a transaction to roll it back when the step no longer applies. */
class Skip extends Error {}

type BoardInfo = {id: number; workspaceId: number; visibility: string};

async function loadBoard(db: PrismaClient, boardId: number, workspaceId: number): Promise<BoardInfo | null> {
  const b = await db.board.findFirst({
    where: {id: boardId, workspaceId, archivedAt: null, inboxOf: null, workspace: {archivedAt: null}},
    select: {id: true, workspaceId: true, visibility: true},
  });
  return b;
}

/** null = flows may not run here; otherwise the plan's flow runs a month (null inside = unlimited). */
async function mayRun(db: PrismaClient, workspaceId: number): Promise<{runLimit: number | null} | null> {
  const ent = await getEntitlements(db, workspaceId);
  if (!ent || !ent.features.flows || ent.readOnly) return null;
  return {runLimit: ent.limits.flowRunsPerMonth};
}

/** Of `ids`, the active workspace members who can see this board. */
async function eligible(db: PrismaClient, board: BoardInfo, ids: number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const seat =
    board.visibility === 'private'
      ? Prisma.sql`AND (m.role IN ('owner', 'admin') OR EXISTS (SELECT 1 FROM board_members b WHERE b.board_id = ${board.id} AND b.user_id = m.user_id))`
      : Prisma.empty;
  const rows = await db.$queryRaw<{id: number}[]>`
    SELECT u.id FROM workspace_members m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ${board.workspaceId} AND u.status = 'active' AND u.id IN (${Prisma.join(ids)}) ${seat}
    LIMIT ${MAX_ASSIGNEES}`;
  return rows.map(r => r.id);
}

/** The board's rev bump (board-rev.ts); a board gone meanwhile skips the action. */
async function bump(tx: Tx, boardId: number, workspaceId: number): Promise<bigint> {
  const rev = await bumpRevIfLive(tx, boardId, workspaceId);
  if (rev === null) throw new Skip();
  return rev;
}

type Ctx = {
  db: PrismaClient;
  board: BoardInfo;
  cardId: number;
  flow: {id: number; name: string};
  kind: TriggerKind;
  run: Run;
  /** Reads that are the same for every card of one applyFlow call (who may be assigned, the flow's label), read once. */
  memo: Map<string, Promise<unknown>>;
  /** Roadmap item 12: webhook events of this applyFlow call's actions (no actor), queued once at its end. */
  hooks: WebhookEventInput[];
};

const hookOf = (ctx: Ctx, event: Omit<WebhookEventInput, 'workspaceId' | 'boardId' | 'cardId' | 'actorId'>): WebhookEventInput => ({
  ...event, workspaceId: ctx.board.workspaceId, boardId: ctx.board.id, cardId: ctx.cardId, actorId: null,
});

/** `load()` once per applyFlow call for `key`; every card of the batch shares the answer. */
function once<T>(ctx: Ctx, key: string, load: () => Promise<T>): Promise<T> {
  let found = ctx.memo.get(key) as Promise<T> | undefined;
  if (!found) {
    found = load();
    ctx.memo.set(key, found);
    // A failed read is not kept: the next card tries again.
    found.catch(() => ctx.memo.get(key) === found && ctx.memo.delete(key));
  }
  return found;
}

const meta = (ctx: Ctx, extra: Record<string, unknown> = {}): Prisma.InputJsonValue => ({...extra, flowId: ctx.flow.id, flowName: ctx.flow.name}) as Prisma.InputJsonValue;

/** Stamps the card (so the board's delta poll sees it) and returns false when it is gone or archived. */
async function touch(tx: Tx, ctx: Ctx, rev: bigint, data: Prisma.CardUpdateManyMutationInput = {}): Promise<void> {
  const {count} = await tx.card.updateMany({
    where: {id: ctx.cardId, boardId: ctx.board.id, workspaceId: ctx.board.workspaceId, archivedAt: null},
    data: {...data, updatedRev: rev},
  });
  if (!count) throw new Skip();
}

const activity = (tx: Tx, ctx: Ctx, kind: string, m: Prisma.InputJsonValue) =>
  tx.activity.create({data: {workspaceId: ctx.board.workspaceId, boardId: ctx.board.id, cardId: ctx.cardId, actorId: null, kind, meta: m}});

/** As boards.ts WRITE_TX (not imported: boards.ts imports this file): room for a queue on the board lock. */
const WRITE_TX = {maxWait: 5_000, timeout: 10_000} as const;

async function inTx<T>(ctx: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T | null> {
  try {
    return await ctx.db.$transaction(fn, WRITE_TX);
  } catch (err) {
    if (err instanceof Skip) return null;
    throw err;
  }
}

/** What an action did: `moved` is the new lane id when the card changed lane (it may fire further flows). */
type Outcome = {moved?: number; from?: number} | void;

async function doAssign(ctx: Ctx, userId: number): Promise<Outcome> {
  const {db, board, cardId} = ctx;
  const [ok] = await once(ctx, `eligible:${userId}`, () => eligible(db, board, [userId]));
  if (!ok) return;
  const has = await db.cardMember.findMany({where: {cardId, workspaceId: board.workspaceId}, select: {userId: true}, take: MAX_ASSIGNEES});
  if (has.some(m => m.userId === userId) || has.length >= MAX_ASSIGNEES) return;
  const done = await inTx(ctx, async tx => {
    const rev = await bump(tx, board.id, board.workspaceId);
    await touch(tx, ctx, rev);
    const made = await tx.cardMember.createMany({data: [{cardId, userId, workspaceId: board.workspaceId}], skipDuplicates: true});
    if (!made.count) throw new Skip();
    await activity(tx, ctx, 'card.member_added', meta(ctx, {userId}));
    return true;
  });
  if (!done) return;
  ctx.hooks.push(hookOf(ctx, {type: 'card.updated', changes: ['members']}));
  await notify(db, [userId], {workspaceId: board.workspaceId, actorId: null, boardId: board.id, cardId, kind: 'assigned'});
}

async function doLabel(ctx: Ctx, labelId: number): Promise<Outcome> {
  const {db, board, cardId} = ctx;
  const label = await once(ctx, `label:${labelId}`, () =>
    db.label.findFirst({where: {id: labelId, boardId: board.id, workspaceId: board.workspaceId}, select: {id: true, name: true}})
  );
  if (!label) return;
  if (await db.cardLabel.findFirst({where: {cardId, labelId}, select: {cardId: true}})) return;
  const done = await inTx(ctx, async tx => {
    const rev = await bump(tx, board.id, board.workspaceId);
    await touch(tx, ctx, rev);
    const made = await tx.cardLabel.createMany({data: [{cardId, labelId}], skipDuplicates: true});
    if (!made.count) throw new Skip();
    await activity(tx, ctx, 'card.label_added', meta(ctx, {labelId, name: label.name}));
    return true;
  });
  if (done) ctx.hooks.push(hookOf(ctx, {type: 'card.updated', changes: ['labels']}));
}

async function doComment(ctx: Ctx, body: string): Promise<Outcome> {
  const {board, cardId} = ctx;
  const commentId = await inTx(ctx, async tx => {
    const rev = await bump(tx, board.id, board.workspaceId);
    await touch(tx, ctx, rev, {commentCount: {increment: 1}});
    const created = await tx.comment.create({data: {workspaceId: board.workspaceId, cardId, authorId: null, bodyMd: body}, select: {id: true}});
    await activity(tx, ctx, 'comment.created', meta(ctx, {commentId: created.id}));
    return created.id;
  });
  if (commentId) ctx.hooks.push(hookOf(ctx, {type: 'comment.created', commentId}));
}

async function doMove(ctx: Ctx, laneId: number): Promise<Outcome> {
  const {board, cardId} = ctx;
  const out = await inTx(ctx, async tx => {
    const rev = await bump(tx, board.id, board.workspaceId);
    const card = await tx.card.findFirst({where: {id: cardId, boardId: board.id, workspaceId: board.workspaceId, archivedAt: null}, select: {laneId: true}});
    if (!card || card.laneId === laneId) throw new Skip();
    const last = await tx.card.findFirst({
      where: {workspaceId: board.workspaceId, laneId, archivedAt: null},
      orderBy: [{position: 'desc'}, {id: 'desc'}],
      select: {position: true},
    });
    // The target takes the card only while it is open and below the cap (one conditional update, as the move route does).
    const into = await tx.lane.updateMany({
      where: {id: laneId, boardId: board.id, workspaceId: board.workspaceId, archivedAt: null, cardCount: {lt: MAX_CARDS_PER_LANE}},
      data: {cardCount: {increment: 1}, updatedRev: rev},
    });
    if (!into.count) throw new Skip();
    const moved = await tx.card.updateMany({
      where: {id: cardId, boardId: board.id, workspaceId: board.workspaceId, laneId: card.laneId, archivedAt: null},
      data: {laneId, position: generateKeyBetween(last?.position ?? null, null), updatedRev: rev},
    });
    if (!moved.count) throw new Skip();
    await tx.lane.updateMany({where: {id: card.laneId, boardId: board.id, workspaceId: board.workspaceId}, data: {cardCount: {decrement: 1}, updatedRev: rev}});
    await activity(tx, ctx, 'card.moved', meta(ctx, {from: card.laneId, to: laneId}));
    return {moved: laneId, from: card.laneId};
  });
  if (out) ctx.hooks.push(hookOf(ctx, {type: 'card.moved', fromListId: out.from, toListId: out.moved}));
  return out ?? undefined;
}

async function doNotify(ctx: Ctx, action: Extract<FlowAction, {type: 'notify'}>): Promise<Outcome> {
  const {db, board, cardId} = ctx;
  const wanted =
    action.target === 'user' && action.userId
      ? [action.userId]
      : (await db.cardMember.findMany({where: {cardId, workspaceId: board.workspaceId}, select: {userId: true}, take: MAX_ASSIGNEES})).map(m => m.userId);
  const people = await eligible(db, board, wanted);
  if (people.length === 0) return;
  await notify(db, people, {workspaceId: board.workspaceId, actorId: null, boardId: board.id, cardId, kind: ctx.kind === 'daily_due' ? 'due_soon' : 'comment'});
}

async function perform(ctx: Ctx, action: FlowAction): Promise<Outcome> {
  switch (action.type) {
    case 'assign':
      return doAssign(ctx, action.userId);
    case 'add_label':
      return doLabel(ctx, action.labelId);
    case 'comment':
      return doComment(ctx, action.body);
    case 'move':
      return doMove(ctx, action.laneId);
    case 'notify':
      return doNotify(ctx, action);
  }
}

/**
 * Of `cardIds`, the ones that pass the flow's conditions right now: ONE read for the whole batch, only when a
 * condition is set (null = every card passes). An action only ever changes its own card, so checking them all up
 * front gives the same answer as checking each just before it runs.
 */
async function passing(db: PrismaClient, board: BoardInfo, cardIds: readonly number[], config: FlowConfig): Promise<Set<number> | null> {
  if (!config.conditions.labelId) return null;
  const rows = await db.cardLabel.findMany({
    where: {cardId: {in: [...cardIds]}, labelId: config.conditions.labelId, label: {boardId: board.id, workspaceId: board.workspaceId}},
    select: {cardId: true},
    take: cardIds.length,
  });
  return new Set(rows.map(r => r.cardId));
}

/**
 * Runs ONE flow on the given cards (already known to be on the board). Used by the event runner and the daily job.
 * `onMove` lets the event runner chain card_moved flows for cards a `move` action relocated.
 * `deadline` (epoch ms, the daily job's time budget) and the action budget are checked BETWEEN cards, never inside
 * one, so a card is either fully handled or not started: a card starts only while the budget covers all of the
 * flow's actions. Returns the id of the first card it did not start because the deadline passed or the budget was
 * spent (the caller resumes from there, or logs what was left out), or null when it went through the list.
 */
export async function applyFlow(
  db: PrismaClient,
  board: BoardInfo,
  flow: StoredFlow,
  kind: TriggerKind,
  cardIds: readonly number[],
  run: Run,
  onMove?: (event: FlowEvent) => Promise<void>,
  deadline?: number,
  runLimit: number | null = null
): Promise<number | null> {
  const config = readConfig(flow.config);
  if (!config) return null;
  const fresh = cardIds.filter(cardId => !run.seen.has(`${flow.id}:${cardId}`));
  if (fresh.length === 0) return null;
  const pass = await passing(db, board, fresh, config);
  const runnable = pass ? fresh.filter(cardId => pass.has(cardId)).length : fresh.length;
  // The month's flow runs (one per card this flow acts on), reserved in one statement; what is not used goes back.
  let left = await reserveFlowRuns(db, board.workspaceId, runnable, runLimit);
  let spent = false;
  const memo = new Map<string, Promise<unknown>>();
  const hooks: WebhookEventInput[] = [];
  try {
    for (const cardId of fresh) {
      const key = `${flow.id}:${cardId}`;
      if (run.seen.has(key)) continue;
      if (deadline !== undefined && Date.now() >= deadline) return cardId;
      if (pass && !pass.has(cardId)) {
        run.seen.add(key);
        continue;
      }
      if (run.budget.left < config.actions.length) return cardId;
      // The plan's runs for this month are used up: the rest waits for next month (like Trello's command runs).
      if (left <= 0) {
        spent = true;
        break;
      }
      left--;
      run.seen.add(key);
      const ctx: Ctx = {db, board, cardId, flow: {id: flow.id, name: flow.name}, kind, run, memo, hooks};
      for (const action of config.actions) {
        // A chained flow (onMove) may have spent the shared budget part-way through this card.
        if (run.budget.left <= 0) break;
        run.budget.left--;
        try {
          const out = await perform(ctx, action);
          if (out && out.moved && onMove) await onMove({kind: 'card_moved', workspaceId: board.workspaceId, boardId: board.id, cardId, laneId: out.moved, fromLaneId: out.from});
        } catch (err) {
          // Words for the log only: never the card text, never a secret.
          console.error(`flow ${flow.id} ${action.type} failed: ${(err as Error).message}`);
          break;
        }
      }
    }
  } finally {
    if (left > 0) await releaseUnused(db, board.workspaceId, left);
    // Already background work (after the answer, or a job): queued now, one call for the batch. Never throws.
    await queueWebhookInputs(db, hooks);
  }
  if (spent) console.warn(`flows: workspace ${board.workspaceId} has used this month's flow runs`);
  return null;
}

/**
 * Give back the flow runs a batch reserved but did not use (it stopped early). Never throws (it runs in a `finally`),
 * but never silently either (CODE-9): a failure is logged and tried once more, and a second failure is logged with
 * how many runs stay counted, so a paying workspace's lost quota is visible in the logs.
 */
export async function releaseUnused(db: PrismaClient, workspaceId: number, n: number): Promise<boolean> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await releaseFlowRuns(db, workspaceId, n);
      return true;
    } catch (err) {
      console.error(`flows: giving back ${n} unused runs of workspace ${workspaceId} failed (try ${attempt} of 2): ${(err as Error).message}`);
    }
  }
  return false;
}

/**
 * Runs the enabled flows of a board for events that just committed. All events share one board and one kind
 * (the create route adds up to 20 cards at once, a bulk move up to 50). Every event is processed, in slices of
 * MAX_EVENT_CARDS cards; a top-level call (no `run`) gets a budget sized to its cards (`batchBudget`). Never throws.
 */
export async function runFlows(db: PrismaClient, events: readonly FlowEvent[], run: Run = newRun(0, batchBudget(events.length))): Promise<void> {
  try {
    const first = events[0];
    if (!first || run.depth >= MAX_DEPTH || run.budget.left <= 0) return;
    const [found, allowed, board] = await Promise.all([
      db.flow.findMany({
        where: {boardId: first.boardId, workspaceId: first.workspaceId, triggerKind: first.kind, enabled: true},
        select: {id: true, name: true, config: true},
        orderBy: {id: 'asc'},
        take: MAX_FLOWS_PER_BOARD,
      }),
      mayRun(db, first.workspaceId),
      loadBoard(db, first.boardId, first.workspaceId),
    ]);
    const flows = found;
    if (flows.length === 0 || !allowed || !board) return;
    const next = {...run, depth: run.depth + 1};
    let skipped = 0;
    for (let at = 0; at < events.length; at += MAX_EVENT_CARDS) {
      const batch = events.slice(at, at + MAX_EVENT_CARDS);
      if (run.budget.left <= 0) {
        skipped += batch.length;
        continue;
      }
      // The cards must still be live on this board (one read per slice).
      const live = await db.card.findMany({
        where: {id: {in: batch.map(e => e.cardId)}, boardId: first.boardId, workspaceId: first.workspaceId, archivedAt: null},
        select: {id: true, laneId: true},
        take: MAX_EVENT_CARDS,
      });
      const lane = new Map(live.map(c => [c.id, c.laneId]));
      for (const flow of flows) {
        const config = readConfig(flow.config);
        if (!config || (config.trigger.kind !== 'card_created' && config.trigger.kind !== 'card_moved')) continue;
        const wanted = config.trigger.laneId;
        const ids = batch.filter(e => lane.has(e.cardId) && (!wanted || e.laneId === wanted) && e.fromLaneId !== e.laneId).map(e => e.cardId);
        if (ids.length === 0) continue;
        const stoppedAt = await applyFlow(db, board, flow, first.kind, ids, run, ev => runFlows(db, [ev], next), undefined, allowed.runLimit);
        if (stoppedAt !== null) skipped += ids.length - ids.indexOf(stoppedAt);
      }
    }
    // Ids and counts only: never card text.
    if (skipped) console.warn(`flows: action budget spent on board ${first.boardId}, ${skipped} card run(s) left out`);
  } catch (err) {
    console.error(`flows: ${(err as Error).message}`);
  }
}
