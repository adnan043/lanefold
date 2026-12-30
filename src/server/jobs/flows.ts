import type {PrismaClient} from '../../generated/prisma/client';
import {sendJob} from '../../platform/background';
import {config as siteConfig} from '../../platform/config';
import {getEntitlements} from '../entitlements';
import {readConfig} from '../flows/config';
import {applyFlow, type BoardInfo, type FlowEvent, loadBoard, MAX_ACTIONS_PER_RUN, mayRun, newRun, runFlows, writeRunLog} from '../flows/engine';
import {duePeriod} from '../flows/schedule';

/**
 * The scheduled Flows: `daily_due` flows ("a card is due in N days"), `schedule` flows (every week / month, item 11) and
 * the board-button and schedule SWEEPS (docs/product/features/flows-expansion.md).
 *
 * Daily due: scheduled hourly in background.json; every flow is CLAIMED once per UTC day (`flows.last_run_on`, one
 * conditional update), so a repeat or a retry never runs it twice. A run that reaches its time budget stops BETWEEN
 * cards and records the last card it finished (`flows.resume_after`); the next hourly run that day claims that position
 * (one conditional update again) and goes on from the next card, so no card is skipped and none runs twice. The same
 * happens when a flow has more than CARDS_PER_FLOW due cards. A flow claimed but not finished because the process died
 * (no position recorded) is not retried that day: at most once beats twice for comments and notifications.
 * Bounded: FLOWS_PER_PAGE flows per page, CARDS_PER_FLOW cards per flow and run, MAX_PAGES pages, a time budget.
 *
 * Schedules: the same hourly run claims each due period (`last_run_on` = the period's slot day, schedule.ts) and starts
 * a sweep. Sweeps: one page of SWEEP_PAGE open cards at a time from the `flow-events` job list, each page claimed by a
 * compare-and-set on the flow's cursor (`resume_after`) BEFORE it runs, so a retried job never runs a page twice; the
 * next page is the next job. At most SWEEP_MAX cards acted on per sweep and SWEEP_SCAN cards looked at.
 */

export const FLOWS_LIST = 'flows-daily';
export const FLOW_EVENTS = 'flow-events';
const FLOWS_PER_PAGE = 20;
const CARDS_PER_FLOW = 200;
const MAX_PAGES = 10;
const TIME_BUDGET_MS = 40_000;
/** Cards a board button or schedule acts on, at most, per run. */
export const SWEEP_MAX = 200;
/** Cards one sweep job reads and runs. */
export const SWEEP_PAGE = 50;
/** Cards a sweep looks at in all (pages of cards that fail the conditions count too). */
export const SWEEP_SCAN = 1000;
/** A sweep whose heartbeat (`flows.sweep_at`) is older than this is treated as dead: a new one may start. */
export const SWEEP_STALE_MS = 10 * 60_000;
/** Schedules one hourly run starts, at most (the rest next hour, still inside the slot's window). */
const SCHEDULES_PER_RUN = 200;

export const dayString = (d: Date) => d.toISOString().slice(0, 10);
const dayDate = (s: string) => new Date(`${s}T00:00:00.000Z`);
export const addDays = (day: string, n: number) => dayString(new Date(dayDate(day).getTime() + n * 86_400_000));

/** `cardsPerFlow`: tests only (a small page shows the resume path without hundreds of cards). */
export async function runDailyFlows(
  db: PrismaClient,
  now: Date = new Date(),
  {cardsPerFlow = CARDS_PER_FLOW}: {cardsPerFlow?: number} = {}
): Promise<{claimed: number; cards: number; schedules: number}> {
  const today = dayString(now);
  const todayDate = dayDate(today);
  const deadline = Date.now() + TIME_BUDGET_MS;
  let cursor = 0;
  let claimed = 0;
  let cards = 0;
  // Not run yet today, or stopped part-way today with a recorded position.
  const due = [{lastRunOn: null}, {lastRunOn: {lt: todayDate}}, {lastRunOn: todayDate, resumeAfter: {not: null}}];
  for (let page = 0; page < MAX_PAGES && Date.now() < deadline; page++) {
    const flows = await db.flow.findMany({
      where: {triggerKind: 'daily_due', enabled: true, id: {gt: cursor}, OR: due},
      select: {id: true, name: true, config: true, boardId: true, workspaceId: true, lastRunOn: true, resumeAfter: true, createdBy: true},
      orderBy: {id: 'asc'},
      take: FLOWS_PER_PAGE,
    });
    if (flows.length === 0) break;
    cursor = flows.at(-1)!.id;
    for (const flow of flows) {
      if (Date.now() >= deadline) return {claimed, cards, schedules: 0};
      const config = readConfig(flow.config);
      if (!config || config.trigger.kind !== 'daily_due') continue;
      const resuming = flow.lastRunOn !== null && dayString(flow.lastRunOn) === today && flow.resumeAfter !== null;
      // The claim: whoever flips last_run_on from an older day to today owns this day's run; a run stopped part-way
      // today is owned by whoever takes its recorded position (set back to null while it runs).
      const won = resuming
        ? await db.flow.updateMany({where: {id: flow.id, enabled: true, lastRunOn: todayDate, resumeAfter: flow.resumeAfter}, data: {resumeAfter: null}})
        : await db.flow.updateMany({
            where: {id: flow.id, enabled: true, OR: [{lastRunOn: null}, {lastRunOn: {lt: todayDate}}]},
            data: {lastRunOn: todayDate, resumeAfter: null},
          });
      if (!won.count) continue;
      claimed++;
      const after = resuming ? flow.resumeAfter! : 0;
      try {
        const [ent, board] = await Promise.all([getEntitlements(db, flow.workspaceId), loadBoard(db, flow.boardId, flow.workspaceId)]);
        if (!ent || !ent.features.flows || ent.readOnly || !board) continue;
        const rows = await db.card.findMany({
          where: {
            workspaceId: flow.workspaceId,
            boardId: board.id,
            dueDate: dayDate(addDays(today, config.trigger.dueInDays)),
            completedAt: null,
            archivedAt: null,
            id: {gt: after},
            ...(config.trigger.laneId ? {laneId: config.trigger.laneId} : {}),
          },
          select: {id: true},
          orderBy: {id: 'asc'},
          take: cardsPerFlow,
        });
        if (rows.length === 0) continue;
        // One run per flow, its budget exactly this flow's actions on these cards. A move that chains card_moved
        // flows gives that chain its OWN budget (the size one card's user action gets), so a chain can never spend
        // what the remaining due cards need; the `seen` memory is shared to stop loops. Should the budget still run
        // short, applyFlow returns the card it stopped at and the position is recorded below, like a deadline stop.
        const run = newRun(0, rows.length * config.actions.length);
        const chain = (ev: FlowEvent) => runFlows(db, [ev], {depth: 1, seen: run.seen, budget: {left: MAX_ACTIONS_PER_RUN}});
        const {stoppedAt} = await applyFlow(db, board, flow, 'daily_due', rows.map(r => r.id), run, {onEvent: chain, deadline, runLimit: ent.limits.flowRunsPerMonth});
        // Cards are in id order: everything before the one it stopped at is done. A full page may have more after it.
        const resumeAfter = stoppedAt !== null ? stoppedAt - 1 : rows.length === cardsPerFlow ? rows.at(-1)!.id : null;
        cards += stoppedAt !== null ? rows.findIndex(r => r.id === stoppedAt) : rows.length;
        if (resumeAfter !== null) {
          await db.flow.updateMany({where: {id: flow.id, lastRunOn: todayDate, resumeAfter: null}, data: {resumeAfter}});
        }
      } catch (err) {
        console.error(`flows-daily ${flow.id}: ${(err as Error).message}`);
      }
    }
    if (flows.length < FLOWS_PER_PAGE) break;
  }
  const schedules = Date.now() < deadline ? await startSchedules(db, now) : 0;
  return {claimed, cards, schedules};
}

/* ------------------------------------------------------------------ schedules */

/** Claims every schedule whose period is due (one conditional update each) and sends its first sweep page. */
export async function startSchedules(db: PrismaClient, now: Date = new Date()): Promise<number> {
  const flows = await db.flow.findMany({
    where: {triggerKind: 'schedule', enabled: true},
    select: {id: true, workspaceId: true, config: true, lastRunOn: true, resumeAfter: true, sweepAt: true},
    orderBy: {id: 'asc'},
    take: SCHEDULES_PER_RUN,
  });
  let started = 0;
  for (const flow of flows) {
    const config = readConfig(flow.config);
    if (!config || config.trigger.kind !== 'schedule') continue;
    const period = duePeriod(config.trigger, now, flow.lastRunOn);
    if (!period) continue;
    // The claim: this period (last_run_on to its day) AND the sweep slot (resume_after null, or a dead sweep).
    const stale = new Date(now.getTime() - SWEEP_STALE_MS);
    const won = await db.flow.updateMany({
      where: {
        id: flow.id, workspaceId: flow.workspaceId, enabled: true,
        OR: [{lastRunOn: null}, {lastRunOn: {lt: dayDate(period)}}],
        AND: [{OR: [{resumeAfter: null}, {sweepAt: null}, {sweepAt: {lt: stale}}]}],
      },
      data: {lastRunOn: dayDate(period), resumeAfter: 0, sweepAt: now},
    });
    if (!won.count) continue;
    const sent = await sendSweep(db, {flowId: flow.id, workspaceId: flow.workspaceId, after: 0, left: SWEEP_MAX, scanned: 0, by: null, token: `s${period}`});
    if (sent) started++;
    // Not accepted: the period is given back so the next hourly run tries again (still inside the slot's window).
    else await db.flow.updateMany({where: {id: flow.id, lastRunOn: dayDate(period), resumeAfter: 0}, data: {lastRunOn: flow.lastRunOn, resumeAfter: null, sweepAt: null}});
  }
  return started;
}

/* ------------------------------------------------------------------- sweeps */

export type Sweep = {
  flowId: number;
  workspaceId: number;
  /** The cursor this page starts after (card id); the flow's `resume_after` must equal it to claim the page. */
  after: number;
  /** Cards it may still act on. */
  left: number;
  /** Cards looked at so far. */
  scanned: number;
  /** Who pressed the board button (never notified or emailed); null for a schedule. */
  by: number | null;
  /** One sweep's id (the job keys). */
  token: string;
};

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 2_147_483_647;
const isCount = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;

/** Reads a sweep job's data; null when it is not one this code sent. */
export function readSweep(data: unknown): Sweep | null {
  const s = (data as {sweep?: unknown} | null)?.sweep as Record<string, unknown> | undefined;
  if (!s || typeof s !== 'object') return null;
  if (!isId(s.flowId) || !isId(s.workspaceId) || !isCount(s.after, 2_147_483_647) || !isCount(s.left, SWEEP_MAX) || !isCount(s.scanned, SWEEP_SCAN)) return null;
  if (!(s.by === null || isId(s.by)) || typeof s.token !== 'string' || !/^[A-Za-z0-9-]{1,40}$/.test(s.token)) return null;
  return {flowId: s.flowId, workspaceId: s.workspaceId, after: s.after, left: s.left, scanned: s.scanned, by: s.by as number | null, token: s.token};
}

/** Sends one sweep page to the `flow-events` list. False when the platform did not take it (logged). */
export async function sendSweep(db: PrismaClient, sweep: Sweep): Promise<boolean> {
  const url = siteConfig.siteUrl;
  if (!url) return false;
  try {
    await sendJob(url, FLOW_EVENTS, {sweep}, {key: `flow-sweep-${sweep.flowId}-${sweep.token}-${sweep.after}`, label: `Flows · sweep of flow ${sweep.flowId}`});
    return true;
  } catch (err) {
    console.error(`flows: sweep page of flow ${sweep.flowId} not sent: ${(err as Error).message}`);
    return false;
  }
}

/** Ends a sweep: the cursor and heartbeat go back to null (only while it is still this sweep's cursor). */
async function endSweep(db: PrismaClient, sweep: Sweep, at: number): Promise<void> {
  await db.flow.updateMany({where: {id: sweep.flowId, workspaceId: sweep.workspaceId, resumeAfter: at}, data: {resumeAfter: null, sweepAt: null}});
}

/**
 * One sweep page: claim it, run the flow on up to SWEEP_PAGE open cards of its scope (by id), then send the next page
 * or end the sweep. Ends with a run-log row when it stops early (`limit` / runs_spent, `skipped` / cap).
 */
export async function runSweepPage(db: PrismaClient, sweep: Sweep): Promise<{acted: number; next: boolean}> {
  const flow = await db.flow.findFirst({
    where: {id: sweep.flowId, workspaceId: sweep.workspaceId, enabled: true, triggerKind: {in: ['board_button', 'schedule']}},
    select: {id: true, name: true, config: true, boardId: true, workspaceId: true, resumeAfter: true, createdBy: true},
  });
  if (!flow || flow.resumeAfter !== sweep.after) return {acted: 0, next: false};
  const config = readConfig(flow.config);
  const [allowed, board] = await Promise.all([mayRun(db, flow.workspaceId), loadBoard(db, flow.boardId, flow.workspaceId)]);
  if (!config || (config.trigger.kind !== 'board_button' && config.trigger.kind !== 'schedule') || !allowed || !board) {
    await endSweep(db, sweep, sweep.after);
    return {acted: 0, next: false};
  }
  const laneId = config.trigger.laneId;
  const cards = await db.card.findMany({
    where: {workspaceId: flow.workspaceId, boardId: board.id, archivedAt: null, id: {gt: sweep.after}, ...(laneId ? {laneId} : {})},
    select: {id: true},
    orderBy: {id: 'asc'},
    take: Math.min(SWEEP_PAGE, sweep.left),
  });
  if (cards.length === 0) {
    await endSweep(db, sweep, sweep.after);
    return {acted: 0, next: false};
  }
  const last = cards.at(-1)!.id;
  // The claim (compare and set on the cursor): a retried or duplicated job finds the cursor moved on and stops.
  const claim = await db.flow.updateMany({where: {id: flow.id, workspaceId: flow.workspaceId, resumeAfter: sweep.after}, data: {resumeAfter: last, sweepAt: new Date()}});
  if (!claim.count) return {acted: 0, next: false};
  const run = newRun(0, cards.length * config.actions.length);
  const chain = (ev: FlowEvent) => runFlows(db, [ev], {depth: 1, seen: run.seen, budget: {left: MAX_ACTIONS_PER_RUN}});
  const out = await applyFlow(db, board, flow, config.trigger.kind, cards.map(c => c.id), run, {onEvent: chain, runLimit: allowed.runLimit, by: sweep.by});
  const acted = out.rows.filter(r => r.status === 'ok' || r.status === 'failed').length;
  const left = sweep.left - acted;
  const scanned = sweep.scanned + cards.length;
  const more = cards.length === Math.min(SWEEP_PAGE, sweep.left);
  if (out.spent || left <= 0 || scanned >= SWEEP_SCAN || !more) {
    // Stopped at the cap with more cards in scope: say so in the log (the limit row is written by applyFlow).
    if (!out.spent && more && (left <= 0 || scanned >= SWEEP_SCAN)) await writeRunLog(db, board as BoardInfo, flow.id, [{cardId: null, status: 'skipped', reason: 'cap', actionsDone: 0}]);
    await endSweep(db, sweep, last);
    return {acted, next: false};
  }
  const next: Sweep = {...sweep, after: last, left, scanned};
  if (!(await sendSweep(db, next))) await endSweep(db, sweep, last);
  return {acted, next: true};
}

/**
 * Starts a board button's sweep (the run route): takes the flow's sweep slot (one conditional update; a live sweep
 * answers false) and sends its first page. False = one is already running.
 */
export async function startSweep(db: PrismaClient, flow: {id: number; workspaceId: number}, by: number, now = new Date()): Promise<'started' | 'running' | 'not_sent'> {
  const stale = new Date(now.getTime() - SWEEP_STALE_MS);
  const won = await db.flow.updateMany({
    where: {id: flow.id, workspaceId: flow.workspaceId, OR: [{resumeAfter: null}, {sweepAt: null}, {sweepAt: {lt: stale}}]},
    data: {resumeAfter: 0, sweepAt: now},
  });
  if (!won.count) return 'running';
  const token = `b${now.getTime().toString(36)}`;
  if (await sendSweep(db, {flowId: flow.id, workspaceId: flow.workspaceId, after: 0, left: SWEEP_MAX, scanned: 0, by, token})) return 'started';
  await db.flow.updateMany({where: {id: flow.id, workspaceId: flow.workspaceId, resumeAfter: 0}, data: {resumeAfter: null, sweepAt: null}});
  return 'not_sent';
}
