import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import {env} from './support/cloudflare-workers';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * `GET /site-api/email/setup`: the dashboard's "Bounce handling is not set up" notice. Site owners get ONE boolean
 * (is RESEND_WEBHOOK_SECRET added?); everyone else 401 / 403; never the secret's value.
 */
const SECRET = `whsec_${Buffer.from('setup-status-test-secret-value').toString('base64')}`; // a fake test value, built at run time
const vars = env as unknown as Record<string, string | undefined>;

async function setRoles(email: string, ...slugs: string[]) {
  const id = await userId(email);
  const roles = await db.role.findMany({where: {slug: {in: slugs}}, select: {id: true}});
  await db.userRole.deleteMany({where: {userId: id}});
  await db.userRole.createMany({data: roles.map(role => ({userId: id, roleId: role.id}))});
}

describe.skipIf(!DATABASE_URL)('email setup status (integration, real Postgres)', () => {
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(resetDatabase);
  afterEach(() => {
    delete vars.RESEND_WEBHOOK_SECRET;
  });

  it('answers the boolean to the site owner only, never the value', async () => {
    const owner = await ownerSignedIn(app, undefined, '203.0.113.71');
    const member = await signedIn(app, 'member@example.test', undefined, '203.0.113.72');
    const siteAdmin = await signedIn(app, 'staff@example.test', undefined, '203.0.113.73');
    await setRoles('member@example.test', 'member');
    await setRoles('staff@example.test', 'admin');

    delete vars.RESEND_WEBHOOK_SECRET;
    const off = await owner.get('/site-api/email/setup');
    expect(off.status).toBe(200);
    expect(off.json).toEqual({bounceHandling: false});
    expect(off.headers.get('cache-control')).toContain('no-store');

    vars.RESEND_WEBHOOK_SECRET = SECRET;
    const on = await owner.get('/site-api/email/setup');
    expect(on.status).toBe(200);
    expect(on.json).toEqual({bounceHandling: true});
    expect(JSON.stringify(on.json)).not.toContain('whsec_');
    expect(JSON.stringify(on.json)).not.toContain(SECRET.slice(6, 20));

    expect((await new Browser(app).get('/site-api/email/setup')).status).toBe(401);
    for (const who of [member, siteAdmin]) {
      const res = await who.get('/site-api/email/setup');
      expect(res.status).toBe(403);
      expect(JSON.stringify(res.json)).not.toContain('whsec_');
      expect(res.json).not.toHaveProperty('bounceHandling');
    }
  });
});
