import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {getDb} from '../../src/platform/db';
import {inRequestScope} from '../../src/platform/request-scope';
import {app} from '../../src/server/app';
import {forgetEmailKeyForTests} from '../../src/server/email-key';
import {addressHashes, isSuppressed, suppress, suppressAddresses, suppressionHash, suppressionLinkFor, suppressionToken} from '../../src/server/email-suppression';
import {runAccessApprovedEmail} from '../../src/server/jobs/access-request-email';
import {runInviteEmails, sealInviteItem} from '../../src/server/jobs/invite-email';
import {runNotificationEmails} from '../../src/server/jobs/notification-email';
import type {MailMessage, MailResult} from '../../src/server/mail/send';
import {unsubscribeFor} from '../../src/server/mail/unsubscribe';
import {Browser, configureEnv, DATABASE_URL, db, ORIGIN, resetDatabase, signedIn, userId} from './support/harness';
import {env} from './support/cloudflare-workers';

type J = Record<string, any>;
const STRANGER = 'zqx-optout-stranger@example.test';
const JWT = 'integration-test-secret-0123456789-abcdefghijklmnop';
const KEY = new Uint8Array(32).map((_, i) => 200 - i);
const WEBHOOK_SECRET = `whsec_${Buffer.from(KEY).toString('base64')}`;

/** A request from outside (a mail provider or Resend): no cookie, no CSRF token. */
async function outside(path: string, init: RequestInit) {
  return inRequestScope(async () => {
    const res = await app.request(`${ORIGIN}${path}`, init);
    await getDb()?.$disconnect();
    return {status: res.status, json: (await res.json().catch(() => ({}))) as J};
  });
}
const providerPost = (path: string) =>
  outside(path, {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'mail-provider'}, body: 'List-Unsubscribe=One-Click'});
const pathOf = (url: string) => new URL(url).pathname + new URL(url).search;
const oneClickOf = (headers: Record<string, string>) => pathOf(/<([^>]+)>/.exec(headers['List-Unsubscribe']!)![1]!);

async function svix(id: string, body: string, key = KEY) {
  const ts = String(Math.floor(Date.now() / 1000));
  const k = await crypto.subtle.importKey('raw', key, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const sig = Buffer.from(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`${id}.${ts}.${body}`))).toString('base64');
  return {'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${sig}`, 'content-type': 'application/json'};
}
const webhook = async (id: string, event: unknown, key = KEY) => {
  const body = JSON.stringify(event);
  return outside('/site-api/email/resend-webhook', {method: 'POST', headers: await svix(id, body, key), body});
};

const mailOn = () => {
  env.RESEND_API_KEY = 're_test_key_never_real';
  env.MAIL_FROM = 'Lanefold <no-reply@example.test>';
};
const mailOff = () => {
  delete env.RESEND_API_KEY;
  delete env.MAIL_FROM;
  delete env.RESEND_WEBHOOK_SECRET;
};

/** The email opt-out chain (SEC-1, PRIV-2, PRIV-5, REQ-4, OPS-3, CODE-4), against a real Postgres. */
describe.skipIf(!DATABASE_URL)('email opt-out chain (integration, real Postgres)', () => {
  let ann: Browser;
  let cat: Browser;
  let annId: number;
  let catId: number;
  let ws: number;
  const sent: MailMessage[] = [];
  const send = async (m: MailMessage): Promise<MailResult> => (sent.push(m), {kind: 'sent', id: null});

  beforeAll(configureEnv);
  afterAll(async () => {
    mailOff();
    env.JWT_SECRET = JWT;
    await db.$disconnect();
  });
  beforeEach(async () => {
    mailOff();
    env.JWT_SECRET = JWT;
    sent.length = 0;
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.171');
    cat = await signedIn(app, 'cat@example.test', undefined, '203.0.113.172');
    [annId, catId] = [await userId('ann@example.test'), await userId('cat@example.test')];
    ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id as number;
    await db.workspaceMember.create({data: {workspaceId: ws, userId: catId, role: 'member'}});
    await db.workspace.update({where: {id: ws}, data: {memberCount: 2}});
  });
  afterEach(() => {
    env.JWT_SECRET = JWT;
    forgetEmailKeyForTests();
  });

  /** Invites `email` by email and runs the job; answers the invite row's email status and the message (if any). */
  async function inviteAndRun(email: string) {
    const made = (await ann.post(`/site-api/workspaces/${ws}/invites`, {email, sendEmail: true})).json;
    const item = (await sealInviteItem(annId, made.id, email, made.token))!;
    const before = sent.length;
    await runInviteEmails(db, {v: 1, w: ws, by: annId, items: [item]}, {attempt: 1, maxAttempts: 5}, {send});
    const row = await db.workspaceInvite.findUniqueOrThrow({where: {id: made.id}, select: {emailStatus: true}});
    return {status: row.emailStatus, message: sent.length > before ? sent[sent.length - 1]! : null};
  }

  /* ------------------------------------------------------------------ SEC-1 / CODE-4: link builder to stored row */

  it('SEC-1: the invite link\'s token (over 60 characters) checks, posts and stores a row; the next invite is "suppressed"', async () => {
    mailOn();
    const link = (await suppressionLinkFor(ORIGIN, STRANGER))!;
    const t = new URL(link.page).searchParams.get('t')!;
    expect(t.length).toBeGreaterThan(60);
    expect(link.page).toBe(`${ORIGIN}/account/unsubscribe/?t=${t}`);
    const api = `/site-api/email/unsubscribe?t=${encodeURIComponent(t)}`;
    expect((await new Browser(app).get(api)).json).toEqual({kind: 'all', subscribed: true});
    // The page's own button posts with the CSRF cookie; the mail app's one-click posts without one: both work.
    expect((await new Browser(app).post(api, {})).status).toBe(200);
    expect((await providerPost(oneClickOf(link.headers))).status).toBe(200);
    const rows = await db.emailSuppression.findMany();
    expect(rows).toEqual([expect.objectContaining({emailHash: (await addressHashes(STRANGER)).current, reason: 'unsubscribed'})]);
    expect(JSON.stringify(rows)).not.toContain(STRANGER);
    expect(await inviteAndRun(STRANGER)).toEqual({status: 'suppressed', message: null});
  });

  it('CODE-4: the "Don\'t email me again" link in a real invite email marks the next invite "suppressed"', async () => {
    mailOn();
    const first = await inviteAndRun(STRANGER);
    expect(first.status).toBe('sent');
    expect((await providerPost(oneClickOf(first.message!.headers!))).status).toBe(200);
    expect(await inviteAndRun(STRANGER)).toEqual({status: 'suppressed', message: null});
    expect(sent).toHaveLength(1);
  });

  /* ------------------------------------------------------------------ CODE-4 / PRIV-5: the Resend webhook end to end */

  it('CODE-4: a signed hard bounce stores a row and an audit event; a replay adds nothing', async () => {
    env.RESEND_WEBHOOK_SECRET = WEBHOOK_SECRET;
    const event = {type: 'email.bounced', data: {to: [STRANGER], bounce: {type: 'Permanent'}}};
    const res = await webhook('msg_bounce_1', event);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ok: true, handled: true, added: 1});
    expect(await db.emailSuppression.findMany({select: {emailHash: true, reason: true}})).toEqual([{emailHash: (await addressHashes(STRANGER)).current, reason: 'bounced'}]);
    const audits = await db.auditEvent.findMany({where: {action: 'email.suppressed'}});
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits.map(a => a.meta))).not.toContain(STRANGER);
    // Resend retries the same delivery: nothing new.
    expect((await webhook('msg_bounce_1', event)).json).toEqual({ok: true, handled: true, added: 0});
    expect(await db.emailSuppression.count()).toBe(1);
    expect(await db.auditEvent.count({where: {action: 'email.suppressed'}})).toBe(1);
    mailOn();
    expect((await inviteAndRun(STRANGER)).status).toBe('suppressed');
  });

  it('PRIV-5: a transient or undetermined bounce stores nothing', async () => {
    env.RESEND_WEBHOOK_SECRET = WEBHOOK_SECRET;
    for (const type of ['Transient', 'Undetermined']) {
      const res = await webhook(`msg_soft_${type}`, {type: 'email.bounced', data: {to: [STRANGER], bounce: {type}}});
      expect(res.json).toEqual({ok: true, handled: false});
    }
    expect(await db.emailSuppression.count()).toBe(0);
  });

  it('CODE-4: a bad signature is 401 and no secret is 404; neither stores anything', async () => {
    env.RESEND_WEBHOOK_SECRET = WEBHOOK_SECRET;
    const event = {type: 'email.complained', data: {to: [STRANGER]}};
    expect((await webhook('msg_forged', event, new Uint8Array(32).fill(7))).status).toBe(401);
    delete env.RESEND_WEBHOOK_SECRET;
    expect((await webhook('msg_nosecret', event)).status).toBe(404);
    expect(await db.emailSuppression.count()).toBe(0);
  });

  it('API-2: a 1 MB chunked body is 413 before the signature is checked', async () => {
    env.RESEND_WEBHOOK_SECRET = WEBHOOK_SECRET;
    const chunk = new Uint8Array(16 * 1024).fill(97);
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= 64) return controller.close();
        pulled++;
        controller.enqueue(chunk);
      },
    });
    const res = await outside('/site-api/email/resend-webhook', {method: 'POST', body, duplex: 'half'} as RequestInit);
    expect(res.status).toBe(413);
    expect(pulled).toBeLessThan(10);
  });

  /* ------------------------------------------------------------------ PRIV-2: opting back in */

  it('PRIV-2: Settings shows the opt-out; switching email on removes it and the next email goes', async () => {
    mailOn();
    const link = (await suppressionLinkFor(ORIGIN, 'cat@example.test'))!;
    expect((await providerPost(oneClickOf(link.headers))).status).toBe(200);
    expect((await cat.get('/site-api/notification-email')).json).toMatchObject({mode: 'off', suppressed: 'unsubscribed'});
    expect((await cat.get('/site-api/morning-digest')).json.suppressed).toBe('unsubscribed');
    // Ann's settings know nothing of Cat's choice, and Ann switching on changes nothing for Cat.
    expect((await ann.request('PATCH', '/site-api/notification-email', {mode: 'immediate'})).json.suppressed).toBeNull();
    expect(await db.emailSuppression.count()).toBe(1);

    const on = await cat.request('PATCH', '/site-api/notification-email', {mode: 'immediate'});
    expect(on.status).toBe(200);
    expect(on.json).toMatchObject({mode: 'immediate', suppressed: null});
    expect(await db.emailSuppression.count()).toBe(0);
    await db.notification.create({data: {userId: catId, workspaceId: ws, kind: 'mentioned', actorId: annId}});
    await runNotificationEmails(db, {attempt: 1, maxAttempts: 3}, {send});
    expect(sent.map(m => m.to)).toEqual(['cat@example.test']);
  });

  it('PRIV-2: switching off never lifts it; a bounce or a complaint stays and is reported', async () => {
    const link = (await suppressionLinkFor(ORIGIN, 'cat@example.test'))!;
    expect((await providerPost(oneClickOf(link.headers))).status).toBe(200);
    expect((await cat.request('PATCH', '/site-api/notification-email', {mode: 'off'})).json.suppressed).toBe('unsubscribed');
    expect((await cat.request('PATCH', '/site-api/morning-digest', {hour: 7, timezone: 'UTC'})).json.suppressed).toBe('unsubscribed'); // email still off
    expect(await db.emailSuppression.count()).toBe(1);

    // A later hard bounce replaces the unsubscribe, so opting in cannot undo it.
    expect(await suppressAddresses(db, ['cat@example.test'], 'bounced')).toBe(1);
    const on = await cat.request('PATCH', '/site-api/notification-email', {mode: 'digest'});
    expect(on.json).toMatchObject({mode: 'digest', suppressed: 'bounced'});
    expect((await cat.get('/site-api/morning-digest')).json.suppressed).toBe('bounced');
    expect(await db.emailSuppression.count()).toBe(1);
  });

  /* ------------------------------------------------------------------ REQ-4: access-approved email */

  it('REQ-4: the access-approved email is not sent to a suppressed address', async () => {
    mailOn();
    const board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Ops', lanes: ['To do']})).json.board.id as number;
    const request = await db.boardAccessRequest.create({data: {boardId: board, workspaceId: ws, userId: catId, status: 'approved', decidedAt: new Date(), decidedBy: annId}, select: {id: true}});
    await suppress(db, (await addressHashes('cat@example.test')).current, 'complained');
    await runAccessApprovedEmail(db, {r: request.id}, {send});
    expect(sent).toHaveLength(0);
    await db.emailSuppression.deleteMany();
    await runAccessApprovedEmail(db, {r: request.id}, {send});
    expect(sent.map(m => m.to)).toEqual(['cat@example.test']);
  });

  /* ------------------------------------------------------------------ OPS-3: JWT_SECRET rotation */

  it('OPS-3: rows and links made now survive a JWT_SECRET change', async () => {
    mailOn();
    const invite = await inviteAndRun(STRANGER);
    const notify = (await unsubscribeFor(ORIGIN, catId, 'notifications'))!;
    await cat.request('PATCH', '/site-api/notification-email', {mode: 'immediate'});
    await suppress(db, (await addressHashes('bob-gone@example.test')).current, 'bounced');

    env.JWT_SECRET = 'a-brand-new-jwt-secret-after-rotation-0123456789';
    forgetEmailKeyForTests(); // a fresh isolate after the deploy: the key comes from the database again
    // The stored row still blocks its address.
    const blocked = await suppressAddresses(db, ['bob-gone@example.test'], 'bounced');
    expect(blocked).toBe(0);
    expect(await db.emailSuppression.count()).toBe(1);
    // The invite email's opt-out link still works and still blocks the next invite.
    const oneClick = oneClickOf(invite.message!.headers!);
    expect((await new Browser(app).get(oneClick)).json).toEqual({kind: 'all', subscribed: true});
    expect((await providerPost(oneClick)).status).toBe(200);
    expect(await isSuppressed(db, STRANGER)).toBe(true); // what the invite job asks (sessions end with the old secret)
    // The notification email's link still works.
    expect((await providerPost(oneClickOf(notify.headers))).status).toBe(200);
    expect((await db.userProfile.findUniqueOrThrow({where: {userId: catId}})).emailNotifyMode).toBe('off');
    // Nothing secret leaves the server: the key is in no answer.
    const key = (await db.$queryRaw<{value: string}[]>`SELECT value FROM app_secrets`)[0]!.value;
    expect(key.length).toBeGreaterThanOrEqual(43);
    expect(JSON.stringify((await new Browser(app).get(oneClick)).json)).not.toContain(key);
  });

  it('OPS-3: rows and links keyed on JWT_SECRET before the change still work, and a row found that way is re-keyed', async () => {
    mailOn();
    // Made by the code before OPS-3: hash and link keyed on JWT_SECRET.
    await suppress(db, await suppressionHash('cat@example.test', JWT), 'unsubscribed');
    const legacyToken = (await suppressionToken(STRANGER, JWT))!;
    await cat.request('PATCH', '/site-api/morning-digest', {hour: 7, timezone: 'UTC'});

    // The settings read finds the old row and moves it to the new key.
    expect((await cat.get('/site-api/notification-email')).json.suppressed).toBe('unsubscribed');
    expect(await db.emailSuppression.findMany({select: {emailHash: true}})).toEqual([{emailHash: (await addressHashes('cat@example.test')).current}]);
    // ... so it survives a JWT_SECRET change now.
    env.JWT_SECRET = 'a-brand-new-jwt-secret-after-rotation-0123456789';
    forgetEmailKeyForTests();
    await db.notification.create({data: {userId: catId, workspaceId: ws, kind: 'mentioned', actorId: annId}});
    await db.userProfile.update({where: {userId: catId}, data: {emailNotifyMode: 'immediate'}});
    await runNotificationEmails(db, {attempt: 1, maxAttempts: 3}, {send});
    expect(sent).toHaveLength(0);
    env.JWT_SECRET = JWT;
    forgetEmailKeyForTests();

    // An old link (keyed on the unchanged JWT_SECRET) still checks and stores its row; the sender finds it.
    const api = `/site-api/email/unsubscribe?t=${encodeURIComponent(legacyToken)}`;
    expect((await new Browser(app).get(api)).json).toEqual({kind: 'all', subscribed: true});
    expect((await providerPost(api)).status).toBe(200);
    expect((await inviteAndRun(STRANGER)).status).toBe('suppressed');
    // ... and the sender's read re-keyed that row too.
    expect(await db.emailSuppression.count({where: {emailHash: await suppressionHash(STRANGER, JWT)}})).toBe(0);
    expect(await db.emailSuppression.count({where: {emailHash: (await addressHashes(STRANGER)).current}})).toBe(1);
  });
});
