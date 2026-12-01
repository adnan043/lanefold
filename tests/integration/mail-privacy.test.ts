import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {getDb} from '../../src/platform/db';
import {inRequestScope} from '../../src/platform/request-scope';
import {runNotificationEmails} from '../../src/server/jobs/notification-email';
import {unsubscribeToken} from '../../src/server/mail/unsubscribe';
import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, ORIGIN, resetDatabase, signedIn} from './support/harness';

/** A mail provider's one-click POST (RFC 8058): from its servers, no cookie, no Origin, no CSRF token. */
async function providerPost(path: string) {
  return inRequestScope(async () => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: {'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'mail-provider'},
      body: 'List-Unsubscribe=One-Click',
    });
    await getDb()?.$disconnect();
    return {status: res.status, json: (await res.json().catch(() => ({}))) as any};
  });
}

describe.skipIf(!DATABASE_URL)('PRIV-2 one-click unsubscribe + PRIV-4 data export (integration, real Postgres)', () => {
  let ann: Browser;
  let bob: Browser;
  let annId: number;
  let bobId: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.81');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.82');
    annId = (await db.user.findUniqueOrThrow({where: {email: 'ann@example.test'}, select: {id: true}})).id;
    bobId = (await db.user.findUniqueOrThrow({where: {email: 'bob@example.test'}, select: {id: true}})).id;
  });

  const profile = (userId: number) => db.userProfile.findUniqueOrThrow({where: {userId}, select: {emailNotifyMode: true, digestHour: true}});
  const url = async (userId: number, kind: 'notifications' | 'digest') => `/site-api/email/unsubscribe?t=${encodeURIComponent((await unsubscribeToken(userId, kind))!)}`;

  it('a valid token turns notification emails off with no sign-in; only that person; repeat is harmless', async () => {
    await ann.request('PATCH', '/site-api/notification-email', {mode: 'immediate'});
    await bob.request('PATCH', '/site-api/notification-email', {mode: 'immediate'});
    const path = await url(annId, 'notifications');
    const anon = new Browser(app);
    expect((await anon.get(path)).json).toEqual({kind: 'notifications', subscribed: true});
    const res = await providerPost(path);
    expect(res.status).toBe(200);
    expect((await profile(annId)).emailNotifyMode).toBe('off');
    expect((await profile(bobId)).emailNotifyMode).toBe('immediate');
    expect((await providerPost(path)).status).toBe(200);
    expect((await anon.get(path)).json.subscribed).toBe(false);
    expect(await db.auditEvent.count({where: {actorUserId: annId, action: 'email_unsubscribed'}})).toBe(1);
  });

  it('the next notification-emails run sends Ann nothing', async () => {
    await ann.request('PATCH', '/site-api/notification-email', {mode: 'immediate'});
    const ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id as number;
    await db.notification.create({data: {userId: annId, workspaceId: ws, kind: 'mentioned'}});
    expect((await providerPost(await url(annId, 'notifications'))).status).toBe(200);
    const sent: unknown[] = [];
    await runNotificationEmails(db, {attempt: 1, maxAttempts: 3}, {send: async m => (sent.push(m), {kind: 'sent', id: null})});
    expect(sent).toHaveLength(0);
  });

  it('the digest token turns the morning digest off', async () => {
    await ann.request('PATCH', '/site-api/morning-digest', {hour: 7, timezone: 'UTC'});
    expect((await providerPost(await url(annId, 'digest'))).status).toBe(200);
    expect((await profile(annId)).digestHour).toBeNull();
  });

  it('a forged, swapped or foreign-secret token is a 404 and changes nothing', async () => {
    await ann.request('PATCH', '/site-api/notification-email', {mode: 'digest'});
    const good = (await unsubscribeToken(annId, 'notifications'))!;
    const forged = [
      good.replace(`n${annId}.`, `n${bobId}.`),
      `d${good.slice(1)}`,
      (await unsubscribeToken(annId, 'notifications', 'some-other-secret-0123456789abcdefghij'))!,
      'n1.' + 'A'.repeat(43),
      '',
    ];
    for (const t of forged) {
      expect((await providerPost(`/site-api/email/unsubscribe?t=${encodeURIComponent(t)}`)).status, t).toBe(404);
      expect((await new Browser(app).get(`/site-api/email/unsubscribe?t=${encodeURIComponent(t)}`)).status, t).toBe(404);
    }
    expect((await profile(annId)).emailNotifyMode).toBe('digest');
  });

  it('a cross-site browser post is still refused (sameOrigin runs first)', async () => {
    const res = await new Browser(app).request('POST', await url(annId, 'notifications'), undefined, {'sec-fetch-site': 'cross-site'});
    expect(res.status).toBe(403);
  });

  it('export: only the caller\'s own rows, never another person\'s email; a second call within the hour is 429', async () => {
    const ws = (await ann.post('/site-api/workspaces', {name: 'Shared'})).json.workspace.id as number;
    await db.workspaceMember.create({data: {workspaceId: ws, userId: bobId, role: 'member'}});
    await db.notification.create({data: {userId: annId, workspaceId: ws, kind: 'mentioned', actorId: bobId}});
    await db.notification.create({data: {userId: bobId, workspaceId: ws, kind: 'mentioned', actorId: annId}});
    const res = await ann.get('/site-api/account/export');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="lanefold-my-data-\d{4}-\d{2}-\d{2}\.json"/);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const text = JSON.stringify(res.json);
    expect(res.json.account.email).toBe('ann@example.test');
    expect(text).not.toContain('bob@example.test');
    expect(text).not.toMatch(/passwordHash|password_hash|totpSecret/);
    expect(res.json.workspaces.items.map((w: any) => w.workspaceId)).toEqual([ws]);
    expect(res.json.notifications.items).toHaveLength(1);
    expect(res.json.notifications.items[0].kind).toBe('mentioned');
    expect((await ann.get('/site-api/account/export')).status).toBe(429);
    // Bob's own export is independent of Ann's limit and holds only Bob
    const b = await bob.get('/site-api/account/export');
    expect(b.status).toBe(200);
    expect(JSON.stringify(b.json)).not.toContain('ann@example.test');
    expect((await new Browser(app).get('/site-api/account/export')).status).toBe(401);
  });
});
