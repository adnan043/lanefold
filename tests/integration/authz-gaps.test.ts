import {afterAll, beforeAll, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Gaps the authz matrix (authz-matrix.test.ts) leaves: it runs ONE shared fixture per route and checks
 * workspace outsiders, roles and the private board, but not
 *
 *   - the PLATFORM routes that need a session (two-factor, change e-mail, delete account, change password,
 *     PATCH /auth/me): signed out must be 401 (the matrix only checks a few of them),
 *   - chat, removed on 2026-12-25: its old routes answer 404,
 *   - another person's membership (a plan): cancelling it is a 404, also for an admin of another workspace.
 *
 * Needs TEST_DATABASE_URL (a throwaway Postgres; the tables are emptied), like the other integration files.
 */

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;

describe.skipIf(!DATABASE_URL)('authz gaps (integration, real Postgres)', () => {
  let anon: Browser;
  let ann: Browser; // A: owner
  let mia: Browser; // A: member
  let nick: Browser; // A: member
  let adm: Browser; // A: admin
  let vic: Browser; // A: viewer
  let bob: Browser; // owner of B
  let ids: Record<'ann' | 'mia' | 'nick' | 'adm' | 'vic' | 'bob', number>;
  let wsA: number;
  let wsB: number;

  beforeAll(async () => {
    configureEnv();
    await resetDatabase();
    anon = new Browser(app, '203.0.113.70');
    // The first account becomes the SITE owner (see authz-matrix.test.ts): keep it out of the six.
    await signedIn(app, 'root@example.test', undefined, '203.0.113.69');
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.71');
    adm = await signedIn(app, 'adm@example.test', undefined, '203.0.113.72');
    mia = await signedIn(app, 'mia@example.test', undefined, '203.0.113.73');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.74');
    nick = await signedIn(app, 'nick@example.test', undefined, '203.0.113.75');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.76');
    ids = {
      ann: await userId('ann@example.test'),
      adm: await userId('adm@example.test'),
      mia: await userId('mia@example.test'),
      vic: await userId('vic@example.test'),
      nick: await userId('nick@example.test'),
      bob: await userId('bob@example.test'),
    };
    wsA = (await ann.post('/site-api/workspaces', {name: 'ZQXGAPA workspace'})).json.workspace.id as number;
    wsB = (await bob.post('/site-api/workspaces', {name: 'ZQXGAPB workspace'})).json.workspace.id as number;
    for (const [id, role] of [[ids.adm, 'admin'], [ids.mia, 'member'], [ids.vic, 'viewer'], [ids.nick, 'member']] as const) {
      await db.workspaceMember.create({data: {workspaceId: wsA, userId: id, role}});
    }
  });
  afterAll(() => db.$disconnect());

  /* ------------------------------------------------------------------- platform routes: signed out is 401 */

  const SIGNED_OUT: [string, string][] = [
    ['POST', '/site-api/auth/two-factor/setup'],
    ['POST', '/site-api/auth/two-factor/enable'],
    ['POST', '/site-api/auth/two-factor/disable'],
    ['POST', '/site-api/auth/two-factor/recovery-codes'],
    ['POST', '/site-api/auth/email'],
    ['POST', '/site-api/auth/delete-account'],
    ['POST', '/site-api/auth/change-password'],
    ['PATCH', '/site-api/auth/me'],
  ];
  it.each(SIGNED_OUT)('signed out: %s %s answers 401 (422 when the body is checked first)', async (method, path) => {
    const res = await anon.request(method, path, {});
    expect([401, 422], `${method} ${path} -> ${res.status}`).toContain(res.status);
    // A 422 carries the platform's validation text, which holds an EXAMPLE address ("like name@example.com"), not a person's.
    if (res.status === 401) expect(JSON.stringify(res.json)).not.toMatch(EMAIL_RE);
    else expect(JSON.stringify(res.json).replace(/name@example\.com/g, '')).not.toMatch(EMAIL_RE);
  });

  /* ------------------------------------------------------------------- chat was removed */

  it('chat was removed (2026-12-25): its old routes answer 404 to everyone, signed in or not, and change nothing', async () => {
    const calls: [string, string, unknown?][] = [
      ['GET', `/site-api/workspaces/${wsA}/conversations`],
      ['POST', `/site-api/workspaces/${wsA}/conversations`, {kind: 'channel', name: 'zqxgap'}],
      ['GET', '/site-api/chat/pulse'],
      ['GET', '/site-api/conversations/1'],
      ['GET', '/site-api/conversations/1/messages'],
      ['POST', '/site-api/conversations/1/messages', {body: 'hello', clientId: 'gaps-gone-1'}],
      ['POST', '/site-api/conversations/1/attachments', {name: 'a.pdf', contentType: 'application/pdf', size: 10}],
      ['PATCH', '/site-api/messages/1', {body: 'edited'}],
      ['PUT', '/site-api/messages/1/reactions', {emoji: '👍'}],
      ['POST', `/site-api/boards/1/conversation`, {}],
    ];
    const problems: string[] = [];
    for (const [name, who] of [['owner ann', ann], ['admin adm', adm], ['signed out', anon]] as const) {
      for (const [method, path, body] of calls) {
        const res = await who.request(method, path, body);
        if (res.status !== 404) problems.push(`${name} ${method} ${path}: expected 404, got ${res.status}`);
      }
    }
    expect(problems).toEqual([]);
  });

  /* ------------------------------------------------------------------- memberships (plans) */

  it('cancelling a membership that is not yours (or your workspace’s) is a 404', async () => {
    await db.membership.createMany({
      data: [
        {subscriptionId: 'sub_gaps_bob', priceKey: 'pro', status: 'active', userId: ids.bob},
        {subscriptionId: 'sub_gaps_wsb', priceKey: 'pro', status: 'active', userId: ids.bob, workspaceId: wsB},
      ],
    });
    for (const [name, who] of [['ann (owner A)', ann], ['adm (admin A)', adm], ['mia', mia], ['vic', vic]] as const) {
      for (const sub of ['sub_gaps_bob', 'sub_gaps_wsb']) {
        const res = await who.post(`/site-api/memberships/${sub}/cancel`, {});
        expect(res.status, `${name} cancels ${sub}`).toBe(404);
      }
      const list = await who.get('/site-api/memberships');
      expect(list.status).toBe(200);
      expect(JSON.stringify(list.json), `${name} lists a membership of B`).not.toContain('sub_gaps_');
    }
    // MAP-1: the buyer may always cancel their own subscription (at period end once they no longer run the
    // workspace); nobody else who is not the owner may.
    await db.membership.create({data: {subscriptionId: 'sub_gaps_wsa', priceKey: 'pro', status: 'active', userId: ids.nick, workspaceId: wsA}});
    for (const [name, who] of [['vic', vic], ['bob', bob]] as const) {
      const res = await who.post('/site-api/memberships/sub_gaps_wsa/cancel', {});
      expect(res.status, `${name} cancels the plan of A`).toBe(404);
    }
    const buyer = await nick.post('/site-api/memberships/sub_gaps_wsa/cancel', {});
    expect(buyer.json.error, 'nick (member, the buyer) passes the guard').not.toBe('not_found');
  });

  it('an admin who did not buy the workspace plan cannot cancel it; the owner and the admin buyer can', async () => {
    await db.membership.createMany({
      data: [
        {subscriptionId: 'sub_gaps_owner', priceKey: 'team', status: 'active', userId: ids.ann, workspaceId: wsA},
        {subscriptionId: 'sub_gaps_admbuy', priceKey: 'team', status: 'active', userId: ids.adm, workspaceId: wsA},
      ],
    });
    // The admin sees the owner's plan (the list), but cancelling it — now or at period end — is a 404.
    for (const body of [{}, {atPeriodEnd: false}]) {
      const res = await adm.post('/site-api/memberships/sub_gaps_owner/cancel', body);
      expect(res.status, `admin cancels the owner's plan ${JSON.stringify(body)}`).toBe(404);
    }
    // The owner, and the admin who bought a plan, pass the guard (the outside call then answers whatever the test
    // platform does, never the 404).
    expect((await ann.post('/site-api/memberships/sub_gaps_admbuy/cancel', {})).json.error).not.toBe('not_found');
    expect((await adm.post('/site-api/memberships/sub_gaps_admbuy/cancel', {})).json.error).not.toBe('not_found');
  });
});
