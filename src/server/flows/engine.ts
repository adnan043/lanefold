import {generateKeyBetween} from 'fractional-indexing';

import {Prisma, type PrismaClient} from '../../generated/prisma/client';
import {sendJob} from '../../platform/background';
import {config as siteConfig} from '../../platform/config';
import {BoardGone, bumpRevIfLive} from '../board-rev';
import {LaneFull, LaneGone, moveCardToBoard, StaleMove} from '../card-board-move';
import {getEntitlements, MAX_CARDS_PER_LANE} from '../entitlements';
import {notify} from '../notifications';
import {boardAccess} from '../workspaces';
import {type CardFacts, dayInZone, dayOf, matches, plusDays} from './conditions';
import {type EventKind, type FlowAction, type FlowConfig, MAX_FLOWS_PER_BOARD, readConfig, type Trigger, type TriggerKind} from './config';
import {emailJobKey, epochHour} from './email';
import {releaseFlowRuns, reserveFlowRuns} from './runs';
import {queueWebhookInputs} from '../webhooks/deliver';
import type {WebhookEventInput} from '../webhooks/events';

/**
 * The Flows engine (Phase 7, expanded by roadmap item 11: docs/product/features/flows-expansion.md). A small, bounded
 * interpreter that runs AFTER a card write has committed (event triggers), when someone presses a card button (the run
 * route), and from jobs (daily due-date flows, board-button and schedule sweeps: src/server/jobs/flows.ts).
 *
 * Rules it keeps:
 *  - NEVER throws into the caller: a broken flow must not fail the user's action. Failures are logged (no card text)
 *    and written to the run log (`flow_runs`: ids and codes only).
 *  - System actor: activity rows have `actor_id` null and `meta.flowId`; comments have `author_id` null. The person
 *    whose action (or button press) started the flow (`by`) is never notified or emailed by it.
 *  - Never exceeds the board: every read and write carries `board_id` and `workspace_id`; lanes, labels, people,
 *    fields and target boards a flow names are re-checked at run time (deleted, archived or left since it was saved).
 *  - Loop-safe: chain depth <= MAX_DEPTH, a flow runs at most once per card per chain (`seen`), and one user action
 *    spends at most MAX_ACTIONS_PER_RUN actions per card it touched, never more than MAX_ACTIONS_PER_BATCH in total
 *    (`budget`). Every action that is itself a trigger (move, assign, label, done, comment, due, archive) may chain.
 *  - Idempotent actions: assigning, labelling, completing twice is a no-op (no rev bump, no activity).
 *  - Each action is its own small transaction (board row lock via `bump`, same as every card write).
 *  - Runs are counted: one flow on one card that passes its conditions = one run (`reserveFlowRuns`).
 */

export const MAX_DEPTH = 3;
/** Actions one card's events may spend, chained flows included (a single card's whole run). */
export const MAX_ACTIONS_PER_RUN = 20;
/** The safety cap for one user action, however many cards it carried (a bulk move sends up to 50). */
export const MAX_ACTIONS_PER_BATCH = 300;
/** Cards read and run together: events are processed in slices of this size, all of them. */
const MAX_EVENT_CARDS = 20;
const MAX_ASSIGNEES = 50;
const MAX_CHECKLISTS = 20;
/** Run-log rows kept per flow (the drawer shows them all). */
export const RUN_LOG_SIZE = 50;

export type FlowEvent = {
  kind: EventKind;
  workspaceId: number;
  boardId: number;
  cardId: number;
  /** The lane the card is in NOW (created in / moved into); 0 when the event does not care. */
  laneId: number;
  /** A move only: the lane it came from. */
  fromLaneId?: number;
  /** label_added: the label put on. */
  labelId?: number;
  /** member_added: the person assigned. */
  userId?: number;
  /** Who caused it (null/absent: a flow or a job). Never notified or emailed by the flows it starts. */
  actorId?: number | null;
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

export type StoredFlow = {id: number; name: string; config: unknown; createdBy?: number | null};
type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

/** Thrown inside a transaction to roll it back when the step no longer applies. */
class Skip extends Error {}

export type BoardInfo = {id: number; workspaceId: number; visibility: string};

export async function loadBoard(db: PrismaClient, boardId: number, workspaceId: number): Promise<BoardInfo | null> {
  return db.board.findFirst({
    where: {id: boardId, workspaceId, archivedAt: null, inboxOf: null, workspace: {archivedAt: null}},
    select: {id: true, workspaceId: true, visibility: true},
  });
}

/** null = flows may not run here; otherwise the plan's flow runs a month (null inside = unlimited). */
export async function mayRun(db: PrismaClient, workspaceId: number): Promise<{runLimit: number | null} | null> {
  const ent = await getEntitlements(db, workspaceId);
  if (!ent || !ent.features.flows || ent.readOnly) return null;
  return {runLimit: ent.limits.flowRunsPerMonth};
}

/**
 * A button presser's own day (their profile's time zone, as the rest of the app shows dates): "due in 0 days" pressed
 * at 07:00 in Sydney is that Sydney day, not yesterday's UTC day. No profile: the UTC day.
 */
export async function presserDay(db: PrismaClient, userId: number | null, now: Date = new Date()): Promise<string> {
  if (!userId) return dayOf(now);
  const profile = await db.userProfile.findUnique({where: {userId}, select: {timezone: true}});
  return dayInZone(now, profile?.timezone);
}

/** Of `ids`, the active workspace members who can see this board. */
export async function eligible(db: PrismaClient, board: BoardInfo, ids: number[]): Promise<number[]> {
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
  /** `createdBy` = whose authority the flow acts with: the person who last saved its settings (routes/flows.ts). */
  flow: {id: number; name: string; createdBy: number | null};
  kind: TriggerKind;
  run: Run;
  /** The person whose action started this (never notified or emailed by it); null for jobs and chains of jobs. */
  by: number | null;
  /** The day `set_due` counts from: the presser's own day for a button press, else the UTC day. */
  dueToday: string;
  /** The action's position in the flow (the email job's key). */
  index: number;
  /** The card left the board or was archived by an earlier action: the rest of its actions skip. */
  gone: boolean;
  /** Reads that are the same for every card of one applyFlow call (who may be assigned, the flow's label), read once. */
  memo: Map<string, Promise<unknown>>;
  /** Roadmap item 12: webhook events of this applyFlow call's actions (no actor), queued once at its end. */
  hooks: WebhookEventInput[];
};

const hookOf = (ctx: Ctx, event: Omit<WebhookEventInput, 'workspaceId' | 'boardId' | 'cardId' | 'actorId'>, boardId = ctx.board.id): WebhookEventInput => ({
  ...event, workspaceId: ctx.board.workspaceId, boardId, cardId: ctx.cardId, actorId: null,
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

/** Stamps the card (so the board's delta poll sees it); a card gone or archived skips the step. */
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
    if (err instanceof Skip || err instanceof BoardGone || err instanceof LaneFull || err instanceof LaneGone || err instanceof StaleMove) return null;
    throw err;
  }
}

/** What an action did: `changed` = it changed something; `events` = triggers it fires (chained flows). */
type Outcome = {changed: boolean; events?: FlowEvent[]};
const NOTHING: Outcome = {changed: false};
const DONE: Outcome = {changed: true};

const event = (ctx: Ctx, kind: EventKind, extra: Partial<FlowEvent> = {}): FlowEvent => ({
  kind, workspaceId: ctx.board.workspaceId, boardId: ctx.board.id, cardId: ctx.cardId, laneId: 0, actorId: ctx.by, ...extra,
});

const boardLabel = (ctx: Ctx, labelId: number) =>
  once(ctx, `label:${labelId}`, () =>
    ctx.db.label.findFirst({where: {id: labelId, boardId: ctx.board.id, workspaceId: ctx.board.workspaceId}, select: {id: true, name: true}}),
  );

const assignees = (ctx: Ctx) =>
  ctx.db.cardMember.findMany({where: {cardId: ctx.cardId, workspaceId: ctx.board.workspaceId}, select: {userId: true}, take: MAX_ASSIGNEES}).then(r => r.map(m => m.userId));

async function doAssign(ctx: Ctx, userId: number): Promise<Outcome> {
  const {db, board, cardId} = ctx;
  const [ok] = await once(ctx, `eligible:${userId}`, () => eligible(db, board, [userId]));
  if (!ok) return NOTHING;
  const has = await assignees(ctx);
  if (has.includes(userId) || has.length >= MAX_ASSIGNEES) return NOTHING;
  const done = await inTx(ctx, async tx => {
    const rev = await bump(tx, board.id, board.workspaceId);
    await touch(tx, ctx, rev);
    const made = await tx.cardMember.createMany({data: [{cardId, userId, workspaceId: board.workspaceId}], skipDuplicates: true});
    if (!made.count) throw new Skip();
    await activity(tx, ctx, 'card.member_added', meta(ctx, {userId}));
    return true;
  });
  if (!done) return NOTHING;
  ctx.hooks.push(hookOf(ctx, {type: 'card.updated', changes: ['members']}));
  // The person assigned hears about it, unless they caused the flow themselves.
  if (userId !== ctx.by) await notify(db, [userId], {workspaceId: board.workspaceId, actorId: null, boardId: board.id, cardId, kind: 'assigned'});
  return {changed: true, events: [event(ctx, 'member_added', {userId})]};
}

async function doUnassign(ctx: Ctx, userId: number | null): Promise<Outcome> {
  const {board, cardId} = ctx;
  const has = await assignees(ctx);
  const gone = userId === null ? has : has.filter(id => id === userId);
  if (gone.length === 0) return NOTHING;
  const done = await inTx(ctx, async tx => {
    const rev = await bump(tx, board.id, board.workspaceId);
    await touch(tx, ctx, rev);
    const removed = await tx.$queryRaw<{user_id: number}[]>`
      DELETE FROM card_members WHERE card_id = ${cardId}::int AND workspace_id = ${board.workspaceId}::int AND user_id IN (${Prisma.join(gone)})
      RETURNING user_id`;
    if (!removed.length) throw new Skip();
    await tx.activity.createMany({
      data: removed.map(r => ({workspaceId: board.workspaceId, boardId: board.id, cardId, actorId: null, kind: 'card.member_removed', meta: meta(ctx, {userId: r.user_id})})),
    });
    return true;
  });
  if (!done) return NOTHING;
  ctx.hooks.push(hookOf(ctx, {type: 'card.updated', changes: ['members']}));
  return DONE;
}

async function doLabel(ctx: Ctx, labelId: number, on: boolean): Promise<Outcome> {
  const {db, board, cardId} = ctx;
  const label = await boardLabel(ctx, labelId);
  if (!label) return NOTHING;
  const there = !!(await db.cardLabel.findFirst({where: {cardId, labelId}, select: {cardId: true}}));
  if (there === on) return NOTHING;
  const done = await inTx(ctx, async tx => {
    const rev = await bump(tx, board.id, board.workspaceId);
    await touch(tx, ctx, rev);
    const made = on
      ? await tx.cardLabel.createMany({data: [{cardId, labelId}], skipDuplicates: true})
      : await tx.cardLabel.deleteMany({where: {cardId, labelId}});
    if (!made.count) throw new Skip();
    await activity(tx, ctx, on ? 'card.label_added' : 'card.label_removed', meta(ctx, {labelId, name: label.name}));
    return true;
  });
  if (!done) return NOTHING;
  ctx.hooks.push(hookOf(ctx, {type: 'card.updated', changes: ['labels']}));
  return on ? {changed: true, events: [event(ctx, 'label_added', {labelId})]} : DONE;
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
  if (!commentId) return NOTHING;
  ctx.hooks.push(hookOf(ctx, {type: 'comment.created', commentId}));
  return {changed: true, events: [event(ctx, 'comment_posted')]};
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
    return {to: laneId, from: card.laneId};
  });
  if (!out) return NOTHING;
  ctx.hooks.push(hookOf(ctx, {type: 'card.moved', fromListId: out.from, toListId: out.to}));
  return {changed: true, events: [event(ctx, 'card_moved', {laneId: out.to, fromLaneId: out.from})]};
}

async function doNotify(ctx: Ctx, action: Extract<FlowAction, {type: 'notify'}>): Promise<Outcome> {
  const {db, board, cardId} = ctx;
  const wanted = action.target === 'user' && action.userId ? [action.userId] : await assignees(ctx);
  const people = (await eligible(db, board, wanted)).filter(id => id !== ctx.by);
  if (people.length === 0) return NOTHING;
  await notify(db, people, {workspaceId: board.workspaceId, actorId: null, boardId: board.id, cardId, kind: ctx.kind === 'daily_due' ? 'due_soon' : 'comment'});
  return DONE;
}

async function doSetDue(ctx: Ctx, days: number | null, hour: number | null): Promise<Outcome> {
  const {db, board, cardId} = ctx;
  const card = await db.card.findFirst({where: {id: cardId, boardId: board.id, workspaceId: board.workspaceId, archivedAt: null}, select: {startDate: true, dueDate: true, dueAt: true}});
  if (!card) return NOTHING;
  const day = days === null ? null : plusDays(ctx.dueToday, days);
  const dueDate = day ? new Date(`${day}T00:00:00.000Z`) : null;
  const dueAt = day && hour !== null ? new Date(`${day}T${String(hour).padStart(2, '0')}:00:00.000Z`) : null;
  if ((card.dueDate?.getTime() ?? null) === (dueDate?.getTime() ?? null) && (card.dueAt?.getTime() ?? null) === (dueAt?.getTime() ?? null)) return NOTHING;
  // The start must stay on or before the due day (the card panel's rule): such a card keeps its dates.
  if (dueDate && card.startDate && card.startDate > dueDate) return NOTHING;
  const done = await inTx(ctx, async tx => {
    const rev = await bump(tx, board.id, board.workspaceId);
    // A new due moment may remind again (the card's day-before key is forgotten), as the card panel does.
    await tx.dueReminder.deleteMany({where: {cardId}});
    await touch(tx, ctx, rev, {dueDate, dueAt});
    await activity(tx, ctx, 'card.updated', meta(ctx, {fields: dueAt ? ['dueDate', 'dueAt'] : ['dueDate']}));
    return true;
  });
  if (!done) return NOTHING;
  ctx.hooks.push(hookOf(ctx, {type: 'card.updated', changes: ['dueDate']}));
  return dueDate ? {changed: true, events: [event(ctx, 'due_set')]} : DONE;
}

async function doSetPriority(ctx: Ctx, priority: string): Promise<Outcome> {
  const {db, board, cardId} = ctx;
  const card = await db.card.findFirst({where: {id: cardId, boardId: board.id, workspaceId: board.workspaceId, archivedAt: null}, select: {priority: true}});
  if (!card || card.priority === priority) return NOTHING;
  const done = await inTx(ctx, async tx => {
    const rev = await bump(tx, board.id, board.workspaceId);
    await touch(tx, ctx, rev, {priority});
    await activity(tx, ctx, 'card.updated', meta(ctx, {fields: ['priority']}));
    return true;
  });
  if (!done) return NOTHING;
  ctx.hooks.push(hookOf(ctx, {type: 'card.updated', changes: ['priority']}));
  return DONE;
}

async function doComplete(ctx: Ctx, doneFlag: boolean): Promise<Outcome> {
  const {board, cardId} = ctx;
  const done = await inTx(ctx, async tx => {
    const rev = await bump(tx, board.id, board.workspaceId);
    // Only a real change (the conditional update says whether the card flipped): completing twice keeps the first time.
    const {count} = await tx.card.updateMany({
      where: {id: cardId, boardId: board.id, workspaceId: board.workspaceId, archivedAt: null, completedAt: doneFlag ? null : {not: null}},
      data: {completedAt: doneFlag ? new Date() : null, updatedRev: rev},
    });
    if (!count) throw new Skip();
    await activity(tx, ctx, 'card.updated', meta(ctx, {fields: ['completed']}));
    return true;
  });
  if (!done) return NOTHING;
  ctx.hooks.push(hookOf(ctx, {type: doneFlag ? 'card.completed' : 'card.reopened'}));
  return doneFlag ? {changed: true, events: [event(ctx, 'card_completed')]} : DONE;
}

async function doArchive(ctx: Ctx): Promise<Outcome> {
  const {board, cardId} = ctx;
  const done = await inTx(ctx, async tx => {
    const rev = await bump(tx, board.id, board.workspaceId);
    // The lane is read AFTER the row lock (as the archive route): the counter follows the right lane.
    const card = await tx.card.findFirst({where: {id: cardId, boardId: board.id, workspaceId: board.workspaceId, archivedAt: null}, select: {laneId: true}});
    if (!card) throw new Skip();
    const {count} = await tx.card.updateMany({
      where: {id: cardId, boardId: board.id, workspaceId: board.workspaceId, archivedAt: null},
      data: {archivedAt: new Date(), updatedRev: rev},
    });
    if (!count) throw new Skip();
    await tx.lane.updateMany({where: {id: card.laneId, boardId: board.id, workspaceId: board.workspaceId}, data: {cardCount: {decrement: 1}, updatedRev: rev}});
    // One row per card (flow metrics read it).
    await activity(tx, ctx, 'card.archived', meta(ctx));
    return true;
  });
  if (!done) return NOTHING;
  ctx.gone = true;
  ctx.hooks.push(hookOf(ctx, {type: 'card.archived'}));
  return {changed: true, events: [event(ctx, 'card_archived')]};
}

async function doAddChecklist(ctx: Ctx, title: string, items: readonly string[]): Promise<Outcome> {
  const {board, cardId} = ctx;
  const done = await inTx(ctx, async tx => {
    const rev = await bump(tx, board.id, board.workspaceId);
    const where = {workspaceId: board.workspaceId, cardId};
    if ((await tx.checklist.count({where})) >= MAX_CHECKLISTS) throw new Skip();
    const last = await tx.checklist.findFirst({where, orderBy: [{position: 'desc'}, {id: 'desc'}], select: {position: true}});
    await touch(tx, ctx, rev, items.length ? {checklistTotal: {increment: items.length}} : {});
    const made = await tx.checklist.create({data: {...where, title, position: generateKeyBetween(last?.position ?? null, null)}, select: {id: true}});
    if (items.length) {
      let prev: string | null = null;
      await tx.checklistItem.createMany({
        data: items.map(text => ({checklistId: made.id, workspaceId: board.workspaceId, text, position: (prev = generateKeyBetween(prev, null))})),
      });
    }
    await activity(tx, ctx, 'checklist.created', meta(ctx, {checklistId: made.id, title}));
    return true;
  });
  return done ? DONE : NOTHING;
}

type FieldInfo = {id: number; name: string; type: string} | null;
type FieldRow = {textValue?: string | null; numberValue?: unknown; boolValue?: boolean | null; optionId?: number | null};

/** Does the stored value equal the one the action sets? (A number column may come back as a Decimal.) */
function sameValue(now: FieldRow, row: FieldRow): boolean {
  if (row.textValue !== undefined) return now.textValue === row.textValue;
  if (row.numberValue !== undefined) return now.numberValue !== null && now.numberValue !== undefined && Number(now.numberValue) === row.numberValue;
  if (row.boolValue !== undefined) return now.boolValue === row.boolValue;
  if (row.optionId !== undefined) return now.optionId === row.optionId;
  return false;
}

async function doSetField(ctx: Ctx, fieldId: number, value: string | number | boolean | null): Promise<Outcome> {
  const {db, board, cardId} = ctx;
  const field: FieldInfo = await once(ctx, `field:${fieldId}`, () =>
    db.customField.findFirst({where: {id: fieldId, boardId: board.id, workspaceId: board.workspaceId}, select: {id: true, name: true, type: true}}),
  );
  if (!field) return NOTHING;
  const row: {textValue?: string; numberValue?: number; boolValue?: boolean; optionId?: number} = {};
  if (value !== null) {
    // The field's type decides the value (it may have been changed since the flow was saved): a mismatch skips.
    if (field.type === 'text' && typeof value === 'string') row.textValue = value;
    else if (field.type === 'number' && typeof value === 'number') row.numberValue = value;
    else if (field.type === 'checkbox' && typeof value === 'boolean') row.boolValue = value;
    else if (field.type === 'dropdown' && typeof value === 'number') {
      const option = await once(ctx, `option:${fieldId}:${value}`, () =>
        db.customFieldOption.findFirst({where: {id: value, fieldId, workspaceId: board.workspaceId}, select: {id: true}}),
      );
      if (!option) return NOTHING;
      row.optionId = option.id;
    } else return NOTHING;
  }
  const clears = value === null;
  // Already so: no rev bump, no activity, not counted.
  const now = await db.cardFieldValue.findFirst({
    where: {cardId, fieldId, workspaceId: board.workspaceId},
    select: {textValue: true, numberValue: true, boolValue: true, optionId: true},
  });
  if (clears ? !now && field.type !== 'multi' : now && sameValue(now, row)) return NOTHING;
  const done = await inTx(ctx, async tx => {
    const rev = await bump(tx, board.id, board.workspaceId);
    await touch(tx, ctx, rev);
    const key = {cardId, fieldId};
    if (clears) {
      if (field.type === 'multi') await tx.cardFieldOption.deleteMany({where: {...key, workspaceId: board.workspaceId}});
      else await tx.cardFieldValue.deleteMany({where: {...key, workspaceId: board.workspaceId}});
    } else {
      const full = {textValue: null, numberValue: null, dateValue: null, boolValue: null, optionId: null, urlValue: null, personId: null, ...row};
      await tx.cardFieldValue.upsert({where: {cardId_fieldId: key}, create: {...key, workspaceId: board.workspaceId, ...full}, update: full});
    }
    await activity(tx, ctx, 'card.field_set', meta(ctx, {fieldId, name: field.name, cleared: clears}));
    return true;
  });
  return done ? DONE : NOTHING;
}

/**
 * The target of a `move_board`: a live board of the same workspace that the person the flow acts for (`createdBy`, the
 * last to save its settings) can still write on, AND this board, which they must still be able to write on too (a
 * seat lost, or made a viewer, since they saved it: the flow no longer moves cards out). Both read once per call.
 */
async function moveTarget(ctx: Ctx, boardId: number, laneId: number) {
  const {db, board, flow} = ctx;
  if (boardId === board.id || !flow.createdBy) return null;
  const actor = flow.createdBy;
  const writable = (a: Awaited<ReturnType<typeof boardAccess>>) => !!a && a.workspaceId === board.workspaceId && a.canWrite && !a.archived && !a.inbox;
  return once(ctx, `target:${boardId}:${laneId}`, async () => {
    const [source, access, lane] = await Promise.all([
      once(ctx, 'source-access', () => boardAccess(db, board.id, actor)),
      boardAccess(db, boardId, actor),
      db.lane.findFirst({where: {id: laneId, boardId, workspaceId: board.workspaceId, archivedAt: null}, select: {id: true}}),
    ]);
    if (!writable(source) || !writable(access) || !lane) return null;
    return {boardId, laneId, visibility: access!.visibility, inboxOf: null};
  });
}

async function doMoveBoard(ctx: Ctx, boardId: number, laneId: number): Promise<Outcome> {
  const {db, board, cardId} = ctx;
  const target = await moveTarget(ctx, boardId, laneId);
  if (!target) return NOTHING;
  const card = await db.card.findFirst({where: {id: cardId, boardId: board.id, workspaceId: board.workspaceId, archivedAt: null}, select: {laneId: true}});
  if (!card) return NOTHING;
  const out = await inTx(ctx, tx =>
    moveCardToBoard(tx, {
      workspaceId: board.workspaceId,
      cardId,
      srcBoard: board.id,
      fromLane: card.laneId,
      target,
      actorId: null,
      // On this board's row only (card-board-move.ts): the target board never learns this flow's name.
      meta: {flowId: ctx.flow.id, flowName: ctx.flow.name},
      position: async t => {
        const last = await t.card.findFirst({where: {workspaceId: board.workspaceId, laneId, archivedAt: null}, orderBy: [{position: 'desc'}, {id: 'desc'}], select: {position: true}});
        return generateKeyBetween(last?.position ?? null, null);
      },
    }),
  );
  if (!out) return NOTHING;
  // The card has left this board's flows (no cross-board chains, as the move-to-board route).
  ctx.gone = true;
  ctx.hooks.push(hookOf(ctx, {type: 'card.moved', fromListId: card.laneId, toListId: laneId}, boardId));
  return DONE;
}

/** The email goes from the `flow-events` job (never in a request): queued here with a key from our own ids. */
async function doEmail(ctx: Ctx): Promise<Outcome> {
  const url = siteConfig.siteUrl;
  if (!url) return NOTHING;
  const hour = epochHour();
  const data = {email: {flowId: ctx.flow.id, workspaceId: ctx.board.workspaceId, boardId: ctx.board.id, cardId: ctx.cardId, index: ctx.index, hour, by: ctx.by}};
  try {
    await sendJob(url, 'flow-events', data, {key: emailJobKey(ctx.flow.id, ctx.cardId, ctx.index, hour), label: `Flow email · flow ${ctx.flow.id}`});
    return DONE;
  } catch (err) {
    console.error(`flow ${ctx.flow.id}: mail action not queued: ${(err as Error).message}`);
    return NOTHING;
  }
}

async function perform(ctx: Ctx, action: FlowAction): Promise<Outcome> {
  switch (action.type) {
    case 'assign':
      return doAssign(ctx, action.userId);
    case 'unassign':
      return doUnassign(ctx, action.userId);
    case 'add_label':
      return doLabel(ctx, action.labelId, true);
    case 'remove_label':
      return doLabel(ctx, action.labelId, false);
    case 'comment':
      return doComment(ctx, action.body);
    case 'move':
      return doMove(ctx, action.laneId);
    case 'notify':
      return doNotify(ctx, action);
    case 'set_due':
      return doSetDue(ctx, action.days, action.hour);
    case 'set_priority':
      return doSetPriority(ctx, action.priority);
    case 'complete':
      return doComplete(ctx, action.done);
    case 'archive':
      return doArchive(ctx);
    case 'add_checklist':
      return doAddChecklist(ctx, action.title, action.items);
    case 'set_field':
      return doSetField(ctx, action.fieldId, action.value);
    case 'move_board':
      return doMoveBoard(ctx, action.boardId, action.laneId);
    case 'email':
      return doEmail(ctx);
  }
}

/** The facts conditions look at, for a batch of cards of this board, in ONE read (archived cards included). */
export async function cardFacts(db: PrismaClient, board: BoardInfo, cardIds: readonly number[]): Promise<Map<number, CardFacts>> {
  const rows = await db.card.findMany({
    where: {id: {in: [...cardIds]}, boardId: board.id, workspaceId: board.workspaceId},
    select: {
      id: true, priority: true, dueDate: true, completedAt: true,
      labels: {select: {labelId: true}, take: 50},
      members: {select: {userId: true}, take: MAX_ASSIGNEES},
    },
    take: cardIds.length,
  });
  return new Map(rows.map(r => [r.id, {id: r.id, priority: r.priority, dueDate: r.dueDate, completedAt: r.completedAt, labelIds: r.labels.map(l => l.labelId), userIds: r.members.map(m => m.userId)}]));
}

/**
 * Of `cardIds`, the ones that pass the flow's conditions right now: ONE read for the whole batch, only when a
 * condition is set (null = every card passes). An action only ever changes its own card, so checking them all up
 * front gives the same answer as checking each just before it runs.
 */
async function passing(db: PrismaClient, board: BoardInfo, cardIds: readonly number[], config: FlowConfig, today: string): Promise<Set<number> | null> {
  if (config.conditions.length === 0) return null;
  const facts = await cardFacts(db, board, cardIds);
  return new Set([...facts.values()].filter(card => matches(config.conditions, card, today)).map(card => card.id));
}

/** Does an event fire a flow with this trigger? (Same kind is already given: the flows were read by trigger kind.) */
export function eventMatches(trigger: Trigger, e: FlowEvent): boolean {
  switch (trigger.kind) {
    case 'card_created':
      return !trigger.laneId || e.laneId === trigger.laneId;
    case 'card_moved':
      return e.laneId === trigger.laneId && e.fromLaneId !== e.laneId;
    case 'label_added':
      return !trigger.labelId || e.labelId === trigger.labelId;
    case 'member_added':
      return !trigger.userId || e.userId === trigger.userId;
    default:
      return trigger.kind === e.kind;
  }
}

/** One run-log row (ids and codes only). */
export type RunRow = {cardId: number | null; status: 'ok' | 'skipped' | 'failed' | 'limit'; reason: string | null; actionsDone: number};

/**
 * Writes a batch of run-log rows and trims the flow's log to the newest RUN_LOG_SIZE, in ONE statement (the trim's
 * snapshot does not see the rows just inserted, so a flow holds at most RUN_LOG_SIZE plus one batch until its next
 * write). Never throws: the log must not fail a run.
 */
export async function writeRunLog(db: PrismaClient, board: BoardInfo, flowId: number, rows: readonly RunRow[]): Promise<void> {
  if (rows.length === 0) return;
  try {
    await db.$executeRaw`
      WITH ins AS (
        INSERT INTO flow_runs (workspace_id, board_id, flow_id, card_id, status, reason, actions_done)
        SELECT ${board.workspaceId}::int, ${board.id}::int, ${flowId}::int, NULLIF(x.card_id, 0), x.status, NULLIF(x.reason, ''), x.done
        FROM unnest(${rows.map(r => r.cardId ?? 0)}::int[], ${rows.map(r => r.status)}::text[], ${rows.map(r => r.reason ?? '')}::text[], ${rows.map(r => r.actionsDone)}::int[])
          AS x(card_id, status, reason, done)
        RETURNING 1
      )
      DELETE FROM flow_runs WHERE workspace_id = ${board.workspaceId}::int AND flow_id = ${flowId}::int AND id < (
        SELECT min(id) FROM (
          SELECT id FROM flow_runs WHERE workspace_id = ${board.workspaceId}::int AND flow_id = ${flowId}::int ORDER BY id DESC LIMIT ${RUN_LOG_SIZE}
        ) newest)`;
  } catch (err) {
    console.error(`flows: run log of flow ${flowId} not written: ${(err as Error).message}`);
  }
}

export type ApplyResult = {
  /** The first card not started because the deadline passed, the action budget was spent or `maxCards` ran; null = went through. */
  stoppedAt: number | null;
  /** It stopped because `maxCards` cards ran (a sweep's cap), not for time or budget. */
  capped: boolean;
  /** The month's flow runs ran out part-way. */
  spent: boolean;
  /** The run-log rows of this call (also written to `flow_runs`). */
  rows: RunRow[];
};

export type ApplyOptions = {
  /** Chains event flows for triggers this flow's actions fired. */
  onEvent?: (event: FlowEvent) => Promise<void>;
  /** Epoch ms: the job's time budget, checked between cards. */
  deadline?: number;
  /** The plan's runs a month (null = unlimited). */
  runLimit?: number | null;
  /** Who started it (never notified or emailed). */
  by?: number | null;
  /** The day `set_due` counts from (a button press: the presser's own day); default the UTC day. */
  dueToday?: string;
  /** Run at most this many cards (a sweep's cards left); the next card is `stoppedAt` with `capped`. */
  maxCards?: number;
};

/**
 * Runs ONE flow on the given cards (already known to be on the board). Used by the event runner, the card button and
 * the jobs. The deadline and the action budget are checked BETWEEN cards, never inside one, so a card is either fully
 * handled or not started: a card starts only while the budget covers all of the flow's actions.
 */
export async function applyFlow(
  db: PrismaClient,
  board: BoardInfo,
  flow: StoredFlow,
  kind: TriggerKind,
  cardIds: readonly number[],
  run: Run,
  options: ApplyOptions = {},
): Promise<ApplyResult> {
  const {onEvent, deadline, runLimit = null, by = null, maxCards} = options;
  const rows: RunRow[] = [];
  const config = readConfig(flow.config);
  if (!config) return {stoppedAt: null, capped: false, spent: false, rows};
  const fresh = cardIds.filter(cardId => !run.seen.has(`${flow.id}:${cardId}`));
  if (fresh.length === 0) return {stoppedAt: null, capped: false, spent: false, rows};
  const today = dayOf(new Date());
  const dueToday = options.dueToday ?? today;
  // A skipped card is logged only for a card button (the presser asked about THAT card); event flows and sweeps skip
  // many cards that were never meant for them, which would push real runs out of the last 50.
  const logSkips = kind === 'card_button';
  let ran = 0;
  let capped = false;
  const pass = await passing(db, board, fresh, config, today);
  const matching = pass ? fresh.filter(cardId => pass.has(cardId)).length : fresh.length;
  const runnable = maxCards === undefined ? matching : Math.min(matching, maxCards);
  // The month's flow runs (one per card this flow acts on), reserved in one statement; what is not used goes back.
  let left = await reserveFlowRuns(db, board.workspaceId, runnable, runLimit);
  let spent = false;
  let stoppedAt: number | null = null;
  const memo = new Map<string, Promise<unknown>>();
  const hooks: WebhookEventInput[] = [];
  try {
    for (const cardId of fresh) {
      const key = `${flow.id}:${cardId}`;
      if (run.seen.has(key)) continue;
      if (deadline !== undefined && Date.now() >= deadline) {
        stoppedAt = cardId;
        break;
      }
      if (pass && !pass.has(cardId)) {
        run.seen.add(key);
        if (logSkips) rows.push({cardId, status: 'skipped', reason: 'conditions', actionsDone: 0});
        continue;
      }
      if (maxCards !== undefined && ran >= maxCards) {
        stoppedAt = cardId;
        capped = true;
        break;
      }
      if (run.budget.left < config.actions.length) {
        rows.push({cardId, status: 'skipped', reason: 'budget', actionsDone: 0});
        stoppedAt = cardId;
        break;
      }
      // The plan's runs for this month are used up: the rest waits for next month (like Trello's command runs).
      if (left <= 0) {
        spent = true;
        rows.push({cardId, status: 'limit', reason: 'runs_spent', actionsDone: 0});
        break;
      }
      left--;
      ran++;
      run.seen.add(key);
      const ctx: Ctx = {db, board, cardId, flow: {id: flow.id, name: flow.name, createdBy: flow.createdBy ?? null}, kind, run, by, dueToday, index: 0, gone: false, memo, hooks};
      let done = 0;
      let failed = false;
      for (const [index, action] of config.actions.entries()) {
        // A chained flow may have spent the shared budget part-way through this card; an archive or a move to
        // another board ends what this flow can still do to it.
        if (run.budget.left <= 0 || ctx.gone) break;
        run.budget.left--;
        ctx.index = index;
        try {
          const out = await perform(ctx, action);
          if (out.changed) done++;
          if (onEvent) for (const ev of out.events ?? []) await onEvent(ev);
        } catch (err) {
          // Words for the log only: never the card text, never a secret.
          console.error(`flow ${flow.id} ${action.type} failed: ${(err as Error).message}`);
          failed = true;
          break;
        }
      }
      rows.push({cardId, status: failed ? 'failed' : 'ok', reason: failed ? 'error' : null, actionsDone: done});
    }
  } finally {
    if (left > 0) await releaseUnused(db, board.workspaceId, left);
    // Already background work (after the answer, a job, or a button's own request): one call each for the batch.
    // Never throw.
    await queueWebhookInputs(db, hooks);
    await writeRunLog(db, board, flow.id, rows);
  }
  if (spent) console.warn(`flows: workspace ${board.workspaceId} has used this month's flow runs`);
  return {stoppedAt, capped, spent, rows};
}

/**
 * The chain runner for a job or button run: events a card's actions fire start event flows with that CARD's budget,
 * one per card for the whole run (MAX_ACTIONS_PER_RUN, the flow's own actions included), never a new one per event.
 */
export function perCardChain(db: PrismaClient, run: Run, ownActions: number): (ev: FlowEvent) => Promise<void> {
  const budgets = new Map<number, {left: number}>();
  return ev => {
    let budget = budgets.get(ev.cardId);
    if (!budget) budgets.set(ev.cardId, (budget = {left: Math.max(0, MAX_ACTIONS_PER_RUN - ownActions)}));
    return runFlows(db, [ev], {depth: 1, seen: run.seen, budget});
  };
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
    // Most card changes (a comment, a label, a tick) happen on boards with no flow for them: one indexed read
    // (flows(board_id, trigger_kind, enabled)) settles that, and the plan and board are read only when a flow is there.
    const flows = await db.flow.findMany({
      where: {boardId: first.boardId, workspaceId: first.workspaceId, triggerKind: first.kind, enabled: true},
      select: {id: true, name: true, config: true, createdBy: true},
      orderBy: {id: 'asc'},
      take: MAX_FLOWS_PER_BOARD,
    });
    if (flows.length === 0) return;
    const [allowed, board] = await Promise.all([mayRun(db, first.workspaceId), loadBoard(db, first.boardId, first.workspaceId)]);
    if (!allowed || !board) return;
    const next = {...run, depth: run.depth + 1};
    // An archived card is what a "card archived" flow is about; every other trigger needs the card still open.
    const archivedToo = first.kind === 'card_archived';
    let skipped = 0;
    for (let at = 0; at < events.length; at += MAX_EVENT_CARDS) {
      const batch = events.slice(at, at + MAX_EVENT_CARDS);
      if (run.budget.left <= 0) {
        skipped += batch.length;
        continue;
      }
      // The cards must still be on this board (one read per slice).
      const live = await db.card.findMany({
        where: {id: {in: batch.map(e => e.cardId)}, boardId: first.boardId, workspaceId: first.workspaceId, ...(archivedToo ? {} : {archivedAt: null})},
        select: {id: true},
        take: MAX_EVENT_CARDS,
      });
      const onBoard = new Set(live.map(c => c.id));
      for (const flow of flows) {
        const config = readConfig(flow.config);
        if (!config || config.trigger.kind !== first.kind) continue;
        const trigger = config.trigger;
        const hits = batch.filter(e => onBoard.has(e.cardId) && eventMatches(trigger, e));
        if (hits.length === 0) continue;
        // One cause per batch: a route's events all come from one person (or none).
        const by = hits[0]!.actorId ?? null;
        const ids = [...new Set(hits.map(e => e.cardId))];
        const out = await applyFlow(db, board, flow, first.kind, ids, run, {onEvent: ev => runFlows(db, [ev], next), runLimit: allowed.runLimit, by});
        if (out.stoppedAt !== null) skipped += ids.length - ids.indexOf(out.stoppedAt);
      }
    }
    // Ids and counts only: never card text.
    if (skipped) console.warn(`flows: action budget spent on board ${first.boardId}, ${skipped} card run(s) left out`);
  } catch (err) {
    console.error(`flows: ${(err as Error).message}`);
  }
}
