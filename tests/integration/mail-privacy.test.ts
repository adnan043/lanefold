import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

/** PRIV-4 data export. (The one-click unsubscribe these tests also covered is gone: email settings are in the app.) */
describe.skipIf(!DATABASE_URL)('PRIV-4 data export (integration, real Postgres)', () => {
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
