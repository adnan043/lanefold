import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {forgetEntitlements, getEntitlements} from '../../src/server/entitlements';
import {cleanupOld, sweepEndedMemberships} from '../../src/server/jobs/sweeps';
import {applyWorkspacePlan, paymentHooks} from '../../src/server/payments-hooks';
import {MAX_OWN_WORKSPACES, ownedWorkspaceCount} from '../../src/server/workspace-cap';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Billing, members and workspace fixes from the audit (fix agent "billing"), against a real Postgres:
 * MAP-1, MAP-5, MAP-6, MAP-12/API-3/API-8, MAP-13, MAP-14, REQ-2, REQ-4/5, REQ-6, REQ-7, REQ-8, CODE-2, DATA-4/PRIV-8.
 */

/* ---- a fake payments platform: cancel and checkout answers, every call recorded --------------------------------- */
type Call = {url: string; body: Record<string, unknown>};
const calls: Call[] = [];
let checkoutStatus = 404;
const harnessFetch = globalThis.fetch;
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const cancel = url.match(/\/api\/site\/v1\/payments\/memberships\/([^/]+)\/cancel$/);
  if (cancel) {
    const body = JSON.parse(String(init?.body ?? '{}')) as {atPeriodEnd?: boolean};
    calls.push({url, body});
    const ends = body.atPeriodEnd === false ? new Date(Date.now() - 1000) : new Date(Date.now() + 20 * 86_400_000);
    const membership = {
      id: decodeURIComponent(cancel[1]!),
      price: 'team-monthly',
      email: null,
      status: 'canceled',
      currentPeriodEnd: ends.toISOString(),
      accessEndsAt: ends.toISOString(),
      customerRef: null,
      checkoutId: null,
    };
    return new Response(JSON.stringify({data: {membership}}), {status: 200});
  }
  if (/\/api\/site\/v1\/payments\/checkout\/pcs_/.test(url)) {
    calls.push({url, body: {}});
    return new Response(JSON.stringify({errors: [{code: 'E_UPSTREAM', message: 'Payments are busy.'}]}), {status: checkoutStatus});
  }
  return harnessFetch(input, init);
};

describe.skipIf(!DATABASE_URL)('billing fixes (integration, real Postgres)', () => {
  let ann: Browser; // owner
  let cy: Browser; // admin, buys plans
  let bob: Browser; // member
  let dee: Browser; // second admin / outsider
  let eve: Browser; // token guesser
  const ids = {ann: 0, cy: 0, bob: 0, dee: 0, eve: 0};
  let seq = 0;

  beforeAll(async () => {
    configureEnv();
    await resetDatabase();
    ann = await signedIn(app, 'ann.bf@example.test', undefined, '203.0.113.71');
    cy = await signedIn(app, 'cy.bf@example.test', undefined, '203.0.113.72');
    bob = await signedIn(app, 'bob.bf@example.test', undefined, '203.0.113.73');
    dee = await signedIn(app, 'dee.bf@example.test', undefined, '203.0.113.74');
    eve = await signedIn(app, 'eve.bf@example.test', undefined, '203.0.113.75');
    for (const k of Object.keys(ids) as (keyof typeof ids)[]) ids[k] = await userId(`${k}.bf@example.test`);
  });
  afterAll(async () => {
    await db.planLimit.update({where: {plan: 'pro'}, data: {priceKeyMonthly: 'pro-monthly'}});
    await db.planLimit.update({where: {plan: 'team'}, data: {priceKeyMonthly: 'team-monthly'}});
    await db.appSettings.update({where: {id: 1}, data: {billingMode: 'PAID', graceDays: 14}});
    await db.$disconnect();
  });
  beforeEach(() => {
    calls.length = 0;
    checkoutStatus = 404;
  });

  /** A workspace made directly: `members` as [userId, role]; memberCount follows unless given. */
  async function workspace(members: [number, string][], extra: {plan?: string; memberCount?: number; graceUntil?: Date | null; archivedAt?: Date} = {}) {
    seq += 1;
    const w = await db.workspace.create({
      data: {
        name: `WS ${seq}`,
        slug: `ws-bf-${seq}`,
        createdBy: members[0]![0],
        memberCount: extra.memberCount ?? members.length,
        plan: extra.plan ?? 'free',
        graceUntil: extra.graceUntil ?? null,
        archivedAt: extra.archivedAt ?? null,
        members: {create: members.map(([uid, role]) => ({userId: uid, role}))},
      },
      select: {id: true, name: true},
    });
    return w;
  }

  /* ------------------------------------------------------------------ MAP-1 */

  it('MAP-1: a buyer removed from the workspace still sees and can cancel (at period end) their own subscription', async () => {
    const w = await workspace([[ids.ann, 'owner'], [ids.cy, 'admin']], {plan: 'team'});
    await db.membership.create({data: {subscriptionId: `sub_map1_${w.id}`, priceKey: 'team-monthly', status: 'active', userId: ids.cy, workspaceId: w.id}});
    expect((await ann.request('DELETE', `/site-api/workspaces/${w.id}/members/${ids.cy}`)).status).toBe(200);
    const list = await cy.get('/site-api/memberships');
    expect(list.status).toBe(200);
    const row = (list.json.memberships as {subscriptionId: string; canCancel: boolean}[]).find(m => m.subscriptionId === `sub_map1_${w.id}`);
    expect(row?.canCancel).toBe(true);
    // Asked for "now": a buyer outside the workspace stops renewals only, the members keep the paid period.
    const res = await cy.post(`/site-api/memberships/sub_map1_${w.id}/cancel`, {atPeriodEnd: false});
    expect(res.status).toBe(200);
    expect(calls.at(-1)?.body.atPeriodEnd).toBe(true);
    // The owner still sees and can cancel it; an unrelated user cannot.
    expect((await dee.post(`/site-api/memberships/sub_map1_${w.id}/cancel`, {})).status).toBe(404);
    const owners = await ann.get('/site-api/memberships');
    expect((owners.json.memberships as {subscriptionId: string; canCancel: boolean}[]).find(m => m.subscriptionId === `sub_map1_${w.id}`)?.canCancel).toBe(true);
  });

  it('MAP-1: a buyer demoted to member can still cancel; another admin who did not buy it cannot', async () => {
    const w = await workspace([[ids.ann, 'owner'], [ids.cy, 'admin'], [ids.dee, 'admin']], {plan: 'team'});
    await db.membership.create({data: {subscriptionId: `sub_map1d_${w.id}`, priceKey: 'team-monthly', status: 'active', userId: ids.cy, workspaceId: w.id}});
    expect((await ann.request('PATCH', `/site-api/workspaces/${w.id}/members/${ids.cy}`, {role: 'member'})).status).toBe(200);
    expect((await dee.post(`/site-api/memberships/sub_map1d_${w.id}/cancel`, {})).status).toBe(404);
    expect((await cy.post(`/site-api/memberships/sub_map1d_${w.id}/cancel`, {})).status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  /* ------------------------------------------------------------------ MAP-5 */

  it('MAP-5: archiving a workspace whose plan still renews is a 409; after cancelling it archives', async () => {
    const w = await workspace([[ids.ann, 'owner']], {plan: 'team'});
    await db.membership.create({data: {subscriptionId: `sub_map5_${w.id}`, priceKey: 'team-monthly', status: 'active', userId: ids.ann, workspaceId: w.id}});
    const refused = await ann.post(`/site-api/workspaces/${w.id}/archive`, {confirmName: w.name});
    expect(refused.status).toBe(409);
    expect(refused.json.error ?? refused.json.code).toBe('plan_active');
    expect((await db.workspace.findUniqueOrThrow({where: {id: w.id}})).archivedAt).toBeNull();
    expect((await ann.post(`/site-api/memberships/sub_map5_${w.id}/cancel`, {})).status).toBe(200);
    expect((await ann.post(`/site-api/workspaces/${w.id}/archive`, {confirmName: w.name})).status).toBe(200);
  });

  /* ------------------------------------------------------------------ MAP-6 */

  it('MAP-6: a board invite id sent to the workspace invite delete/resend routes is a 404 and stays', async () => {
    const w = await workspace([[ids.ann, 'owner']]);
    const board = await db.board.create({data: {workspaceId: w.id, name: 'Board'}, select: {id: true}});
    const inv = await db.workspaceInvite.create({
      data: {workspaceId: w.id, tokenHash: `bf-map6-${w.id}`.padEnd(64, '0'), role: 'guest', boardId: board.id, boardRole: 'member', emailHash: 'x'.repeat(64), emailStatus: 'failed', expiresAt: new Date(Date.now() + 86_400_000), createdBy: ids.ann},
      select: {id: true},
    });
    expect((await ann.request('DELETE', `/site-api/workspaces/${w.id}/invites/${inv.id}`)).status).toBe(404);
    expect((await ann.post(`/site-api/workspaces/${w.id}/invites/${inv.id}/email`, {email: 'x@example.test'})).status).toBe(404);
    expect(await db.workspaceInvite.count({where: {id: inv.id}})).toBe(1);
  });

  /* ------------------------------------------------------------------ MAP-12 / API-3 / API-8 */

  it('API-8 + API-3: 36 parallel join-link creates give exactly 30 links, the rest 429', async () => {
    const w = await workspace([[ids.ann, 'owner']], {plan: 'team'});
    const answers = await Promise.all(Array.from({length: 36}, () => ann.post(`/site-api/workspaces/${w.id}/join-links`, {role: 'member', maxUses: 1})));
    const statuses = answers.map(a => a.status);
    expect(statuses.filter(s => s === 201)).toHaveLength(30);
    expect(statuses.filter(s => s === 429)).toHaveLength(6);
    expect(await db.workspaceJoinLink.count({where: {workspaceId: w.id}})).toBe(30);
    // Invites share the same hourly cap: the 31st of the hour is refused.
    expect((await ann.post(`/site-api/workspaces/${w.id}/invites`, {role: 'member', expiresInDays: 7})).status).toBe(429);
  });

  it('MAP-12: parallel bad invite tokens: at most 10 are checked, the rest 429; a good token leaves no miss behind', async () => {
    const bad = () => `iv_${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')}`;
    const answers = await Promise.all(Array.from({length: 14}, () => eve.post('/site-api/invites/accept', {token: bad()})));
    const statuses = answers.map(a => a.status);
    expect(statuses.filter(s => s !== 429)).toHaveLength(10);
    expect(statuses.filter(s => s === 429)).toHaveLength(4);
    // Good tokens do not count as misses.
    const w = await workspace([[ids.ann, 'owner']]);
    const invite = await ann.post(`/site-api/workspaces/${w.id}/invites`, {role: 'member', expiresInDays: 7});
    expect((await dee.post('/site-api/invites/accept', {token: invite.json.token})).status).toBe(201);
    expect(await db.auditEvent.count({where: {actorUserId: ids.dee, action: 'workspace.invite.miss'}})).toBe(0);
  });

  /* ------------------------------------------------------------------ MAP-13 */

  it('MAP-13: lowering the grace days moves grace periods already running; an expired one is left alone', async () => {
    const owner = await ownerBrowser();
    const running = new Date(Date.now() + 10 * 86_400_000);
    const expired = new Date(Date.now() - 86_400_000);
    const a = await workspace([[ids.ann, 'owner']], {graceUntil: running});
    const b = await workspace([[ids.ann, 'owner']], {graceUntil: expired});
    await db.appSettings.update({where: {id: 1}, data: {graceDays: 14}});
    const res = await owner.request('PUT', '/site-api/billing/settings', {billingMode: 'PAID', graceDays: 3});
    expect(res.status).toBe(200);
    const [ra, rb] = await Promise.all([db.workspace.findUniqueOrThrow({where: {id: a.id}}), db.workspace.findUniqueOrThrow({where: {id: b.id}})]);
    expect(Math.round((running.getTime() - ra.graceUntil!.getTime()) / 86_400_000)).toBe(11);
    expect(rb.graceUntil?.getTime()).toBe(expired.getTime());
    await owner.request('PUT', '/site-api/billing/settings', {billingMode: 'PAID', graceDays: 14});
  });

  /* ------------------------------------------------------------------ MAP-14 */

  it('MAP-14: a plan change writes the plan only, never workspaces.member_limit', async () => {
    const w = await workspace([[ids.ann, 'owner']]);
    await db.$executeRaw`UPDATE workspaces SET member_limit = 777 WHERE id = ${w.id}`;
    const sub = {id: `sub_map14_${w.id}`, price: 'pro-monthly', email: null, status: 'active', currentPeriodEnd: null, accessEndsAt: null, customerRef: `${ids.ann}:${w.id}`, checkoutId: null};
    expect((await applyWorkspacePlan(sub as never, 'test')).changed).toBe(true);
    const row = await db.workspace.findUniqueOrThrow({where: {id: w.id}});
    expect(row.plan).toBe('pro');
    expect(row.memberLimit).toBe(777);
  });

  /* ------------------------------------------------------------------ REQ-4 / REQ-5 / MAP-17 */

  it('REQ-5: the cap counts live workspaces the person OWNS (not ones they created and handed over)', async () => {
    await db.workspace.deleteMany({where: {members: {some: {userId: ids.bob}}}});
    const made = [];
    for (let i = 0; i < 3; i++) made.push(await workspace([[ids.bob, 'owner'], [ids.dee, 'admin']]));
    expect(await ownedWorkspaceCount(db, ids.bob)).toBe(3);
    // Transfer one away: it counts for the new owner, not for its creator.
    expect((await bob.post(`/site-api/workspaces/${made[0]!.id}/transfer`, {userId: ids.dee})).status).toBe(200);
    expect(await ownedWorkspaceCount(db, ids.bob)).toBe(2);
    await db.workspace.deleteMany({where: {id: {in: made.map(m => m.id)}}});
  });

  it('REQ-4: restoring an archived workspace at the cap is a 409; transfer to someone at the cap is a 409', async () => {
    await db.workspace.deleteMany({where: {members: {some: {userId: ids.bob}}}});
    const live = [];
    for (let i = 0; i < MAX_OWN_WORKSPACES; i++) live.push(await workspace([[ids.bob, 'owner']]));
    const archived = await workspace([[ids.bob, 'owner']], {archivedAt: new Date()});
    const restore = await bob.post(`/site-api/workspaces/${archived.id}/restore`);
    expect(restore.status).toBe(409);
    expect(restore.json.error ?? restore.json.code).toBe('limit_reached');
    // Someone else's archived workspace: still the generic 404.
    expect((await dee.post(`/site-api/workspaces/${archived.id}/restore`)).status).toBe(404);
    // A transfer to bob (at the cap) is refused too.
    const other = await workspace([[ids.dee, 'owner'], [ids.bob, 'member']]);
    expect((await dee.post(`/site-api/workspaces/${other.id}/transfer`, {userId: ids.bob})).status).toBe(409);
    // One archived: the restore fits again.
    await db.workspace.update({where: {id: live[0]!.id}, data: {archivedAt: new Date()}});
    expect((await bob.post(`/site-api/workspaces/${archived.id}/restore`)).status).toBe(200);
    await db.workspace.deleteMany({where: {id: {in: [...live.map(l => l.id), archived.id, other.id]}}});
  });

  /* ------------------------------------------------------------------ REQ-6 */

  it('REQ-6: renaming a read-only workspace is refused like other writes', async () => {
    const w = await workspace([[ids.ann, 'owner']], {memberCount: 11, graceUntil: new Date(Date.now() - 86_400_000)});
    const res = await ann.request('PATCH', `/site-api/workspaces/${w.id}`, {name: 'Renamed'});
    expect(res.status).toBe(409);
    expect(res.json.error ?? res.json.code).toBe('workspace_read_only');
    expect((await db.workspace.findUniqueOrThrow({where: {id: w.id}})).name).toBe(w.name);
  });

  /* ------------------------------------------------------------------ REQ-7 */

  it('REQ-7: lowering your own role works; raising it is 403; the last owner cannot step down', async () => {
    const w = await workspace([[ids.ann, 'owner'], [ids.cy, 'admin'], [ids.bob, 'member']]);
    expect((await cy.request('PATCH', `/site-api/workspaces/${w.id}/members/${ids.cy}`, {role: 'member'})).status).toBe(200);
    expect((await db.workspaceMember.findUniqueOrThrow({where: {workspaceId_userId: {workspaceId: w.id, userId: ids.cy}}})).role).toBe('member');
    expect((await bob.request('PATCH', `/site-api/workspaces/${w.id}/members/${ids.bob}`, {role: 'admin'})).status).toBe(403);
    expect((await bob.request('PATCH', `/site-api/workspaces/${w.id}/members/${ids.bob}`, {role: 'viewer'})).status).toBe(200);
    // A member still cannot change anyone else.
    expect((await cy.request('PATCH', `/site-api/workspaces/${w.id}/members/${ids.bob}`, {role: 'member'})).status).toBe(403);
    const last = await ann.request('PATCH', `/site-api/workspaces/${w.id}/members/${ids.ann}`, {role: 'admin'});
    expect(last.status).toBe(409);
    expect(last.json.error ?? last.json.code).toBe('last_owner');
    // With a second owner the first may step down.
    await db.workspaceMember.update({where: {workspaceId_userId: {workspaceId: w.id, userId: ids.cy}}, data: {role: 'owner'}});
    expect((await ann.request('PATCH', `/site-api/workspaces/${w.id}/members/${ids.ann}`, {role: 'admin'})).status).toBe(200);
  });

  /* ------------------------------------------------------------------ REQ-8 */

  it('REQ-8: with no plan to buy, no grace starts, nothing turns read-only and billing says no upgrade', async () => {
    const w = await workspace([[ids.ann, 'owner']], {memberCount: 11, graceUntil: new Date(Date.now() - 86_400_000)});
    const v = await workspace([[ids.ann, 'owner']], {memberCount: 11});
    try {
      await db.planLimit.updateMany({where: {plan: {in: ['pro', 'team']}}, data: {priceKeyMonthly: ''}});
      forgetEntitlements(db, w.id);
      forgetEntitlements(db, v.id);
      const ent = await getEntitlements(db, w.id);
      expect(ent?.overLimit).toBe(true);
      expect(ent?.readOnly).toBe(false);
      expect(ent?.upgradeAvailable).toBe(false);
      // The old clock is dropped, and none starts on the other one.
      expect((await db.workspace.findUniqueOrThrow({where: {id: w.id}})).graceUntil).toBeNull();
      await getEntitlements(db, v.id);
      expect((await db.workspace.findUniqueOrThrow({where: {id: v.id}})).graceUntil).toBeNull();
      const billing = await ann.get(`/site-api/workspaces/${w.id}/billing`);
      expect(billing.status).toBe(200);
      expect(billing.json.upgradeAvailable).toBe(false);
      expect(JSON.stringify(billing.json)).not.toContain('priceKey');
    } finally {
      await db.planLimit.update({where: {plan: 'pro'}, data: {priceKeyMonthly: 'pro-monthly'}});
      await db.planLimit.update({where: {plan: 'team'}, data: {priceKeyMonthly: 'team-monthly'}});
    }
    // Prices back: the over-limit workspace gets a grace clock again.
    forgetEntitlements(db, v.id);
    const back = await getEntitlements(db, v.id);
    expect(back?.upgradeAvailable).toBe(true);
    expect((await db.workspace.findUniqueOrThrow({where: {id: v.id}})).graceUntil).not.toBeNull();
  });

  /* ------------------------------------------------------------------ REQ-2 */

  it('REQ-2: the only member ends the plan now (free at once); not with other members, not as a non-owner', async () => {
    const solo = await workspace([[ids.ann, 'owner']], {plan: 'team'});
    await db.membership.create({data: {subscriptionId: `sub_req2_${solo.id}`, priceKey: 'team-monthly', status: 'active', userId: ids.ann, workspaceId: solo.id}});
    const res = await ann.post(`/site-api/workspaces/${solo.id}/billing/end-now`);
    expect(res.status).toBe(200);
    expect(res.json.plan).toBe('free');
    expect(calls.at(-1)?.body.atPeriodEnd).toBe(false);
    expect((await db.workspace.findUniqueOrThrow({where: {id: solo.id}})).plan).toBe('free');
    const shared = await workspace([[ids.ann, 'owner'], [ids.cy, 'admin']], {plan: 'team'});
    expect((await ann.post(`/site-api/workspaces/${shared.id}/billing/end-now`)).status).toBe(409);
    expect((await cy.post(`/site-api/workspaces/${shared.id}/billing/end-now`)).status).toBe(403);
    expect((await dee.post(`/site-api/workspaces/${shared.id}/billing/end-now`)).status).toBe(404);
  });

  /* ------------------------------------------------------------------ CODE-2 */

  it('CODE-2: the checkout read answers 503 (not 404) when payments fail, 404 only for an unknown checkout', async () => {
    const guest = new Browser(app, '198.51.100.90');
    checkoutStatus = 502;
    expect((await guest.get('/site-api/checkout/pcs_abcdefgh1234')).status).toBe(503);
    checkoutStatus = 404;
    expect((await guest.get('/site-api/checkout/pcs_abcdefgh1234')).status).toBe(404);
  });

  /* ------------------------------------------------------------------ DATA-4 / PRIV-8 */

  it('DATA-4: the daily cleanup deletes activity, audit and board-exit rows past retention and keeps newer ones', async () => {
    const w = await workspace([[ids.ann, 'owner']]);
    const board = await db.board.create({data: {workspaceId: w.id, name: 'Old'}, select: {id: true}});
    const now = Date.now();
    const old = (days: number) => new Date(now - days * 86_400_000);
    // Ids follow time in real data (the sweep relies on it): start the audit log empty so these rows do too.
    await db.$executeRaw`DELETE FROM audit_events`;
    await db.$executeRaw`INSERT INTO activity (workspace_id, kind, created_at) VALUES (${w.id}, 'bf.old', ${old(401)}), (${w.id}, 'bf.new', ${old(399)})`;
    await db.$executeRaw`INSERT INTO audit_events (action, created_at) VALUES ('bf.old', ${old(366)}), ('bf.new', ${old(364)})`;
    await db.$executeRaw`INSERT INTO card_board_exits (workspace_id, board_id, card_id, rev, created_at) VALUES (${w.id}, ${board.id}, 1, 1, ${old(31)}), (${w.id}, ${board.id}, 2, 2, ${old(29)})`;
    const out = await cleanupOld(db, {}, now);
    // Card activity is kept for the life of the board by default (like Trello): nothing is purged by age.
    expect(out.activity).toBe(0);
    expect(await db.activity.count({where: {kind: 'bf.old'}})).toBe(1);
    expect(await db.activity.count({where: {kind: 'bf.new'}})).toBe(1);
    expect(await db.auditEvent.count({where: {action: 'bf.old'}})).toBe(0);
    expect(await db.auditEvent.count({where: {action: 'bf.new'}})).toBe(1);
    expect(await db.cardBoardExit.count({where: {boardId: board.id}})).toBe(1);
    // background.json data can still turn a period on: 400 days purges the 401-day row, keeps the rest.
    await db.$executeRaw`INSERT INTO activity (workspace_id, kind, created_at) VALUES (${w.id}, 'bf.kept', ${old(500)})`;
    await cleanupOld(db, {activityDays: 1000}, now);
    expect(await db.activity.count({where: {kind: 'bf.kept'}})).toBe(1);
    await cleanupOld(db, {activityDays: 400}, now);
    expect(await db.activity.count({where: {kind: 'bf.old'}})).toBe(0);
    expect(await db.activity.count({where: {kind: 'bf.new'}})).toBe(1);
  });

  /* ------------------------------------------------------------------ deleted workspace (account deletion) */

  it('a subscription whose workspace was deleted: hooks and the plan sweep change nothing and do not throw', async () => {
    const w = await workspace([[ids.ann, 'owner']], {plan: 'team'});
    const subId = `sub_gone_${w.id}`;
    await db.membership.create({data: {subscriptionId: subId, priceKey: 'team-monthly', status: 'canceled', userId: ids.ann, workspaceId: w.id, accessEndsAt: new Date(Date.now() + 86_400_000)}});
    await db.membership.create({data: {subscriptionId: `${subId}_low`, priceKey: 'pro-monthly', status: 'active', userId: ids.ann, workspaceId: w.id}});
    await db.workspace.delete({where: {id: w.id}});
    const before = await db.workspace.count();
    const sub = (status: string, accessEndsAt: string | null) => ({id: subId, price: 'team-monthly', email: null, status, currentPeriodEnd: null, accessEndsAt, customerRef: `${ids.ann}:${w.id}`, checkoutId: null});
    const event = (type: string) => ({id: `evt_${type}_${w.id}`, type, mode: 'test', createdAt: new Date().toISOString(), source: 'platform'});
    // A late renewal (would normally cancel the lower plan) and the final cancel: no throw, no platform call, no write.
    await expect(paymentHooks.onMembershipChanged!(sub('active', null) as never, event('membership.renewed') as never)).resolves.toBeUndefined();
    await expect(paymentHooks.onMembershipChanged!(sub('canceled', new Date(Date.now() - 1000).toISOString()) as never, event('membership.canceled') as never)).resolves.toBeUndefined();
    expect(calls).toHaveLength(0);
    expect((await applyWorkspacePlan(sub('active', null) as never, 'test')).changed).toBe(false);
    expect((await sweepEndedMemberships(db)).moved).toBe(0);
    expect(await db.workspace.count()).toBe(before);
    expect(await db.workspace.count({where: {id: w.id}})).toBe(0);
  });

  /** The site owner (Billing settings): "View as admin" in the harness. */
  async function ownerBrowser() {
    const {ownerSignedIn} = await import('./support/harness');
    return ownerSignedIn(app, undefined, '203.0.113.79');
  }
});
