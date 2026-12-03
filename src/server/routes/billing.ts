import {Hono} from 'hono';
import {validator} from 'hono/validator';

import type {PrismaClient} from '../../generated/prisma/client';
import {audit, normalizeEmail} from '../../platform/auth';
import {sha256Hex} from '../../platform/auth/encoding';
import {cache} from '../../platform/cache';
import {config} from '../../platform/config';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {cancelMembership, createCheckout, listGateways, listPrices, type PlatformMembership} from '../../platform/payments';
import {
  type BillingMode,
  getAppSettings,
  getEntitlements,
  invalidateAppSettings,
  SAFETY_CAPS,
  startGraceForOverLimit,
} from '../entitlements';
import {flowRunsUsed} from '../flows/runs';
import {clearPublicPlans, getPublicPricing} from '../pricing';
import {softLimited} from '../soft-limit';
import {PERMISSIONS} from '../permissions';
import {idOf, intField, invalid, objectOf} from '../validation';
import {FILE_CEILING_MB} from '../../lib/file-limits';
import {MAX_BOARDS_CAP, MAX_FLOW_RUNS_INPUT, UNLIMITED_MEMBERS} from '../../lib/plan-limits';
import {notFound, requireWorkspaceRole} from '../workspaces';
import {applyWorkspacePlan, recordMembership} from '../payments-hooks';
import {saleState, saleStateOf} from '../plans-on-sale';
import {BILLING_ALERT_KINDS} from '../billing-alerts';

/**
 * Billing (docs/product/SPEC.md §10, HANDOFF.md §2). Payments are sandbox only until the owner connects a
 * gateway; limits are decided ONLY by `entitlements.ts`.
 *
 * Workspace admins and owners (members of THAT workspace; anyone else gets 404):
 *   GET  /site-api/workspaces/:id/billing            plan, limits, usage, the plans on offer (any member);
 *                                                    `upgradeAvailable`: false when no bigger plan can be bought now
 *                                                    (no price key, the price is not in the payment catalogue, or the
 *                                                    live site still takes only test payments, REQ-1): hide upgrade
 *                                                    prompts (REQ-8)
 *   POST /site-api/workspaces/:id/billing/checkout   {plan, gateway?} start a checkout (admin+); on the live site in test
 *                                                    mode 409 `payments_test_mode` (a test payment would grant nothing)
 *   POST /site-api/workspaces/:id/billing/end-now    the ONLY member (the owner) ends every subscription of the
 *                                                    workspace now, so it is free at once (account deletion, REQ-2)
 *   GET  /site-api/billing/mine                      the workspaces the visitor owns or administers, with their plan
 * `site:billing:manage` (owners of the site, /dashboard Billing):
 *   GET  /site-api/billing/settings                  billing mode + grace days
 *   PUT  /site-api/billing/settings                  {billingMode, graceDays}; new grace days apply to running grace
 *                                                    periods too (each clock moves by the difference, MAP-13)
 *   GET  /site-api/billing/alerts                    open billing alerts (REQ-8: money events that need a person)
 *   POST /site-api/billing/alerts/:id/resolve        mark one resolved (404 when there is no such open alert)
 *   GET  /site-api/billing/alert-email               the address new billing alerts are emailed to ('' = none)
 *   PUT  /site-api/billing/alert-email               {email} ('' stops the emails); the address is never logged or cached
 * `site:plans:manage` (/dashboard Plan limits):
 *   GET   /site-api/billing/plans                    every plan's limits
 *   PATCH /site-api/billing/plans/:plan              {maxMembers, maxBoards, maxFileMb, flowRunsPerMonth, auditLog} (null = unlimited)
 * `site:workspace:read` (/dashboard Workspaces; every call is audited):
 *   GET  /site-api/billing/workspaces?before=        every workspace, newest first
 *
 * The plan of a workspace changes ONLY from the platform's membership events (`payments-hooks.ts`).
 */

const MB = 1024 * 1024;
const PAGE_SIZE = 20;
const GATEWAY = /^[a-z0-9_-]{1,40}$/;
/**
 * The plans on offer (browser shape plus `priceKey`, which is stripped before any answer): changes only in
 * PATCH /billing/plans/:plan, which clears it.
 */
const PLANS_CACHE_KEY = 'billing:plans:v3';
const PLANS_TTL = 86_400;
const PLAN_RE = /^[a-z][a-z0-9-]{0,15}$/;

/** What the browser may see of one plan (never the price key: only whether it can be bought). */
const planOut = (row: {
  plan: string;
  rank: number;
  maxMembers: number;
  maxBoards: number | null;
  maxFileBytes: bigint;
  flowRunsPerMonth: number | null;
  auditLog: boolean;
  priceKeyMonthly: string;
}) => ({
  plan: row.plan,
  rank: row.rank,
  /** null = unlimited (at the safety cap). */
  maxMembers: row.maxMembers >= UNLIMITED_MEMBERS ? null : row.maxMembers,
  maxBoards: row.maxBoards,
  maxFileBytes: Number(row.maxFileBytes),
  flowRunsPerMonth: row.flowRunsPerMonth,
  auditLog: row.auditLog,
  purchasable: row.priceKeyMonthly !== '',
});

const planSelect = {
  plan: true,
  rank: true,
  maxMembers: true,
  maxBoards: true,
  maxFileBytes: true,
  flowRunsPerMonth: true,
  auditLog: true,
  priceKeyMonthly: true,
} as const;

/** A limit that may be left empty for "unlimited" (null). */
const optionalInt = (value: unknown, min: number, max: number) => (value === null ? ({ok: true, value: null} as const) : intField(value, min, max));

const checkoutBody = validator('json', (value, c) => {
  const body = objectOf(value);
  const plan = typeof body?.plan === 'string' ? body.plan.trim() : '';
  const gateway = typeof body?.gateway === 'string' && body.gateway ? body.gateway : undefined;
  if (!PLAN_RE.test(plan)) return invalid(c, {plan: {code: 'invalid', message: 'Choose a plan.'}});
  if (gateway !== undefined && !GATEWAY.test(gateway)) return invalid(c, {gateway: {code: 'invalid', message: 'Choose a way to pay.'}});
  return {plan, gateway};
});

const settingsBody = validator('json', (value, c) => {
  const body = objectOf(value);
  const mode = body?.billingMode;
  if (mode !== 'PAID' && mode !== 'FREE_FOR_ALL') return invalid(c, {billingMode: {code: 'invalid', message: 'Choose paid or free for all.'}});
  const days = intField(body?.graceDays, 0, 365);
  if (!days.ok) return invalid(c, {graceDays: days.error});
  return {billingMode: mode as BillingMode, graceDays: days.value};
});

/** REQ-8: the address billing alerts go to. '' = none. Never echoed in an error, never logged. */
const alertEmailBody = validator('json', (value, c) => {
  const raw = objectOf(value)?.email;
  if (typeof raw !== 'string' || raw.length > 254) return invalid(c, {email: {code: 'invalid', message: 'Enter an email address, or leave it empty.'}});
  if (raw.trim() === '') return {email: null};
  const email = normalizeEmail(raw);
  if (!email) return invalid(c, {email: {code: 'invalid', message: 'Enter a valid email address, like name@example.com.'}});
  return {email};
});

const planBody = validator('json', (value, c) => {
  const body = objectOf(value);
  // Members, boards and flow runs: null = unlimited (members are then stored at the safety cap).
  const members = optionalInt(body?.maxMembers, 1, SAFETY_CAPS.maxMembers - 1);
  const boards = optionalInt(body?.maxBoards, 1, MAX_BOARDS_CAP - 1);
  const fileMb = intField(body?.maxFileMb, 1, FILE_CEILING_MB);
  const runs = optionalInt(body?.flowRunsPerMonth, 0, MAX_FLOW_RUNS_INPUT);
  const errors: Record<string, {code: string; message: string}> = {};
  if (!members.ok) errors.maxMembers = members.error;
  if (!boards.ok) errors.maxBoards = boards.error;
  if (!fileMb.ok) errors.maxFileMb = fileMb.error;
  if (!runs.ok) errors.flowRunsPerMonth = runs.error;
  if (typeof body?.auditLog !== 'boolean') errors.auditLog = {code: 'invalid', message: 'Choose on or off.'};
  if (!members.ok || !boards.ok || !fileMb.ok || !runs.ok || Object.keys(errors).length) return invalid(c, errors);
  return {
    maxMembers: members.value ?? UNLIMITED_MEMBERS,
    maxBoards: boards.value,
    maxFileBytes: BigInt(fileMb.value * MB),
    flowRunsPerMonth: runs.value,
    auditLog: body!.auditLog as boolean,
  };
});

/** Open boards of a workspace, counted up to the safety cap (bounded; index boards(workspace_id, archived_at, id)). */
async function openBoards(db: Pick<PrismaClient, '$queryRaw'>, workspaceId: number): Promise<number> {
  const [row] = await db.$queryRaw<{n: number}[]>`
    SELECT count(*)::int AS n FROM (
      SELECT 1 FROM boards WHERE workspace_id = ${workspaceId}::int AND archived_at IS NULL LIMIT ${SAFETY_CAPS.maxBoards}::int
    ) open_boards`;
  return row?.n ?? 0;
}

const beforeQuery = validator('query', value => ({before: idOf(typeof value.before === 'string' ? value.before : '')}));

/** Open alerts one call lists (they are rare: a few a year at most). */
const ALERTS_PAGE = 50;

type Catalogue = {ready: boolean; mode: 'test' | 'live'; keys: Set<string>};

/**
 * Pure (REQ-1, REQ-8): which price keys can be bought for real now, and whether a plan bigger than `current` can.
 * A key can when it is set AND (the catalogue answered) the account takes payments and has it, AND on the live site the
 * catalogue is in live mode (a test payment there grants nothing). The catalogue unreachable: our own table decides.
 */
export function planOffer(input: {
  plans: readonly {plan: string; rank: number; priceKey: string}[];
  current: string;
  /** `entitlements.upgradeAvailable`: PAID and a bigger plan has a price key. */
  entitled: boolean;
  catalogue: Catalogue | null;
  production: boolean;
}): {buyable: (key: string) => boolean; upgradeAvailable: boolean} {
  const {catalogue} = input;
  const onSale = saleStateOf(input.production, catalogue) === 'on';
  const buyable = (key: string) => onSale && key !== '' && (!catalogue || (catalogue.ready && catalogue.keys.has(key)));
  const now = input.plans.find(p => p.plan === input.current);
  return {buyable, upgradeAvailable: input.entitled && input.plans.some(p => (!now || p.rank > now.rank) && buyable(p.priceKey))};
}

const SALE_REFUSAL = {
  test_mode: [
    'payments_test_mode',
    'Plans cannot be bought yet: this site takes only test payments until a live payment account is connected.',
  ],
  not_ready: ['payments_not_ready', 'Payments are not set up yet. Try again later.'],
} as const;

export const billingRoutes = new Hono()
  // ---- public: the plans the pricing page shows (cached; no visitor data, no price keys) ------------
  .get('/billing/public-plans', withDb, async c => {
    const pricing = await getPublicPricing(c.var.db, c.req.url);
    c.header('Cache-Control', 'public, max-age=60');
    return c.json(pricing);
  })

  // ---- a workspace's own billing -------------------------------------------------------------------
  .get('/workspaces/:id/billing', withViewer, requireAuth, withDb, requireWorkspaceRole('viewer'), async c => {
    const {db, workspaceId, member} = c.var;
    const [entitlements, cachedPlans, workspace, catalogue, boards, flowRuns] = await Promise.all([
      getEntitlements(db, workspaceId),
      cache.getOrSet(PLANS_CACHE_KEY, PLANS_TTL, async () =>
        (await db.planLimit.findMany({select: planSelect, orderBy: {rank: 'asc'}, take: 10})).map(row => ({...planOut(row), priceKey: row.priceKeyMonthly})),
      ),
      db.workspace.findUnique({where: {id: workspaceId}, select: {id: true, name: true, plan: true}}),
      catalogueStatus(c.req.url),
      openBoards(db, workspaceId),
      flowRunsUsed(db, workspaceId),
    ]);
    if (!entitlements || !workspace) return notFound(c);
    // What can be bought for real now (planOffer: price key, catalogue, and never a test payment on the live site).
    const {buyable, upgradeAvailable} = planOffer({
      plans: cachedPlans,
      current: entitlements.plan,
      entitled: entitlements.upgradeAvailable,
      catalogue,
      production: config.production,
    });
    const plans = cachedPlans.map(({priceKey, ...plan}) => ({...plan, purchasable: buyable(priceKey)}));
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      workspace,
      // Usage of the limits a plan sets (like Trello): members, open boards, flow runs this month. No storage limit.
      entitlements: {...entitlements, usage: {...entitlements.usage, boards, flowRuns}},
      plans,
      // REQ-8: false = nothing bigger can be bought right now: show no upgrade prompt, no "Change plan".
      upgradeAvailable,
      canManage: member.rank >= 3,
      payments: catalogue ? {ready: catalogue.ready, mode: catalogue.mode} : null,
    });
  })

  // REQ-2: the sole member (who owns it) ends its paid plan NOW, e.g. to delete their account without waiting for the
  // period to end. Not for a workspace with other members: they keep what was paid (cancel at period end instead).
  .post('/workspaces/:id/billing/end-now', withViewer, requireAuth, withDb, requireWorkspaceRole('owner'), async c => {
    const {db, workspaceId, viewer} = c.var;
    const others = await db.workspaceMember.findMany({where: {workspaceId, userId: {not: viewer.id!}}, select: {userId: true}, take: 1});
    if (others.length) {
      return c.json(problem('not_alone', 'Other people use this workspace: cancel the plan instead (it ends with the paid period).'), 409);
    }
    const ended = await endWorkspacePlansNow(db, c.req.url, workspaceId);
    if (!ended.ok) return c.json(problem(ended.code, ended.message), ended.status);
    await audit(db, {actorUserId: viewer.id, action: 'workspace.plan_ended_now', target: ['workspace', workspaceId], meta: {count: ended.ended}});
    c.header('Cache-Control', 'private, no-store');
    return c.json({workspaceId, plan: ended.plan, ended: ended.ended});
  })

  .post('/workspaces/:id/billing/checkout', checkoutBody, withViewer, requireAuth, withDb, requireWorkspaceRole('admin'), async c => {
    const {db, workspaceId, viewer} = c.var;
    const {plan, gateway} = c.req.valid('json');
    if (await softLimited(viewer.id!, 'checkout', 10, 600)) {
      c.header('Retry-After', '60');
      return c.json(problem('rate_limited', 'Too many checkout attempts. Wait a few minutes and try again.'), 429);
    }
    const [entitlements, plans, sale] = await Promise.all([
      getEntitlements(db, workspaceId),
      db.planLimit.findMany({select: planSelect, take: 10}),
      saleState(c.req.url),
    ]);
    if (!entitlements) return notFound(c);
    if (!entitlements.upgradeUi) return c.json(problem('billing_disabled', 'Plans are not needed right now: every feature is unlocked.'), 409);
    // REQ-1: on the live site a test payment grants no plan, so none is taken: "you're all set" would be untrue.
    if (sale !== 'on') {
      const [code, message] = SALE_REFUSAL[sale];
      return c.json(problem(code, message), 409);
    }
    const target = plans.find(row => row.plan === plan);
    const current = plans.find(row => row.plan === entitlements.plan);
    if (!target || target.priceKeyMonthly === '') return c.json(problem('not_found', 'That plan cannot be bought.'), 404);
    if (target.plan === entitlements.plan || (current && target.rank <= current.rank)) {
      return c.json(problem('not_an_upgrade', 'Choose a plan bigger than the current one.'), 409);
    }
    // A subscription for this plan or a bigger one is already running (a second tab, another admin, or one paid but not
    // yet applied): a second checkout would bill twice, and the hook cancels only LOWER plans.
    const [running] = await db.$queryRaw<{plan: string}[]>`
      SELECT p.plan FROM memberships m JOIN plan_limits p ON p.price_key_monthly = m.price_key AND p.price_key_monthly <> ''
      WHERE m.workspace_id = ${workspaceId} AND m.status IN ('active', 'trialing', 'past_due') AND m.access_ends_at IS NULL
        AND p.rank >= ${target.rank}
        AND (${!config.production}::boolean OR m.mode = 'live')
      LIMIT 1`;
    if (running) {
      return c.json(problem('already_subscribed', 'This workspace already has a subscription for this plan or a bigger one. Refresh the page to see it.'), 409);
    }
    // The price is named by KEY, from our own table: never an amount, never the browser's choice.
    const price = target.priceKeyMonthly;
    let chosen = gateway;
    if (!chosen) {
      const ways = await listGateways(c.req.url, price);
      if (ways.ok && ways.data.length > 1) return c.json({choose: true as const, gateways: ways.data});
      if (ways.ok && ways.data.length === 1) chosen = ways.data[0]!.slug;
    }
    // One open checkout per workspace, plan and way to pay for an hour, whoever starts it: two admins (or one admin
    // back after the platform's own 2-minute key) get the SAME checkout, never a second subscription billed alongside.
    const idempotencyKey = (await sha256Hex(`plan-checkout:${workspaceId}:${target.plan}:${chosen ?? ''}:${Math.floor(Date.now() / 3_600_000)}`)).slice(0, 48);
    const started = await createCheckout(c.req.url, {
      price,
      quantity: 1,
      idempotencyKey,
      successPath: '/thanks/',
      cancelPath: '/app/settings/billing',
      // The hook reads the workspace from `customerRef` (`<userId>:<workspaceId>`), set ONLY here.
      customerRef: `${viewer.id}:${workspaceId}`,
      metadata: {workspaceId: String(workspaceId), plan: target.plan},
      email: viewer.email ?? undefined,
      name: viewer.name ?? undefined,
      ...(chosen ? {gateway: chosen} : {}),
    });
    if (!started.ok) {
      const status = started.status === 404 ? 404 : started.status === 422 ? 422 : started.status === 0 ? 503 : 502;
      return c.json(problem(started.code.toLowerCase(), started.message), status);
    }
    c.header('Cache-Control', 'private, no-store');
    const {id, mode, embedded, paid} = started.data;
    // Already paid under this key (another admin just paid it): the thanks page, nothing new is started.
    if (paid) return c.json({choose: false as const, redirectUrl: `/thanks/?checkout=${encodeURIComponent(id)}`, id, mode, embedded: null});
    return c.json({choose: false as const, redirectUrl: `/checkout/?id=${encodeURIComponent(id)}`, id, mode, embedded: embedded ?? null});
  })

  // ---- the visitor's own workspaces (owner or admin) ------------------------------------------------
  .get('/billing/mine', withViewer, requireAuth, withDb, async c => {
    const rows = await c.var.db.workspaceMember.findMany({
      where: {userId: c.var.viewer.id!, role: {in: ['owner', 'admin']}, workspace: {archivedAt: null}},
      select: {
        role: true,
        workspace: {select: {id: true, name: true, plan: true, memberCount: true, storageUsedBytes: true, graceUntil: true}},
      },
      orderBy: {workspaceId: 'asc'},
      take: 50,
    });
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      workspaces: rows.map(({role, workspace}) => ({
        id: workspace.id,
        name: workspace.name,
        plan: workspace.plan,
        role,
        memberCount: workspace.memberCount,
        storageUsedBytes: Number(workspace.storageUsedBytes),
        graceUntil: workspace.graceUntil?.toISOString() ?? null,
      })),
    });
  })

  // ---- site owners: billing mode ---------------------------------------------------------------------
  .get('/billing/settings', withViewer, requireAuth, requirePermission(PERMISSIONS.BILLING_MANAGE), withDb, async c => {
    const [settings, payments] = await Promise.all([getAppSettings(c.var.db), paymentsStatus(c.req.url)]);
    c.header('Cache-Control', 'private, no-store');
    return c.json({billingMode: settings.billingMode, graceDays: settings.graceDays, payments});
  })

  .put('/billing/settings', settingsBody, withViewer, requireAuth, requirePermission(PERMISSIONS.BILLING_MANAGE), withDb, async c => {
    const {billingMode, graceDays} = c.req.valid('json');
    const db = c.var.db;
    // The saved row (not the cache) under a row lock: two saves at once cannot both move the running clocks.
    const {before, shifted} = await db.$transaction(async tx => {
      const [row] = await tx.$queryRaw<{billing_mode: string; grace_days: number}[]>`
        SELECT billing_mode, grace_days FROM app_settings WHERE id = 1 FOR UPDATE`;
      const prev = row
        ? {billingMode: (row.billing_mode === 'FREE_FOR_ALL' ? 'FREE_FOR_ALL' : 'PAID') as BillingMode, graceDays: row.grace_days}
        : {billingMode: 'PAID' as BillingMode, graceDays: 14};
      await tx.appSettings.upsert({
        where: {id: 1},
        create: {id: 1, billingMode, graceDays},
        update: {billingMode, graceDays},
        select: {id: true},
      });
      // MAP-13: the new length applies to grace periods already running, not only to new ones: each running clock
      // moves by the difference (14 -> 3 days: 11 days sooner; one that then lies in the past is over now).
      const moved =
        prev.graceDays !== graceDays
          ? await tx.$executeRaw`
              UPDATE workspaces SET grace_until = grace_until + make_interval(days => ${graceDays - prev.graceDays}::int)
              WHERE grace_until IS NOT NULL AND grace_until > now()`
          : 0;
      return {before: prev, shifted: Number(moved)};
    });
    await invalidateAppSettings();
    // Switching to PAID starts the grace clock of workspaces already over their plan; FREE_FOR_ALL clears it.
    if (before.billingMode !== billingMode) await startGraceForOverLimit(db);
    await audit(db, {
      actorUserId: c.var.viewer.id,
      action: 'billing.mode_changed',
      target: ['app_settings', 1],
      meta: {from: before.billingMode, to: billingMode, graceDays, fromGraceDays: before.graceDays, runningGraceMoved: shifted},
    });
    return c.json({billingMode, graceDays, runningGraceMoved: shifted});
  })

  // ---- site owners: billing alerts (REQ-8) ---------------------------------------------------------
  .get('/billing/alerts', withViewer, requireAuth, requirePermission(PERMISSIONS.BILLING_MANAGE), withDb, async c => {
    // Open ones, newest first: index billing_alerts(resolved_at, id DESC). Ids only (no email, no amount).
    const rows = await c.var.db.billingAlert.findMany({
      where: {resolvedAt: null},
      orderBy: {id: 'desc'},
      take: ALERTS_PAGE + 1,
      select: {
        id: true,
        kind: true,
        workspaceId: true,
        subscriptionId: true,
        checkoutId: true,
        priceKey: true,
        createdAt: true,
        lastSeenAt: true,
        emailedAt: true,
        emailProblem: true,
      },
    });
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      alerts: rows.slice(0, ALERTS_PAGE).map(row => ({
        id: row.id,
        kind: (BILLING_ALERT_KINDS as readonly string[]).includes(row.kind) ? row.kind : 'other',
        workspaceId: row.workspaceId,
        subscriptionId: row.subscriptionId,
        checkoutId: row.checkoutId,
        priceKey: row.priceKey,
        createdAt: row.createdAt.toISOString(),
        lastSeenAt: row.lastSeenAt.toISOString(),
        emailedAt: row.emailedAt?.toISOString() ?? null,
        emailProblem: row.emailProblem,
      })),
      more: rows.length > ALERTS_PAGE,
    });
  })

  .post('/billing/alerts/:id/resolve', withViewer, requireAuth, requirePermission(PERMISSIONS.BILLING_MANAGE), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such open alert.'), 404);
    const db = c.var.db;
    // Conditional: resolving twice (two tabs) changes it once; the second answers 404.
    const {count} = await db.billingAlert.updateMany({where: {id, resolvedAt: null}, data: {resolvedAt: new Date()}});
    if (!count) return c.json(problem('not_found', 'No such open alert.'), 404);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'billing.alert_resolved', target: ['billing_alert', id], meta: {}});
    return c.json({id, resolved: true});
  })

  // ---- site owners: where billing alerts are emailed (REQ-8 follow-up) ------------------------------
  .get('/billing/alert-email', withViewer, requireAuth, requirePermission(PERMISSIONS.BILLING_MANAGE), withDb, async c => {
    const row = await c.var.db.appSettings.findUnique({where: {id: 1}, select: {alertEmail: true}});
    c.header('Cache-Control', 'private, no-store');
    return c.json({email: row?.alertEmail ?? ''});
  })

  .put('/billing/alert-email', alertEmailBody, withViewer, requireAuth, requirePermission(PERMISSIONS.BILLING_MANAGE), withDb, async c => {
    const {email} = c.req.valid('json');
    const db = c.var.db;
    // Not in getAppSettings (that one is cached and read for every visitor): nothing to invalidate.
    await db.appSettings.upsert({where: {id: 1}, create: {id: 1, alertEmail: email}, update: {alertEmail: email}, select: {id: true}});
    // Whether one is set, never the address itself.
    await audit(db, {actorUserId: c.var.viewer.id, action: 'billing.alert_email_changed', target: ['app_settings', 1], meta: {set: email !== null}});
    c.header('Cache-Control', 'private, no-store');
    return c.json({email: email ?? ''});
  })

  // ---- site owners: plan limits --------------------------------------------------------------------
  .get('/billing/plans', withViewer, requireAuth, requirePermission(PERMISSIONS.PLANS_MANAGE), withDb, async c => {
    const rows = await c.var.db.planLimit.findMany({select: {...planSelect, updatedAt: true}, orderBy: {rank: 'asc'}, take: 10});
    c.header('Cache-Control', 'private, no-store');
    return c.json({plans: rows.map(row => ({...planOut(row), priceKey: row.priceKeyMonthly, updatedAt: row.updatedAt.toISOString()}))});
  })

  .patch('/billing/plans/:plan', planBody, withViewer, requireAuth, requirePermission(PERMISSIONS.PLANS_MANAGE), withDb, async c => {
    const plan = c.req.param('plan');
    if (!PLAN_RE.test(plan)) return c.json(problem('not_found', 'No such plan.'), 404);
    const db = c.var.db;
    const data = c.req.valid('json');
    // `updateMany` keeps "not found" a plain count of 0 (no throw) and never creates a plan.
    const {count} = await db.planLimit.updateMany({where: {plan}, data});
    if (!count) return c.json(problem('not_found', 'No such plan.'), 404);
    await invalidateAppSettings();
    await Promise.all([cache.del(PLANS_CACHE_KEY), clearPublicPlans()]);
    // Limits lowered: workspaces on this plan that are now over start their grace period.
    await startGraceForOverLimit(db, {plan});
    await audit(db, {
      actorUserId: c.var.viewer.id,
      action: 'plan.limits_changed',
      target: ['plan_limits', plan],
      meta: {maxMembers: data.maxMembers, maxBoards: data.maxBoards, flowRunsPerMonth: data.flowRunsPerMonth, auditLog: data.auditLog},
    });
    const row = await db.planLimit.findUnique({where: {plan}, select: {...planSelect, updatedAt: true}});
    return row ? c.json({plan: {...planOut(row), priceKey: row.priceKeyMonthly, updatedAt: row.updatedAt.toISOString()}}) : notFound(c, 'plan');
  })

  // ---- site staff: every workspace -------------------------------------------------------------------
  .get('/billing/workspaces', beforeQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.WORKSPACE_READ), withDb, async c => {
    const {before} = c.req.valid('query');
    const db = c.var.db;
    const rows = await db.workspace.findMany({
      where: before ? {id: {lt: before}} : undefined,
      select: {id: true, name: true, slug: true, plan: true, memberCount: true, storageUsedBytes: true, graceUntil: true, createdAt: true},
      orderBy: {id: 'desc'},
      take: PAGE_SIZE + 1,
    });
    const page = rows.slice(0, PAGE_SIZE);
    // Every staff access to other people's workspaces is on the record (no names, no emails).
    await audit(db, {actorUserId: c.var.viewer.id, action: 'workspace.staff_list', target: ['workspace', 'all'], meta: {count: page.length}});
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      workspaces: page.map(row => ({
        id: row.id,
        name: row.name,
        slug: row.slug,
        plan: row.plan,
        memberCount: row.memberCount,
        storageUsedBytes: Number(row.storageUsedBytes),
        graceUntil: row.graceUntil?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
      nextBefore: rows.length > PAGE_SIZE ? page.at(-1)!.id : null,
    });
  });

/** `{ready, mode, keys}` of the payment account (keys: the catalogue's price keys), or null when the platform cannot say (never throws). */
async function catalogueStatus(url: string): Promise<{ready: boolean; mode: 'test' | 'live'; keys: Set<string>} | null> {
  try {
    const catalogue = await listPrices(url, {ttlSeconds: 60});
    return catalogue.ok
      ? {ready: catalogue.data.ready, mode: catalogue.data.mode, keys: new Set(catalogue.data.prices.map(price => price.key))}
      : null;
  } catch {
    return null;
  }
}

/** `{ready, mode}` of the payment account, or null when the platform cannot say (never throws). */
async function paymentsStatus(url: string): Promise<{ready: boolean; mode: 'test' | 'live'} | null> {
  const status = await catalogueStatus(url);
  return status ? {ready: status.ready, mode: status.mode} : null;
}

/** Subscriptions one call ends at most (a workspace has one, two during an upgrade). */
const END_NOW_MAX = 5;

/**
 * REQ-2: ends EVERY subscription of a workspace that still grants it a plan NOW (not at the period's end) and applies
 * the plan (free when none is left). For account deletion by the workspace's only member (`POST
 * /workspaces/:id/billing/end-now`; the caller checks who may). A subscription the platform no longer knows is
 * recorded as ended here. Idempotent: nothing granting left is `{ok: true, ended: 0}`.
 */
export async function endWorkspacePlansNow(
  db: PrismaClient,
  url: string,
  workspaceId: number,
): Promise<{ok: true; plan: string; ended: number} | {ok: false; status: 502 | 503; code: string; message: string}> {
  const subs = await db.membership.findMany({
    where: {workspaceId, OR: [{status: {in: ['active', 'trialing', 'past_due']}}, {accessEndsAt: {gt: new Date()}}]},
    select: {subscriptionId: true, priceKey: true, mode: true},
    orderBy: {id: 'asc'},
    take: END_NOW_MAX,
  });
  let ended = 0;
  for (const sub of subs) {
    const done = await cancelMembership(url, sub.subscriptionId, false);
    let now: PlatformMembership;
    if (done.ok) {
      now = done.data;
      await recordMembership(now, sub.mode);
    } else if (done.status === 404) {
      // Gone on the platform: ended here too.
      const at = new Date();
      await db.membership.updateMany({where: {subscriptionId: sub.subscriptionId}, data: {status: 'canceled', accessEndsAt: at}});
      now = {id: sub.subscriptionId, price: sub.priceKey, email: null, status: 'canceled', currentPeriodEnd: null, accessEndsAt: at.toISOString(), customerRef: `0:${workspaceId}`, checkoutId: null};
    } else {
      return {ok: false, status: done.status === 0 ? 503 : 502, code: done.code.toLowerCase(), message: done.message};
    }
    // applyWorkspacePlan reads only the workspace from the reference: name it here, whatever the answer carried.
    await applyWorkspacePlan({...now, customerRef: `0:${workspaceId}`}, sub.mode);
    ended += 1;
  }
  const row = await db.workspace.findUnique({where: {id: workspaceId}, select: {plan: true}});
  return {ok: true, plan: row?.plan ?? 'free', ended};
}
