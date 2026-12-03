import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

/**
 * Audit 2026-12-03, fix group 1.5 (billing honesty), against a real Postgres:
 *   REQ-1  the live site in test mode: no upgrade offered, the plan checkout refused, no grace clock;
 *   REQ-3  a grace clock that starts tells each owner and admin once, and once more 3 days before read-only;
 *   REQ-7  ownership never goes to a suspended account;
 *   REQ-8  money events that need a person become billing alerts the site owner sees and resolves.
 */

const live = vi.hoisted(() => ({production: false, mode: 'test' as 'test' | 'live'}));

// `config.production` is a build flag: this file turns it on for the REQ-1 cases only (the cache stays in memory).
vi.mock('../../src/platform/config', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/platform/config')>();
  return {
    config: new Proxy(original.config, {get: (target, key, receiver) => (key === 'production' ? live.production : Reflect.get(target, key, receiver))}),
  };
});
vi.mock('../../src/platform/payments', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/platform/payments')>();
  return {
    ...original,
    listPrices: async () => ({
      ok: true as const,
      data: {ready: true, mode: live.mode, prices: [{key: 'pro-monthly'}, {key: 'team-monthly'}]},
    }),
  };
});

import {setCacheModeForTests} from '../../src/platform/cache';
import {app} from '../../src/server/app';
import {forgetEntitlements, getEntitlements, startGraceForOverLimit} from '../../src/server/entitlements';
import {sweepGraceNotices} from '../../src/server/grace-notices';
import {paymentHooks} from '../../src/server/payments-hooks';
import {resetSaleStateForTests} from '../../src/server/plans-on-sale';
import {type Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

describe.skipIf(!DATABASE_URL)('billing honesty (integration, real Postgres)', () => {
  let ann: Browser; // owner
  let cy: Browser; // admin
  let bob: Browser; // member
  let site: Browser; // the site's owner (site:billing:manage)
  const ids = {ann: 0, cy: 0, bob: 0, su: 0};
  let seq = 0;

  beforeAll(async () => {
    configureEnv();
    setCacheModeForTests('memory');
    await resetDatabase();
    await db.$executeRaw`DELETE FROM billing_alerts`;
    await db.appSettings.update({where: {id: 1}, data: {billingMode: 'PAID', graceDays: 14}});
    ann = await signedIn(app, 'ann.bh@example.test', undefined, '203.0.113.81');
    cy = await signedIn(app, 'cy.bh@example.test', undefined, '203.0.113.82');
    bob = await signedIn(app, 'bob.bh@example.test', undefined, '203.0.113.83');
    await signedIn(app, 'su.bh@example.test', undefined, '203.0.113.84');
    site = await ownerSignedIn(app, undefined, '203.0.113.85');
    for (const k of Object.keys(ids) as (keyof typeof ids)[]) ids[k] = await userId(`${k}.bh@example.test`);
  });
  afterAll(async () => {
    setCacheModeForTests(null);
    await db.$disconnect();
  });
  beforeEach(() => resetSaleStateForTests());
  afterEach(() => {
    live.production = false;
    live.mode = 'test';
  });

  /** A workspace made directly: ann owner, cy admin, bob member, plus `extra` uncounted members (memberCount = 3 + extra). */
  async function workspace(extra = 0, plan = 'free') {
    seq += 1;
    const w = await db.workspace.create({
      data: {
        name: `WS ${seq}`,
        slug: `ws-bh-${seq}`,
        createdBy: ids.ann,
        plan,
        memberCount: 3 + extra,
        members: {create: [{userId: ids.ann, role: 'owner'}, {userId: ids.cy, role: 'admin'}, {userId: ids.bob, role: 'member'}]},
      },
      select: {id: true},
    });
    return w.id;
  }
  const notices = (workspaceId: number, kind: string) =>
    db.notification.findMany({where: {workspaceId, kind}, select: {userId: true}, orderBy: {userId: 'asc'}}).then(rows => rows.map(r => r.userId));

  /* ------------------------------------------------------------------ REQ-3 */

  it('REQ-3: a grace clock that starts notifies each owner and admin exactly once (never a plain member)', async () => {
    const ws = await workspace(10); // 13 members on a 10-member free plan
    expect(await startGraceForOverLimit(db, {workspaceId: ws})).toBe(1);
    expect(await notices(ws, 'grace_started')).toEqual([ids.ann, ids.cy].sort((a, b) => a - b));
    // Again (a retry, the read path, the daily sweep): no second notice for the same clock.
    await startGraceForOverLimit(db, {workspaceId: ws});
    await getEntitlements(Object.create(db), ws);
    expect((await sweepGraceNotices(db)).started).toBe(0);
    expect(await notices(ws, 'grace_started')).toHaveLength(2);
    // The owner sees it in the bell, and the shell's workspace list carries the date for the banner.
    const bell = await ann.get(`/site-api/notifications?workspaceId=${ws}`);
    expect(bell.json.items.map((n: {kind: string}) => n.kind)).toContain('grace_started');
    const list = await bob.get('/site-api/workspaces');
    const row = list.json.items.find((w: {id: number}) => w.id === ws);
    expect(typeof row.graceUntil).toBe('string');
    expect(Date.parse(row.graceUntil)).toBeGreaterThan(Date.now() + 13 * 86_400_000);
  });

  it('REQ-3: the "read-only in 3 days" reminder goes out once; a new clock after the old one ended notifies again', async () => {
    const ws = await workspace(10);
    await startGraceForOverLimit(db, {workspaceId: ws});
    // Not yet within 3 days: no reminder.
    await sweepGraceNotices(db);
    expect(await notices(ws, 'grace_ending')).toEqual([]);
    await db.$executeRaw`UPDATE workspaces SET grace_until = now() + interval '2 days' WHERE id = ${ws}`;
    expect((await sweepGraceNotices(db)).ending).toBeGreaterThanOrEqual(1);
    expect(await notices(ws, 'grace_ending')).toEqual([ids.ann, ids.cy].sort((a, b) => a - b));
    await sweepGraceNotices(db);
    expect(await notices(ws, 'grace_ending')).toHaveLength(2);
    // Back under the limit: the clock ends (and its notice state with it). Over again later: a fresh notice.
    await db.workspace.update({where: {id: ws}, data: {memberCount: 3}});
    await startGraceForOverLimit(db, {workspaceId: ws});
    expect((await db.workspace.findUniqueOrThrow({where: {id: ws}, select: {graceUntil: true, graceNotice: true}}))).toEqual({graceUntil: null, graceNotice: 0});
    await db.workspace.update({where: {id: ws}, data: {memberCount: 13}});
    await startGraceForOverLimit(db, {workspaceId: ws});
    expect(await notices(ws, 'grace_started')).toHaveLength(4);
  });

  /* ------------------------------------------------------------------ REQ-1 */

  it('REQ-1: live site, catalogue in test mode: no upgrade offered, the checkout is refused, no grace clock starts', async () => {
    const ws = await workspace(10);
    live.production = true;
    live.mode = 'test';
    const billing = await ann.get(`/site-api/workspaces/${ws}/billing`);
    expect(billing.status).toBe(200);
    expect(billing.json.upgradeAvailable).toBe(false);
    expect(billing.json.entitlements).toMatchObject({overLimit: true, inGrace: false, graceUntil: null, readOnly: false});
    expect(billing.json.plans.some((p: {purchasable: boolean}) => p.purchasable)).toBe(false);
    const checkout = await ann.post(`/site-api/workspaces/${ws}/billing/checkout`, {plan: 'pro'});
    expect(checkout.status).toBe(409);
    expect(checkout.json.error).toBe('payments_test_mode');
    expect(await startGraceForOverLimit(db, {workspaceId: ws})).toBe(0);
    expect((await db.workspace.findUniqueOrThrow({where: {id: ws}, select: {graceUntil: true}})).graceUntil).toBeNull();
    expect(await notices(ws, 'grace_started')).toEqual([]);

    // The owner connects a live gateway: plans are on sale, the clock starts and its owners are told.
    live.mode = 'live';
    resetSaleStateForTests();
    forgetEntitlements(db, ws);
    expect(await startGraceForOverLimit(db, {workspaceId: ws})).toBe(1);
    expect(await notices(ws, 'grace_started')).toHaveLength(2);
    const after = await ann.get(`/site-api/workspaces/${ws}/billing`);
    expect(after.json.upgradeAvailable).toBe(true);
  });

  /* ------------------------------------------------------------------ REQ-7 */

  it('REQ-7: ownership never goes to a suspended account (409 user_inactive, roles unchanged); the picker leaves it out', async () => {
    const ws = await workspace();
    await db.workspaceMember.create({data: {workspaceId: ws, userId: ids.su, role: 'member'}});
    await db.workspace.update({where: {id: ws}, data: {memberCount: 4}});
    await db.user.update({where: {id: ids.su}, data: {status: 'suspended'}});
    try {
      const res = await ann.post(`/site-api/workspaces/${ws}/transfer`, {userId: ids.su});
      expect(res.status).toBe(409);
      expect(res.json.error).toBe('user_inactive');
      const roles = await db.workspaceMember.findMany({where: {workspaceId: ws}, select: {userId: true, role: true}});
      expect(roles.find(r => r.userId === ids.su)?.role).toBe('member');
      expect(roles.find(r => r.userId === ids.ann)?.role).toBe('owner');
      const picker = await ann.get(`/site-api/workspaces/${ws}/transfer-candidates`);
      expect(picker.status).toBe(200);
      expect(picker.json.items.map((c: {userId: number}) => c.userId).sort()).toEqual([ids.cy, ids.bob].sort((a, b) => a - b));
      expect(JSON.stringify(picker.json)).not.toContain('@');
      // Owner only.
      expect((await cy.get(`/site-api/workspaces/${ws}/transfer-candidates`)).status).toBe(403);
      // An active member still can.
      expect((await ann.post(`/site-api/workspaces/${ws}/transfer`, {userId: ids.bob})).status).toBe(200);
    } finally {
      await db.user.update({where: {id: ids.su}, data: {status: 'active'}});
    }
  });

  /* ------------------------------------------------------------------ REQ-8 */

  it('REQ-8: a plan payment for a workspace that no longer exists becomes one billing alert (a retry adds none)', async () => {
    const membership = {
      id: 'sub_bh_gone',
      price: 'pro-monthly',
      email: null,
      status: 'active' as const,
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      accessEndsAt: null,
      customerRef: `${ids.ann}:987654`,
      checkoutId: 'pcs_bh_gone',
    };
    const event = {id: 'evt_bh_gone', type: 'membership.started' as const, mode: 'test' as const, createdAt: new Date().toISOString(), source: 'event' as const};
    await paymentHooks.onMembershipChanged!(membership, event);
    await paymentHooks.onMembershipChanged!(membership, {...event, source: 'confirm'});
    const rows = await db.billingAlert.findMany({where: {kind: 'workspace_missing'}, select: {workspaceId: true, subscriptionId: true, resolvedAt: true}});
    expect(rows).toEqual([{workspaceId: 987654, subscriptionId: 'sub_bh_gone', resolvedAt: null}]);
  });

  it('REQ-8: a full refund matching several subscriptions becomes a billing alert; none is cancelled', async () => {
    const ws = await workspace(0, 'pro');
    await db.order.create({
      data: {checkoutId: 'pcs_bh_refund', status: 'paid', priceKey: 'pro-monthly', mode: 'test', userId: ids.cy, quantity: 1, amountCents: 900, currency: 'USD', metadata: {workspaceId: String(ws)}},
    });
    for (const sub of ['sub_bh_r1', 'sub_bh_r2']) {
      await db.membership.create({data: {subscriptionId: sub, priceKey: 'pro-monthly', status: 'active', userId: ids.cy, workspaceId: ws}});
    }
    await paymentHooks.onRefund!({checkoutId: 'pcs_bh_refund', full: true} as never, {} as never);
    await paymentHooks.onRefund!({checkoutId: 'pcs_bh_refund', full: true} as never, {} as never);
    const rows = await db.billingAlert.findMany({where: {kind: 'refund_ambiguous'}, select: {workspaceId: true, checkoutId: true}});
    expect(rows).toEqual([{workspaceId: ws, checkoutId: 'pcs_bh_refund'}]);
    expect(await db.membership.count({where: {workspaceId: ws, status: 'active'}})).toBe(2);
  });

  it('REQ-8: only the site owner reads and resolves alerts (403 for everyone else, 404 when already resolved)', async () => {
    for (const who of [ann, cy, bob]) {
      expect((await who.get('/site-api/billing/alerts')).status).toBe(403);
    }
    const list = await site.get('/site-api/billing/alerts');
    expect(list.status).toBe(200);
    const kinds = (list.json.alerts as {kind: string}[]).map(a => a.kind).sort();
    expect(kinds).toEqual(['refund_ambiguous', 'workspace_missing']);
    expect(JSON.stringify(list.json)).not.toContain('@');
    const id = (list.json.alerts as {id: number; kind: string}[]).find(a => a.kind === 'workspace_missing')!.id;
    expect((await ann.post(`/site-api/billing/alerts/${id}/resolve`, {})).status).toBe(403);
    expect((await site.post(`/site-api/billing/alerts/${id}/resolve`, {})).status).toBe(200);
    expect((await site.post(`/site-api/billing/alerts/${id}/resolve`, {})).status).toBe(404);
    const open = await site.get('/site-api/billing/alerts');
    expect((open.json.alerts as {kind: string}[]).map(a => a.kind)).toEqual(['refund_ambiguous']);
  });
});
