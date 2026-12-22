import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Roadmap item 1, platform email (docs/product/features/platform-email.md), real Postgres:
 *  - `GET /site-api/email/setup`: the owner's notice, `{problem, at}`; site owners only (401 / 403 for anyone else).
 *  - invites are never emailed by the app: the invite routes answer the invite text once (`message`) for the inviter's
 *    own mail app, keep no email state, and the old "resend email" route is gone.
 */
async function setRoles(email: string, ...slugs: string[]) {
  const id = await userId(email);
  const roles = await db.role.findMany({where: {slug: {in: slugs}}, select: {id: true}});
  await db.userRole.deleteMany({where: {userId: id}});
  await db.userRole.createMany({data: roles.map(role => ({userId: id, roleId: role.id}))});
}

describe.skipIf(!DATABASE_URL)('platform email: owner notice and invite messages (integration, real Postgres)', () => {
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await db.$executeRaw`UPDATE app_settings SET email_problem = NULL, email_problem_at = NULL WHERE id = 1`;
  });

  it('the notice: the owner reads the saved problem; nobody else does', async () => {
    const owner = await ownerSignedIn(app, undefined, '203.0.113.71');
    const member = await signedIn(app, 'member@example.test', undefined, '203.0.113.72');
    const siteAdmin = await signedIn(app, 'staff@example.test', undefined, '203.0.113.73');
    await setRoles('member@example.test', 'member');
    await setRoles('staff@example.test', 'admin');

    const none = await owner.get('/site-api/email/setup');
    expect(none.status).toBe(200);
    expect(none.json).toEqual({problem: null, at: null});
    expect(none.headers.get('cache-control')).toContain('no-store');

    await db.$executeRaw`UPDATE app_settings SET email_problem = 'not_set_up', email_problem_at = now() WHERE id = 1`;
    const open = await owner.get('/site-api/email/setup');
    expect(open.json.problem).toBe('not_set_up');
    expect(typeof open.json.at).toBe('string');

    // A value the screen cannot explain is never passed through.
    await db.$executeRaw`UPDATE app_settings SET email_problem = 'E_SOMETHING', email_problem_at = now() WHERE id = 1`;
    expect((await owner.get('/site-api/email/setup')).json).toEqual({problem: null, at: null});

    expect((await new Browser(app).get('/site-api/email/setup')).status).toBe(401);
    for (const who of [member, siteAdmin]) {
      const res = await who.get('/site-api/email/setup');
      expect(res.status).toBe(403);
      expect(res.json).not.toHaveProperty('problem');
    }
  });

  it('a workspace invite answers its message once, keeps no email state, and is never emailed', async () => {
    const ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.81');
    const ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id as number;
    const res = await ann.post(`/site-api/workspaces/${ws}/invites`, {email: 'zqx-maya@example.test', role: 'member', sendEmail: true});
    expect(res.status).toBe(201);
    expect(res.json.boundToEmail).toBe(true);
    expect(res.json).not.toHaveProperty('emailStatus');
    expect(res.json.message.subject).toBe("You're invited to a workspace on Lanefold"); // no person-chosen text in a subject (SEC-2)
    expect(res.json.message.text).toContain('Alpha');
    expect(res.json.message.text).toContain(`/app/join/${res.json.token}`);
    expect(JSON.stringify(res.json.message)).not.toContain('zqx-maya');
    const row = await db.workspaceInvite.findUniqueOrThrow({where: {id: res.json.id}, select: {emailStatus: true, emailQueuedAt: true}});
    expect(row).toEqual({emailStatus: null, emailQueuedAt: null});

    const list = await ann.get(`/site-api/workspaces/${ws}/invites`);
    expect(list.json.items[0]).not.toHaveProperty('emailStatus');
    expect(list.json.items[0]).not.toHaveProperty('emailResendable');
    // The message is never shown again.
    expect(JSON.stringify(list.json)).not.toContain(res.json.token);

    // The old "send the invite email again" route is gone.
    expect((await ann.post(`/site-api/workspaces/${ws}/invites/${res.json.id}/email`, {email: 'zqx-maya@example.test'})).status).toBe(404);

    // Another person (not in the workspace) cannot make one: the same 404 as a missing workspace.
    const eve = await signedIn(app, 'eve@example.test', undefined, '203.0.113.82');
    expect((await eve.post(`/site-api/workspaces/${ws}/invites`, {email: 'zqx-x@example.test'})).status).toBe(404);
  });

  it('a board guest invite answers its message and link; no email state is kept', async () => {
    const ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.91');
    const ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id as number;
    const board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Launch', lanes: ['To do']})).json.board.id as number;
    const res = await ann.post(`/site-api/boards/${board}/invites`, {email: 'zqx-guest@example.test', role: 'member'});
    expect(res.status).toBe(201);
    expect(res.json.result).toBe('invited');
    expect(res.json).not.toHaveProperty('emailStatus');
    expect(res.json.message.text).toContain(res.json.link);
    const row = await db.workspaceInvite.findUniqueOrThrow({where: {id: res.json.inviteId}, select: {emailStatus: true}});
    expect(row.emailStatus).toBeNull();
    const pending = await ann.get(`/site-api/boards/${board}/invites`);
    expect(pending.json.items[0]).not.toHaveProperty('emailStatus');

    const eve = await signedIn(app, 'eve@example.test', undefined, '203.0.113.92');
    expect((await eve.post(`/site-api/boards/${board}/invites`, {email: 'zqx-x@example.test', role: 'member'})).status).toBe(404);
  });
});
