import type {PrismaClient} from '../generated/prisma/client';
import {JobRejected, runsJobsLocally, sendJob} from '../platform/background';
import {EVENT_KINDS} from './flows/config';
import {type FlowEvent, runFlows} from './flows/engine';
import {runFlowEmail} from './flows/mailer';
import {readSweep, runSweepPage} from './jobs/flows';
import {withLiveEvents} from './live';
import {NOTIFY_RETRY_LIST, notifyOrThrow, type NotifyCall} from './notifications';

/** What it needs of a Hono context: its `executionCtx` (whose getter throws when there is none). */
export type WithExecutionCtx = {readonly executionCtx: {waitUntil(promise: Promise<unknown>): void}; readonly req?: {readonly url: string}};

/** Stable codes in the log, so a failure after the answer can be searched for (OPS-8). */
export const AFTER_RESPONSE_FAILED = 'E_AFTER_RESPONSE_FAILED';
export const AFTER_RESPONSE_LOST = 'E_AFTER_RESPONSE_LOST';

/** A job that does the same work again, sent when the work after the answer throws (the platform retries it). */
export type RetryJob = {url: string; list: string; data: unknown; key?: string};

const reason = (err: unknown) => (err instanceof JobRejected ? err.code : err instanceof Error ? err.message : String(err));

/**
 * Work a route does AFTER its write has committed that the answer does not need: notifications, watcher emails,
 * Flows. On the Worker it runs after the answer is sent (`waitUntil`), so the person is not kept waiting for its
 * round trips (performance.md › Worker budgets: "Work after the answer"). Never throws into the route.
 *
 * A failure is logged with the stable code `E_AFTER_RESPONSE_FAILED` and the label. With `retry`, the same work is
 * then sent as a background job, which the platform retries and shows in the Jobs tab; when even that is refused the
 * log says `E_AFTER_RESPONSE_LOST`. Sending the job also happens after the answer: the request is never slower.
 *
 * Without an execution context (tests, in-process `backend()` calls from a page) it runs before answering, as
 * it always did: nothing is left running unawaited.
 */
export async function afterResponse(c: WithExecutionCtx, label: string, work: () => Promise<unknown>, retry?: RetryJob): Promise<void> {
  const url = c.req?.url ?? null;
  const guarded = async () => {
    const started = Date.now();
    try {
      // What this work changes (Flows moving cards, notifications) is published when it is done (PERF-1, live.ts).
      await withLiveEvents(url, work);
    } catch (err) {
      // Words for the log only: never card text, never a secret.
      console.error(`[after-response] ${AFTER_RESPONSE_FAILED} ${label} after ${Date.now() - started} ms: ${reason(err)}`);
      if (!retry) return;
      try {
        await sendJob(retry.url, retry.list, retry.data, retry.key ? {key: retry.key} : {});
        console.warn(`[after-response] ${label}: sent to the ${retry.list} job list to be tried again`);
      } catch (sendErr) {
        console.error(`[after-response] ${AFTER_RESPONSE_LOST} ${label}: not sent to ${retry.list} (${reason(sendErr)})`);
      }
    }
  };
  let ctx: {waitUntil(promise: Promise<unknown>): void} | undefined;
  try {
    ctx = c.executionCtx;
  } catch {
    ctx = undefined;
  }
  if (ctx) ctx.waitUntil(guarded());
  else await guarded();
}

/* ------------------------------- Notifications after the answer ------------------------------- */

/**
 * Notifications after the answer (OPS-8). `compute` works out who hears about it (its reads run after the answer
 * too) and returns the `notify` calls; each runs with `notifyOrThrow`. A call that fails is sent, on its own, to the
 * `notify-retry` job list, which the platform retries (one call per job, so a retry never repeats a call that
 * succeeded). A failure in `compute` itself is logged with `E_AFTER_RESPONSE_FAILED` and not retried.
 */
export async function notifyAfterResponse(
  c: WithExecutionCtx & {readonly req: {readonly url: string}},
  db: PrismaClient,
  label: string,
  compute: () => Promise<NotifyCall[]> | NotifyCall[],
): Promise<void> {
  const url = c.req.url;
  await afterResponse(c, label, async () => {
    const calls = (await compute()).filter(x => x.userIds.length > 0);
    const results = await Promise.allSettled(calls.map(x => notifyOrThrow(db, x.userIds, x.input)));
    const failed = calls.filter((_, i) => results[i]!.status === 'rejected');
    if (failed.length === 0) return;
    console.error(`[after-response] ${AFTER_RESPONSE_FAILED} ${label}: ${failed.length} notification call(s) failed; sending them to ${NOTIFY_RETRY_LIST}`);
    for (const call of failed) {
      try {
        await sendJob(url, NOTIFY_RETRY_LIST, call, {label: `Notify · ${call.input.kind}`});
      } catch (err) {
        console.error(`[after-response] ${AFTER_RESPONSE_LOST} ${label}: not sent to ${NOTIFY_RETRY_LIST} (${reason(err)})`);
      }
    }
  });
}

/* ------------------------------- Flows after the answer ------------------------------- */

/** The job list that runs Flows for a large batch of card events (a bulk move) on the platform's job runner. */
export const FLOW_EVENTS_LIST = 'flow-events';
/** Up to this many events run right after the answer, as before (one slice of the engine, a card create of 20). */
export const INLINE_FLOW_EVENTS = 20;
/** The most events one job carries (a bulk action touches at most 50 cards). */
export const MAX_FLOW_EVENTS = 50;

const FLOW_EVENT_KINDS = new Set<FlowEvent['kind']>(EVENT_KINDS);
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * Runs Flows for events that just committed, after the answer. A large batch (a bulk move of up to 50 cards, which may
 * spend up to MAX_ACTIONS_PER_BATCH = 300 actions) goes to the `flow-events` job list on the live site instead of
 * `waitUntil`: the platform gives it a full 60 s run, retries it if the run is cut, and the owner sees it in the Jobs
 * tab. It is sent only when the board has an enabled flow for this trigger, so ordinary bulk moves spend none of the
 * site's job sends. A refused send runs the flows here, as before. In the Preview and locally it always runs here.
 * Every route that fires a trigger (flows-expansion.md "Triggers") calls this; with no enabled flow of that kind on
 * the board, `runFlows` stops after one indexed read.
 */
export async function flowsAfterResponse(
  c: WithExecutionCtx & {readonly req: {readonly url: string}},
  db: PrismaClient,
  events: readonly FlowEvent[]
): Promise<void> {
  const first = events[0];
  if (!first) return;
  if (events.length <= INLINE_FLOW_EVENTS || runsJobsLocally()) {
    await afterResponse(c, 'flows', () => runFlows(db, events));
    return;
  }
  const url = c.req.url;
  await afterResponse(c, 'flows', async () => {
    const any = await db.flow.findFirst({
      where: {boardId: first.boardId, workspaceId: first.workspaceId, triggerKind: first.kind, enabled: true},
      select: {id: true},
    });
    if (!any) return;
    for (let at = 0; at < events.length; at += MAX_FLOW_EVENTS) {
      const part = events.slice(at, at + MAX_FLOW_EVENTS);
      try {
        await sendJob(url, FLOW_EVENTS_LIST, {events: part}, {label: `Flows · ${part.length} cards on board ${first.boardId}`});
      } catch (err) {
        console.warn(`[after-response] flows: job not accepted (${reason(err)}); running them here instead`);
        await runFlows(db, part);
      }
    }
  });
}

/** Reads a `flow-events` job's data: null when it is not a list of 1..MAX_FLOW_EVENTS events of one board and kind. */
export function readFlowEvents(data: unknown): FlowEvent[] | null {
  const raw = (data as {events?: unknown} | null)?.events;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_FLOW_EVENTS) return null;
  const out: FlowEvent[] = [];
  for (const e of raw as Record<string, unknown>[]) {
    if (!e || typeof e !== 'object') return null;
    const {kind, workspaceId, boardId, cardId, laneId, fromLaneId, labelId, userId, actorId} = e;
    if (!FLOW_EVENT_KINDS.has(kind as FlowEvent['kind']) || !isId(workspaceId) || !isId(boardId) || !isId(cardId)) return null;
    if (!(laneId === 0 || isId(laneId))) return null;
    if (fromLaneId !== undefined && !isId(fromLaneId)) return null;
    if (labelId !== undefined && !isId(labelId)) return null;
    if (userId !== undefined && !isId(userId)) return null;
    if (actorId !== undefined && actorId !== null && !isId(actorId)) return null;
    out.push({
      kind: kind as FlowEvent['kind'], workspaceId, boardId, cardId, laneId: laneId as number,
      ...(fromLaneId !== undefined ? {fromLaneId} : {}),
      ...(labelId !== undefined ? {labelId} : {}),
      ...(userId !== undefined ? {userId} : {}),
      ...(actorId !== undefined ? {actorId: actorId as number | null} : {}),
    });
  }
  const first = out[0]!;
  if (out.some(e => e.boardId !== first.boardId || e.workspaceId !== first.workspaceId || e.kind !== first.kind)) return null;
  return out;
}

/**
 * The `flow-events` handler. Three kinds of data (flows-expansion.md "Jobs"): card events (the same engine, bounded
 * the same way: its budget is sized to the events), a board-button or schedule sweep page, and one email action.
 */
export async function runFlowEventsJob(db: PrismaClient, data: unknown): Promise<void> {
  if (data && typeof data === 'object' && 'sweep' in data) {
    const sweep = readSweep(data);
    if (!sweep) return void console.warn('flow-events: sweep data is not valid; skipped');
    await runSweepPage(db, sweep);
    return;
  }
  if (data && typeof data === 'object' && 'email' in data) {
    await runFlowEmail(db, data);
    return;
  }
  const events = readFlowEvents(data);
  if (!events) {
    console.warn('flow-events: job data is not a list of card events; skipped');
    return;
  }
  await runFlows(db, events);
}
