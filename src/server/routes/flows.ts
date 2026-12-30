import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {Prisma, type PrismaClient} from '../../generated/prisma/client';
import {audit} from '../../platform/auth';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {BOARD_LOCK_TIMEOUT} from '../board-rev';
import {boardReadable} from '../board-access-via';
import {isDemoViewer} from '../demo-guard';
import {getEntitlements} from '../entitlements';
import {FIELD_LIMITS, FIELD_ORDER, fieldCols, fieldShape} from '../field-shapes';
import {flowRunsUsed} from '../flows/runs';
import {conditionsWhere} from '../flows/conditions';
import {
  crossRules,
  type Errors,
  type FlowAction,
  type FlowConfig,
  type FlowProblem,
  MAX_ACTIONS,
  MAX_BUTTONS,
  MAX_FLOWS_PER_BOARD,
  parseActions,
  parseConditions,
  parseName,
  parseTrigger,
  readConfig,
  SETTABLE_FIELD_TYPES,
  SWEEP_KINDS,
  type Trigger,
} from '../flows/config';
import {applyFlow, type FlowEvent, MAX_ACTIONS_PER_RUN, newRun, presserDay, runFlows} from '../flows/engine';
import {nextSlot, startPeriod} from '../flows/schedule';
import {startSweep, SWEEP_MAX} from '../jobs/flows';
import {PERMISSIONS} from '../permissions';
import {dbLimited} from '../soft-limit';
import {idOf, invalid, objectOf} from '../validation';
import {boardAccess, boardReachable, notFound} from '../workspaces';
import {noStore} from './boards';

/**
 * Flows (board automations), Phase 7 + roadmap item 11: the builder's routes (docs/product/flows-api.md,
 * docs/product/features/flows-expansion.md). Mounted ONCE at `/` in `app.ts`.
 *
 *   GET    /boards/:id/flows    this board's flows + the workspace's flow runs this month      (board admin)
 *   POST   /boards/:id/flows    create one                                                      (board admin)
 *   PATCH  /flows/:id           change name, switch, trigger, conditions or actions             (board admin)
 *   DELETE /flows/:id                                                                           (board admin)
 *   GET    /flows/:id/runs      the run log: last 50                                            (board admin)
 *   GET    /boards/:id/buttons  the board's enabled card and board buttons                      (write access)
 *   POST   /flows/:id/run       press a button: {cardId} for a card button, {} for a board one  (write access)
 *
 * Guards: withViewer, requireAuth, (requirePermission('board:flows') for the builder), withDb, then board access (the
 * visitor's workspace membership is IN its query: another workspace's board or flow is a 404) and board ADMIN (403)
 * or WRITE (403) for buttons. Writes also refuse the store's demo admin, an archived board and a read-only workspace.
 */

type Refusal = {status: 403 | 404 | 409; body: ReturnType<typeof problem>};
const refuse = (status: Refusal['status'], error: string, message: string): Refusal => ({status, body: problem(error, message)});
const refused = (r: object): r is Refusal => 'status' in r;

type BoardCtx = {boardId: number; workspaceId: number; visibility: string};

/** Why nothing may be written on this board now: archived, or its workspace is read-only (null: it may). */
function closedFor(archived: boolean, ent: {readOnly: boolean} | null): Refusal | null {
  if (archived) return refuse(409, 'board_archived', 'This board is archived.');
  if (ent?.readOnly) return refuse(409, 'workspace_read_only', 'This workspace is read-only until its plan limits are fixed.');
  return null;
}

/** The board and the right to manage its flows (`write`: also open, workspace not read-only). `need` = admin or write. */
async function boardFor(
  db: PrismaClient, userId: number, boardId: number | undefined, write: boolean, need: 'admin' | 'write' = 'admin', what: 'board' | 'flow' = 'board',
): Promise<Refusal | BoardCtx> {
  const access = boardId ? await boardAccess(db, boardId, userId) : null;
  // A flow's route says "No such flow." whether the flow or its board is out of reach (one answer, one message).
  if (!boardId || !access || access.inbox) return refuse(404, 'not_found', what === 'flow' ? 'No such flow.' : 'No such board.');
  if (need === 'admin' ? !access.canAdmin : !access.canWrite) return refuse(403, 'forbidden', 'You do not have access to this.');
  if (write) {
    const closed = closedFor(access.archived, access.archived ? null : await getEntitlements(db, access.workspaceId));
    if (closed) return closed;
  }
  return {boardId, workspaceId: access.workspaceId, visibility: access.visibility};
}

const planBlocked = (c: {json: (b: unknown, s: 403) => Response}) =>
  c.json(problem('plan_feature', 'Flows are not part of this workspace\'s plan. Upgrade the plan to use them.'), 403);
const demoRefused = (c: {json: (b: unknown, s: 403) => Response}) => c.json(problem('forbidden', 'You do not have access to this.'), 403);

/* ------------------------------------------------------------- references */

type RefKind = 'lane' | 'label' | 'user' | 'field' | 'board';
type Ref = {field: string; kind: RefKind; id: number; laneId?: number; value?: FlowAction & {type: 'set_field'}};

function refsOf(config: FlowConfig): Ref[] {
  const out: Ref[] = [];
  const t = config.trigger;
  if (t.laneId) out.push({field: 'trigger.laneId', kind: 'lane', id: t.laneId});
  if (t.kind === 'label_added' && t.labelId) out.push({field: 'trigger.labelId', kind: 'label', id: t.labelId});
  if (t.kind === 'member_added' && t.userId) out.push({field: 'trigger.userId', kind: 'user', id: t.userId});
  config.conditions.forEach((c, i) => {
    if (c.type === 'label') out.push({field: `conditions.${i}.labelId`, kind: 'label', id: c.labelId});
    else if (c.type === 'member' && c.userId) out.push({field: `conditions.${i}.userId`, kind: 'user', id: c.userId});
  });
  config.actions.forEach((a: FlowAction, i) => {
    if (a.type === 'move') out.push({field: `actions.${i}.laneId`, kind: 'lane', id: a.laneId});
    else if (a.type === 'add_label' || a.type === 'remove_label') out.push({field: `actions.${i}.labelId`, kind: 'label', id: a.labelId});
    else if (a.type === 'assign') out.push({field: `actions.${i}.userId`, kind: 'user', id: a.userId});
    else if ((a.type === 'notify' || a.type === 'unassign' || a.type === 'email') && a.userId) out.push({field: `actions.${i}.userId`, kind: 'user', id: a.userId});
    else if (a.type === 'set_field') out.push({field: `actions.${i}.fieldId`, kind: 'field', id: a.fieldId, value: a});
    else if (a.type === 'move_board') out.push({field: `actions.${i}.boardId`, kind: 'board', id: a.boardId, laneId: a.laneId});
  });
  return out;
}

type Found = {lane: Set<number>; label: Set<number>; user: Set<number>; field: Map<number, string>; board: Set<number>};
const has = (found: Found, r: Ref) => (r.kind === 'field' ? found.field.has(r.id) : r.kind === 'board' ? found.board.has(r.id * 4_294_967_296 + (r.laneId ?? 0)) : found[r.kind].has(r.id));

/**
 * Which of the named lanes, labels, people, fields and other boards really exist where they should (5 reads side by
 * side, whatever the number of flows). Another board counts when it is live, of this workspace, not an Inbox, the
 * viewer can open it, and the lane is an open lane of it (who may write there is checked on save: `targetsWritable`).
 */
async function existing(db: PrismaClient, board: BoardCtx, refs: Ref[], userId: number): Promise<Found> {
  const ids = (kind: RefKind) => [...new Set(refs.filter(r => r.kind === kind).map(r => r.id))];
  const [laneIds, labelIds, userIds, fieldIds] = [ids('lane'), ids('label'), ids('user'), ids('field')];
  const targetLanes = [...new Set(refs.filter(r => r.kind === 'board').map(r => r.laneId!))];
  const [lanes, labels, users, fields, targets] = await Promise.all([
    laneIds.length ? db.lane.findMany({where: {id: {in: laneIds}, boardId: board.boardId, workspaceId: board.workspaceId, archivedAt: null}, select: {id: true}, take: 100}) : [],
    labelIds.length ? db.label.findMany({where: {id: {in: labelIds}, boardId: board.boardId, workspaceId: board.workspaceId}, select: {id: true}, take: 100}) : [],
    userIds.length
      ? db.$queryRaw<{id: number}[]>`
          SELECT u.id FROM workspace_members m JOIN users u ON u.id = m.user_id
          WHERE m.workspace_id = ${board.workspaceId} AND u.status = 'active' AND u.id IN (${Prisma.join(userIds)})
            ${board.visibility === 'private' ? Prisma.sql`AND (m.role IN ('owner', 'admin') OR EXISTS (SELECT 1 FROM board_members b WHERE b.board_id = ${board.boardId} AND b.user_id = m.user_id))` : Prisma.empty}
          LIMIT 100`
      : [],
    fieldIds.length ? db.customField.findMany({where: {id: {in: fieldIds}, boardId: board.boardId, workspaceId: board.workspaceId}, select: {id: true, type: true}, take: 100}) : [],
    targetLanes.length
      ? db.lane.findMany({
          // Only boards the viewer can open: a board they cannot see answers like one that is gone (no existence oracle).
          where: {
            id: {in: targetLanes}, workspaceId: board.workspaceId, archivedAt: null,
            board: {archivedAt: null, inboxOf: null, workspaceId: board.workspaceId, id: {not: board.boardId}, AND: [boardReadable(userId)]},
          },
          select: {id: true, boardId: true},
          take: 100,
        })
      : [],
  ]);
  return {
    lane: new Set(lanes.map(r => r.id)),
    label: new Set(labels.map(r => r.id)),
    user: new Set(users.map(r => r.id)),
    field: new Map(fields.map(r => [r.id, r.type])),
    board: new Set(targets.map(r => r.boardId * 4_294_967_296 + r.id)),
  };
}

/** Is a `set_field` value right for the field's type? (Types a flow can set: text, number, checkbox, dropdown; any can be cleared.) */
function valueFits(type: string, value: string | number | boolean | null): boolean {
  if (value === null) return true;
  if (type === 'text') return typeof value === 'string';
  if (type === 'number') return typeof value === 'number';
  if (type === 'checkbox') return typeof value === 'boolean';
  if (type === 'dropdown') return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
  return false;
}

/* ----------------------------------------------------------------- shapes */

const flowCols = {id: true, boardId: true, name: true, enabled: true, config: true, lastRunOn: true, createdAt: true, updatedAt: true} as const;
type FlowRow = Prisma.FlowGetPayload<{select: typeof flowCols}>;
const PROBLEM_CODE: Record<RefKind, FlowProblem> = {lane: 'lane_gone', label: 'label_gone', user: 'user_gone', field: 'field_gone', board: 'board_gone'};

function flowShape(row: FlowRow, found: Found) {
  const config = readConfig(row.config);
  const problems: FlowProblem[] = config ? [...new Set(refsOf(config).filter(r => !has(found, r)).map(r => PROBLEM_CODE[r.kind]))] : ['invalid_config'];
  return {
    id: row.id,
    boardId: row.boardId,
    name: row.name,
    enabled: row.enabled,
    trigger: config?.trigger ?? null,
    conditions: config?.conditions ?? [],
    actions: config?.actions ?? [],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastRunOn: row.lastRunOn ? row.lastRunOn.toISOString().slice(0, 10) : null,
    problems,
  };
}

async function shapeOne(db: PrismaClient, board: BoardCtx, row: FlowRow, userId: number) {
  const config = readConfig(row.config);
  return flowShape(row, await existing(db, board, config ? refsOf(config) : [], userId));
}

/* ------------------------------------------------------------- validation */

type Input = {name?: string; enabled?: boolean; trigger?: Trigger; conditions?: FlowConfig['conditions']; actions?: FlowAction[]};

const flowBody = (partial: boolean) =>
  validator('json', (value, c) => {
    const v = objectOf(value);
    if (!v) return invalid(c, {});
    const errors: Errors = {};
    const out: Input = {};
    if (!partial || v.name !== undefined) out.name = parseName(v.name, errors) ?? undefined;
    if (v.enabled !== undefined) {
      if (typeof v.enabled !== 'boolean') errors.enabled = {code: 'invalid', message: 'Use true or false.'};
      else out.enabled = v.enabled;
    }
    if (!partial || v.trigger !== undefined) out.trigger = parseTrigger(v.trigger, errors) ?? undefined;
    if (!partial || v.conditions !== undefined) out.conditions = parseConditions(v.conditions, errors);
    if (!partial || v.actions !== undefined) out.actions = parseActions(v.actions, errors) ?? undefined;
    if (partial && Object.keys(v).length === 0) errors.input = {code: 'invalid', message: 'Nothing to change.'};
    if (Object.keys(errors).length) return invalid(c, errors);
    return out;
  });

const runBody = validator('json', (value, c) => {
  const v = objectOf(value ?? {}) ?? {};
  if (v.cardId === undefined || v.cardId === null) return {cardId: null};
  const cardId = typeof v.cardId === 'number' && Number.isSafeInteger(v.cardId) && v.cardId > 0 && v.cardId <= 2_147_483_647 ? v.cardId : null;
  if (!cardId) return invalid(c, {cardId: {code: 'invalid', message: 'Unknown card.'}});
  return {cardId};
});

/** The move_board targets the saver may write on (same workspace, not archived, not an Inbox): boardAccess per board. */
async function targetsWritable(db: PrismaClient, userId: number, board: BoardCtx, refs: Ref[]): Promise<Set<number>> {
  const ids = [...new Set(refs.filter(r => r.kind === 'board').map(r => r.id))].slice(0, MAX_ACTIONS);
  const access = await Promise.all(ids.map(id => boardAccess(db, id, userId)));
  return new Set(ids.filter((id, i) => {
    const a = access[i];
    return a && a.workspaceId === board.workspaceId && a.canWrite && !a.archived && !a.inbox;
  }));
}

/** Pure + database checks for the config the saved flow will have. Returns field errors (empty = fine). */
async function checkConfig(db: PrismaClient, userId: number, board: BoardCtx, config: FlowConfig): Promise<Errors> {
  const errors: Errors = crossRules(config);
  const refs = refsOf(config);
  const [found, writable] = await Promise.all([existing(db, board, refs, userId), targetsWritable(db, userId, board, refs)]);
  for (const r of refs) {
    if (r.kind === 'board') {
      // One answer for a board that is gone, one the saver cannot see or edit, and a list that is not on it: the same
      // field, code and words, so a save never tells whether a private board or list exists.
      if (!has(found, r) || !writable.has(r.id)) errors[r.field] ??= {code: 'not_found', message: 'Pick a board you can edit in this workspace, and one of its open lists.'};
    } else if (!has(found, r)) {
      errors[r.field] ??= {code: 'not_found', message: r.kind === 'user' ? 'That person is not on this board.' : `That ${r.kind} is not on this board.`};
    } else if (r.kind === 'field' && r.value && !valueFits(found.field.get(r.id)!, r.value.value)) {
      errors[r.field.replace(/fieldId$/, 'value')] ??= {code: 'invalid', message: 'This value does not fit the field.'};
    }
  }
  // A dropdown's option must be one of THAT field's options.
  const options = refs.filter(r => r.kind === 'field' && found.field.get(r.id) === 'dropdown' && typeof r.value?.value === 'number');
  if (options.length) {
    const rows = await db.customFieldOption.findMany({
      where: {id: {in: options.map(r => r.value!.value as number)}, workspaceId: board.workspaceId, field: {boardId: board.boardId}},
      select: {id: true, fieldId: true},
      take: options.length,
    });
    for (const r of options) {
      if (!rows.some(o => o.id === r.value!.value && o.fieldId === r.id)) errors[r.field.replace(/fieldId$/, 'value')] ??= {code: 'not_found', message: 'Pick one of the field\'s options.'};
    }
  }
  return errors;
}

/** A board holds at most MAX_BUTTONS card buttons and MAX_BUTTONS board buttons (inside its 30 flows). */
const isButton = (kind: string) => kind === 'card_button' || kind === 'board_button';

/** What `last_run_on` starts at for this trigger: a schedule's latest slot (its first run is the next), else null. */
const firstPeriod = (trigger: Trigger, now = new Date()) => (trigger.kind === 'schedule' ? startPeriod(trigger, now) : null);
/** What `next_run_at` starts at: a schedule's next slot (the hourly job reads only due ones), else null. */
const firstSlot = (trigger: Trigger, now = new Date()) => (trigger.kind === 'schedule' ? nextSlot(trigger, now) : null);
const sameTrigger = (a: Trigger | undefined, b: Trigger) => !!a && JSON.stringify(a) === JSON.stringify(b);
const SWEEPS: readonly string[] = SWEEP_KINDS;

/** Locks the board row (bounded wait) so per-board caps are race-free inside the transaction. */
const lockBoard = (tx: Prisma.TransactionClient, board: BoardCtx) => tx.$queryRaw`
  WITH lt AS (SELECT set_config('lock_timeout', ${BOARD_LOCK_TIMEOUT}, true))
  SELECT id FROM boards WHERE id = ${board.boardId} AND workspace_id = ${board.workspaceId} AND EXISTS (SELECT 1 FROM lt) FOR UPDATE`;

/* ----------------------------------------------------------------- routes */

export const flowRoutes = new Hono()
  .get('/boards/:id/flows', withViewer, requireAuth, requirePermission(PERMISSIONS.BOARD_FLOWS), withDb, noStore, async c => {
    const db = c.var.db;
    const ctx = await boardFor(db, c.var.viewer.id!, idOf(c.req.param('id')), false);
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    // The editor's pick lists come with the list (the board's labels and the fields a flow can set), in the same round trip.
    const [rows, ent, used, labels, fields] = await Promise.all([
      db.flow.findMany({where: {boardId: ctx.boardId, workspaceId: ctx.workspaceId}, select: flowCols, orderBy: {id: 'asc'}, take: MAX_FLOWS_PER_BOARD}),
      getEntitlements(db, ctx.workspaceId),
      flowRunsUsed(db, ctx.workspaceId),
      db.label.findMany({where: {boardId: ctx.boardId, workspaceId: ctx.workspaceId}, select: {id: true, name: true}, orderBy: [{name: 'asc'}, {id: 'asc'}], take: 50}),
      db.customField.findMany({
        where: {boardId: ctx.boardId, workspaceId: ctx.workspaceId, type: {in: [...SETTABLE_FIELD_TYPES]}},
        select: fieldCols,
        orderBy: [...FIELD_ORDER],
        take: FIELD_LIMITS.perBoard,
      }),
    ]);
    const configs = rows.map(r => readConfig(r.config));
    const found = await existing(db, ctx, configs.flatMap(cfg => (cfg ? refsOf(cfg) : [])), c.var.viewer.id!);
    return c.json({
      items: rows.map(r => flowShape(r, found)),
      // Flow runs this month (one flow on one card), like Trello's command runs; runsPerMonth null = unlimited.
      limit: {runsPerMonth: ent ? ent.limits.flowRunsPerMonth : 0, runsUsed: used, boardMax: MAX_FLOWS_PER_BOARD, buttonsMax: MAX_BUTTONS},
      enabled: !!ent?.features.flows,
      labels,
      fields: fields.map(fieldShape),
    });
  })

  .post('/boards/:id/flows', flowBody(false), withViewer, requireAuth, requirePermission(PERMISSIONS.BOARD_FLOWS), withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const ctx = await boardFor(db, userId, idOf(c.req.param('id')), true);
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    if (await isDemoViewer(c)) return demoRefused(c);
    const input = c.req.valid('json') as Required<Pick<Input, 'name' | 'trigger' | 'conditions' | 'actions'>> & Input;
    const ent = await getEntitlements(db, ctx.workspaceId);
    if (!ent?.features.flows) return planBlocked(c);
    const errors = await checkConfig(db, userId, ctx, input);
    if (Object.keys(errors).length) return invalid(c, errors);
    const config: FlowConfig = {trigger: input.trigger, conditions: input.conditions, actions: input.actions};
    const made = await db.$transaction(async tx => {
      // The board row lock makes the per-board caps race-free (two parallel creates cannot both pass). Plans limit
      // flow RUNS a month (the engine counts them), not how many flows a workspace keeps.
      // DATA-6: `lt` bounds the wait for that lock (board-rev.ts BOARD_LOCK_TIMEOUT) in the same statement.
      await lockBoard(tx, ctx);
      const inBoard = await tx.flow.count({where: {boardId: ctx.boardId, workspaceId: ctx.workspaceId}});
      if (inBoard >= MAX_FLOWS_PER_BOARD) return 'board_limit' as const;
      if (isButton(config.trigger.kind) && (await tx.flow.count({where: {boardId: ctx.boardId, workspaceId: ctx.workspaceId, triggerKind: config.trigger.kind}})) >= MAX_BUTTONS) {
        return 'button_limit' as const;
      }
      return tx.flow.create({
        data: {
          boardId: ctx.boardId, workspaceId: ctx.workspaceId, name: input.name, triggerKind: config.trigger.kind, enabled: input.enabled ?? true,
          config: config as unknown as Prisma.InputJsonValue, createdBy: userId, lastRunOn: firstPeriod(config.trigger), nextRunAt: firstSlot(config.trigger),
        },
        select: flowCols,
      });
    });
    if (made === 'board_limit') return c.json(problem('limit_reached', `A board holds up to ${MAX_FLOWS_PER_BOARD} flows.`), 409);
    if (made === 'button_limit') return c.json(problem('button_limit', `A board holds up to ${MAX_BUTTONS} buttons of each kind.`), 409);
    await audit(db, {actorUserId: userId, action: 'flow.create', target: ['flow', made.id], meta: {workspaceId: ctx.workspaceId, boardId: ctx.boardId, trigger: config.trigger.kind}});
    return c.json({flow: await shapeOne(db, ctx, made, userId)}, 201);
  })

  .patch('/flows/:id', flowBody(true), withViewer, requireAuth, requirePermission(PERMISSIONS.BOARD_FLOWS), withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const found = await findFlow(db, userId, idOf(c.req.param('id')));
    if (!found) return notFound(c, 'flow');
    const ctx = await boardFor(db, userId, found.boardId, true, 'admin', 'flow');
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    if (await isDemoViewer(c)) return demoRefused(c);
    const input = c.req.valid('json') as Input;
    const current = readConfig(found.config);
    const config: FlowConfig = {
      trigger: input.trigger ?? current?.trigger ?? ({kind: 'card_created', laneId: null} as const),
      conditions: input.conditions ?? current?.conditions ?? [],
      actions: input.actions ?? current?.actions ?? [],
    };
    if (config.actions.length === 0) return invalid(c, {actions: {code: 'out_of_range', message: `Add 1 to ${MAX_ACTIONS} actions.`}});
    const touchesConfig = input.trigger !== undefined || input.conditions !== undefined || input.actions !== undefined;
    if (touchesConfig || input.enabled === true) {
      const ent = await getEntitlements(db, ctx.workspaceId);
      if (!ent?.features.flows) return planBlocked(c);
    }
    if (touchesConfig) {
      const errors = await checkConfig(db, userId, ctx, config);
      if (Object.keys(errors).length) return invalid(c, errors);
    }
    // A trigger that really changed (or switching on from off) starts fresh: today's claim must not hide a flow the owner
    // just edited, and a schedule's first run is its NEXT slot. An editor save that sends the same trigger keeps both,
    // so it never skips a schedule's period.
    const triggerChanged = input.trigger !== undefined && !sameTrigger(current?.trigger, config.trigger);
    const switchedOn = input.enabled === true && !found.enabled;
    const restart = triggerChanged || switchedOn;
    const kindChanged = input.trigger !== undefined && current?.trigger.kind !== config.trigger.kind;
    // A sweep (board button, schedule) running when the flow is switched or changed kind is dropped: its next page finds
    // the cursor gone, and switching back on starts clean. A due-date flow keeps its resume position.
    const switched = input.enabled !== undefined && input.enabled !== found.enabled;
    const dropSweep = (switched || kindChanged) && (SWEEPS.includes(config.trigger.kind) || (current !== null && SWEEPS.includes(current.trigger.kind)));
    const data = {
      ...(input.name === undefined ? {} : {name: input.name}),
      ...(input.enabled === undefined ? {} : {enabled: input.enabled}),
      // Whoever saves the settings is who the flow acts for from now on (a move to another board is checked against
      // them at run time): the person checked on save is the person checked when it runs.
      ...(touchesConfig ? {triggerKind: config.trigger.kind, config: config as unknown as Prisma.InputJsonValue, createdBy: userId} : {}),
      ...(restart ? {lastRunOn: firstPeriod(config.trigger), nextRunAt: firstSlot(config.trigger)} : {}),
      ...(dropSweep ? {resumeAfter: null, sweepAt: null} : {}),
    };
    const count = await db.$transaction(async tx => {
      if (kindChanged && isButton(config.trigger.kind)) {
        await lockBoard(tx, ctx);
        if ((await tx.flow.count({where: {boardId: ctx.boardId, workspaceId: ctx.workspaceId, triggerKind: config.trigger.kind}})) >= MAX_BUTTONS) return -1;
      }
      return (await tx.flow.updateMany({where: {id: found.id, boardId: ctx.boardId, workspaceId: ctx.workspaceId}, data})).count;
    });
    if (count === -1) return c.json(problem('button_limit', `A board holds up to ${MAX_BUTTONS} buttons of each kind.`), 409);
    if (!count) return notFound(c, 'flow');
    const row = await db.flow.findFirst({where: {id: found.id, boardId: ctx.boardId, workspaceId: ctx.workspaceId}, select: flowCols});
    if (!row) return notFound(c, 'flow');
    await audit(db, {actorUserId: userId, action: 'flow.update', target: ['flow', found.id], meta: {workspaceId: ctx.workspaceId, boardId: ctx.boardId, fields: Object.keys(input)}});
    return c.json({flow: await shapeOne(db, ctx, row, userId)});
  })

  .delete('/flows/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.BOARD_FLOWS), withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const found = await findFlow(db, userId, idOf(c.req.param('id')));
    if (!found) return notFound(c, 'flow');
    // Deleting stays possible on an archived board or read-only workspace (it only frees room); admin is still required.
    const ctx = await boardFor(db, userId, found.boardId, false, 'admin', 'flow');
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    if (await isDemoViewer(c)) return demoRefused(c);
    const {count} = await db.flow.deleteMany({where: {id: found.id, boardId: ctx.boardId, workspaceId: ctx.workspaceId}});
    if (!count) return notFound(c, 'flow');
    await audit(db, {actorUserId: userId, action: 'flow.delete', target: ['flow', found.id], meta: {workspaceId: ctx.workspaceId, boardId: ctx.boardId}});
    return c.json({ok: true});
  })

  .get('/flows/:id/runs', withViewer, requireAuth, requirePermission(PERMISSIONS.BOARD_FLOWS), withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const found = await findFlow(db, userId, idOf(c.req.param('id')));
    if (!found) return notFound(c, 'flow');
    const ctx = await boardFor(db, userId, found.boardId, false, 'admin', 'flow');
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    // Index (workspace_id, flow_id, id): the newest 50.
    const rows = await db.flowRun.findMany({
      where: {flowId: found.id, workspaceId: ctx.workspaceId},
      orderBy: {id: 'desc'},
      take: 50,
      select: {id: true, cardId: true, status: true, reason: true, actionsDone: true, createdAt: true},
    });
    // Names at display time, with the viewer's access: a card now on a board they cannot open (moved there by a
    // flow, or deleted) has no title, number or board in the answer ("A card you can't open").
    const cardIds = [...new Set(rows.flatMap(r => (r.cardId ? [r.cardId] : [])))];
    const cards = cardIds.length
      ? await db.card.findMany({where: {id: {in: cardIds}, workspaceId: ctx.workspaceId, board: boardReadable(userId)}, select: {id: true, title: true, number: true, boardId: true}, take: cardIds.length})
      : [];
    const byId = new Map(cards.map(card => [card.id, card]));
    return c.json({
      items: rows.map(r => ({
        id: String(r.id),
        status: r.status,
        reason: r.reason,
        actionsDone: r.actionsDone,
        createdAt: r.createdAt.toISOString(),
        hasCard: r.cardId !== null,
        card: r.cardId && byId.has(r.cardId) ? byId.get(r.cardId)! : null,
      })),
    });
  })

  .get('/boards/:id/buttons', withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const ctx = await boardFor(db, c.var.viewer.id!, idOf(c.req.param('id')), false, 'write');
    if (refused(ctx)) return c.json(ctx.body, ctx.status);
    // Index (board_id, trigger_kind, enabled): at most 10 of each.
    const rows = await db.flow.findMany({
      where: {boardId: ctx.boardId, workspaceId: ctx.workspaceId, enabled: true, triggerKind: {in: ['card_button', 'board_button']}},
      select: {id: true, name: true, triggerKind: true, config: true},
      orderBy: {id: 'asc'},
      take: MAX_BUTTONS * 2,
    });
    const card: {id: number; name: string}[] = [];
    const board: {id: number; name: string; laneId: number | null}[] = [];
    for (const r of rows) {
      const config = readConfig(r.config);
      if (config?.trigger.kind === 'card_button') card.push({id: r.id, name: r.name});
      else if (config?.trigger.kind === 'board_button') board.push({id: r.id, name: r.name, laneId: config.trigger.laneId});
    }
    return c.json({card, board});
  })

  .post('/flows/:id/run', runBody, withViewer, requireAuth, withDb, noStore, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    // Round trips: the flow (1); its board access, the plan and the demo check side by side (2); the rate limit beside
    // the card (or, for a board button, the sweep slot) (3); then the run, or the sweep's start and one count.
    const found = await findFlow(db, userId, idOf(c.req.param('id')));
    if (!found) return notFound(c, 'flow');
    const [access, ent, demo] = await Promise.all([boardAccess(db, found.boardId, userId), getEntitlements(db, found.workspaceId), isDemoViewer(c)]);
    if (!access || access.inbox || access.workspaceId !== found.workspaceId) return notFound(c, 'flow');
    if (!access.canWrite) return c.json(problem('forbidden', 'You do not have access to this.'), 403);
    const closed = closedFor(access.archived, ent);
    if (closed) return c.json(closed.body, closed.status);
    if (demo) return demoRefused(c);
    const config = readConfig(found.config);
    const kind = config?.trigger.kind;
    if (!config || !found.enabled || (kind !== 'card_button' && kind !== 'board_button')) return notFound(c, 'flow');
    const {cardId} = c.req.valid('json');
    if (kind === 'card_button' && !cardId) return invalid(c, {cardId: {code: 'required', message: 'Pick a card.'}});
    if (!ent?.features.flows) return planBlocked(c);
    const board = {id: found.boardId, workspaceId: found.workspaceId, visibility: access.visibility};
    const tooFast = (limited: boolean) => {
      if (!limited) return null;
      c.header('Retry-After', '60');
      return c.json(problem('rate_limited', 'Too many buttons pressed. Try again in a minute.'), 429);
    };

    if (kind === 'card_button') {
      // 30 presses a minute per person (each runs up to 5 actions, or starts a sweep of up to 200 cards).
      const [limited, card, dueToday] = await Promise.all([
        dbLimited(db, userId, 'flow-run', 30, 60),
        db.card.findFirst({where: {id: cardId!, boardId: board.id, workspaceId: board.workspaceId, archivedAt: null}, select: {id: true}}),
        presserDay(db, userId),
      ]);
      const slow = tooFast(limited);
      if (slow) return slow;
      if (!card) return notFound(c, 'card');
      // Now, in this request: one card, at most 5 actions, and the chains they start inside the same card's budget.
      const run = newRun(0, MAX_ACTIONS_PER_RUN);
      const chain = (ev: FlowEvent) => runFlows(db, [ev], {depth: 1, seen: run.seen, budget: run.budget});
      const out = await applyFlow(db, board, found, 'card_button', [card.id], run, {onEvent: chain, runLimit: ent.limits.flowRunsPerMonth, by: userId, dueToday});
      const row = out.rows[0] ?? {status: 'skipped' as const, reason: 'conditions', actionsDone: 0};
      return c.json({status: row.status, reason: row.reason, actionsDone: row.actionsDone});
    }

    // A board button: take the sweep slot first (a running one answers 409 without counting anything), then say how
    // many cards it will act on (open cards of its scope that match now, at most 200) in ONE count. The sweep runs from
    // the `flow-events` job, a page at a time; the answer does not wait for it.
    const slow = tooFast(await dbLimited(db, userId, 'flow-run', 30, 60));
    if (slow) return slow;
    const started = await startSweep(db, {id: found.id, workspaceId: board.workspaceId}, userId);
    if (started === 'running') return c.json(problem('flow_running', 'This button is already running. Try again when it is done.'), 409);
    if (started === 'not_sent') return c.json(problem('busy', 'Could not start it now. Try again in a moment.'), 503);
    const laneId = config.trigger.laneId ?? null;
    const queued = await db.card.count({
      where: {boardId: board.id, workspaceId: board.workspaceId, archivedAt: null, ...(laneId ? {laneId} : {}), AND: conditionsWhere(config.conditions, new Date().toISOString().slice(0, 10))},
      take: SWEEP_MAX,
    });
    return c.json({queued}, 202);
  });

/** A flow on a board the visitor can reach (membership or a seat IN the query); the board check decides what they may do. */
async function findFlow(db: PrismaClient, userId: number, flowId: number | undefined) {
  if (!flowId) return null;
  return db.flow.findFirst({
    where: {id: flowId, board: boardReachable(userId)},
    select: {id: true, boardId: true, workspaceId: true, name: true, enabled: true, config: true, createdBy: true},
  });
}
