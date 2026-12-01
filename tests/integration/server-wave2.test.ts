import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {getDb} from '../../src/platform/db';
import {inRequestScope} from '../../src/platform/request-scope';
import {app} from '../../src/server/app';
import {suppress, suppressionHash} from '../../src/server/email-suppression';
import {runInviteEmails, sealInviteItem} from '../../src/server/jobs/invite-email';
import {runMorningDigest} from '../../src/server/jobs/morning-digest';
import {runNotificationEmails} from '../../src/server/jobs/notification-email';
import type {MailMessage, MailResult} from '../../src/server/mail/send';
import {Browser, configureEnv, DATABASE_URL, db, ORIGIN, resetDatabase, signedIn, userId} from './support/harness';
import {env} from './support/cloudflare-workers';

type J = Record<string, any>;
const STRANGER = 'zqx-wave2-stranger@example.test';

/** A mail provider's one-click POST (RFC 8058): no cookie, no CSRF token. */
async function providerPost(path: string) {
  return inRequestScope(async () => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: {'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'mail-provider'},
      body: 'List-Unsubscribe=One-Click',
    });
    await getDb()?.$disconnect();
    return {status: res.status, json: (await res.json().catch(() => ({}))) as J};
  });
}

const mailOn = () => {
  env.RESEND_API_KEY = 're_test_key_never_real';
  env.MAIL_FROM = 'Lanefold <no-reply@example.test>';
};
const mailOff = () => {
  delete env.RESEND_API_KEY;
  delete env.MAIL_FROM;
};

/** Wave-2 server fixes (real Postgres): PRIV-3, OPS-6, MAP-2, OPS-8 wiring, FE-2, API-7. */
describe.skipIf(!DATABASE_URL)('server wave-2 fixes (integration, real Postgres)', () => {
  let ann: Browser;
  let bob: Browser;
  let cat: Browser;
  let annId: number;
  let bobId: number;
  let catId: number;
  let ws: number;
  let board: number;
  let lane: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    mailOff();
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.151');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.152');
    cat = await signedIn(app, 'cat@example.test', undefined, '203.0.113.153');
    [annId, bobId, catId] = [await userId('ann@example.test'), await userId('bob@example.test'), await userId('cat@example.test')];
    ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id as number;
    await db.workspaceMember.create({data: {workspaceId: ws, userId: catId, role: 'member'}});
    await db.workspace.update({where: {id: ws}, data: {memberCount: 2}});
    board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Ops', lanes: ['To do']})).json.board.id as number;
    lane = (await ann.get(`/site-api/boards/${board}`)).json.lanes[0].id as number;
  });
  afterAll(mailOff);

  const newCard = async (title: string) => (await ann.post(`/site-api/lanes/${lane}/cards`, {title})).json.items[0].id as number;

  /* --------------------------------------------------------------- PRIV-3 caps */

  it('PRIV-3: a 4th invite email to one address within 7 days, across workspaces and a board, is a 429', async () => {
    const others: number[] = [];
    for (const name of ['Beta', 'Gamma', 'Delta']) others.push((await ann.post('/site-api/workspaces', {name})).json.workspace.id as number);
    const invite = (w: number) => ann.post(`/site-api/workspaces/${w}/invites`, {email: STRANGER, sendEmail: true});
    expect((await invite(ws)).status).toBe(201);
    expect((await invite(others[0]!)).status).toBe(201);
    expect((await invite(others[1]!)).status).toBe(201);
    const fourth = await invite(others[2]!);
    expect(fourth.status).toBe(429);
    expect(fourth.json.error).toBe('rate_limited');
    expect(fourth.json.message).toMatch(/enough invite emails this week/);
    // The board's Share dialog counts the same address.
    const viaBoard = await ann.post(`/site-api/boards/${board}/invites`, {email: STRANGER, role: 'member'});
    expect(viaBoard.status).toBe(429);
    // Another address is still fine; an invite without an email is never capped.
    expect((await invite(others[2]!)).status).toBe(429);
    expect((await ann.post(`/site-api/workspaces/${others[2]}/invites`, {email: 'zqx-other@example.test', sendEmail: true})).status).toBe(201);
    expect((await ann.post(`/site-api/workspaces/${others[2]}/invites`, {email: STRANGER})).status).toBe(201);
    // Older than 7 days does not count.
    await db.workspaceInvite.updateMany({data: {emailQueuedAt: new Date(Date.now() - 8 * 86_400_000)}});
    expect((await invite(others[2]!)).status).toBe(201);
  });

  /* --------------------------------------------------------------- PRIV-3 suppression */

  it('PRIV-3: every invite email carries a "don\'t email me again" link; using it stops every later email to that address', async () => {
    mailOn();
    const sent: MailMessage[] = [];
    const send = async (m: MailMessage): Promise<MailResult> => (sent.push(m), {kind: 'sent', id: null});
    const made = (await ann.post(`/site-api/workspaces/${ws}/invites`, {email: STRANGER, sendEmail: true})).json;
    const item = (await sealInviteItem(annId, made.id, STRANGER, made.token))!;
    await runInviteEmails(db, {v: 1, w: ws, by: annId, items: [item]}, {attempt: 1, maxAttempts: 5}, {send});
    expect(sent).toHaveLength(1);
    const oneClick = /<([^>]+)>/.exec(sent[0]!.headers!['List-Unsubscribe']!)![1]!;
    const path = new URL(oneClick).pathname + new URL(oneClick).search;
    expect(sent[0]!.text).toContain('/account/unsubscribe/?t=x');
    expect(sent[0]!.html).toContain('/account/unsubscribe/?t=x');
    // The link reads and acts with no sign-in, and never shows the address.
    const anon = new Browser(app);
    expect((await anon.get(path)).json).toEqual({kind: 'all', subscribed: true});
    const res = await providerPost(path);
    expect(res.status).toBe(200);
    expect(res.json.kind).toBe('all');
    expect(JSON.stringify(res.json)).not.toContain(STRANGER);
    expect((await providerPost(path)).status).toBe(200); // a repeat is harmless
    expect((await anon.get(path)).json.subscribed).toBe(false);
    expect(await db.emailSuppression.count()).toBe(1);
    expect(JSON.stringify(await db.emailSuppression.findMany())).not.toContain(STRANGER);
    // The next invite to that address is never mailed: 'suppressed', not resendable.
    const again = (await ann.post(`/site-api/workspaces/${ws}/invites`, {email: STRANGER, sendEmail: true})).json;
    const item2 = (await sealInviteItem(annId, again.id, STRANGER, again.token))!;
    await runInviteEmails(db, {v: 1, w: ws, by: annId, items: [item2]}, {attempt: 1, maxAttempts: 5}, {send});
    expect(sent).toHaveLength(1);
    expect((await db.workspaceInvite.findUniqueOrThrow({where: {id: again.id}})).emailStatus).toBe('suppressed');
    // A forged token is a 404.
    expect((await providerPost(path.replace(/\.[A-Za-z0-9_-]{43}$/, '.' + 'A'.repeat(43)))).status).toBe(404);
  });

  it('PRIV-3: notification emails and the morning digest skip a suppressed address (the digest is settled, never retried)', async () => {
    mailOn();
    await db.userProfile.upsert({where: {userId: catId}, create: {userId: catId, emailNotifyMode: 'immediate'}, update: {emailNotifyMode: 'immediate'}});
    await db.notification.create({data: {userId: catId, workspaceId: ws, kind: 'mentioned', actorId: annId}});
    await suppress(db, await suppressionHash('cat@example.test'), 'unsubscribed');
    const sent: MailMessage[] = [];
    const send = async (m: MailMessage): Promise<MailResult> => (sent.push(m), {kind: 'sent', id: null});
    await runNotificationEmails(db, {attempt: 1, maxAttempts: 3}, {send});
    expect(sent).toHaveLength(0);

    const now = new Date(`${new Date().toISOString().slice(0, 10)}T09:00:00.000Z`);
    const card = await newCard('Due today');
    await db.card.update({where: {id: card}, data: {dueDate: new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`)}});
    await db.cardMember.create({data: {cardId: card, userId: catId, workspaceId: ws}});
    await db.userProfile.update({where: {userId: catId}, data: {digestHour: 7, digestTz: 'UTC', emailNotifyMode: 'digest'}});
    const run = await runMorningDigest(db, now, {send, sleep: async () => {}});
    expect(run.made).toBe(1);
    expect(sent).toHaveLength(0);
    expect((await db.digest.findFirstOrThrow({where: {userId: catId}})).emailedAt).not.toBeNull();
  });

  /* --------------------------------------------------------------- OPS-6 digest retry */

  it('OPS-6: a digest email the provider did not take is sent by the next run, once; a refused one is not retried', async () => {
    mailOn();
    const now = new Date(`${new Date().toISOString().slice(0, 10)}T09:00:00.000Z`);
    const card = await newCard('Due today');
    await db.card.update({where: {id: card}, data: {dueDate: new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`)}});
    await db.cardMember.create({data: {cardId: card, userId: catId, workspaceId: ws}});
    await db.userProfile.upsert({
      where: {userId: catId},
      create: {userId: catId, digestHour: 7, digestTz: 'UTC', emailNotifyMode: 'digest'},
      update: {digestHour: 7, digestTz: 'UTC', emailNotifyMode: 'digest'},
    });
    const tries: string[] = [];
    const down = async (m: MailMessage): Promise<MailResult> => (tries.push(m.idempotencyKey ?? ''), {kind: 'retry', status: 503});
    const first = await runMorningDigest(db, now, {send: down, sleep: async () => {}});
    expect(first.made).toBe(1);
    expect(first.unsent).toBe(1);
    const row = () => db.digest.findFirstOrThrow({where: {userId: catId}, select: {emailedAt: true, cardIds: true}});
    expect((await row()).emailedAt).toBeNull();
    expect((await row()).cardIds).toEqual([card]); // DATA-9: JSON, values kept
    // The next hourly run: nothing new to make, the unsent email goes out.
    const sent: MailMessage[] = [];
    const up = async (m: MailMessage): Promise<MailResult> => (sent.push(m), {kind: 'sent', id: null});
    const second = await runMorningDigest(db, new Date(now.getTime() + 3600_000), {send: up, sleep: async () => {}});
    expect(second.made).toBe(0);
    expect(second.emailed).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.idempotencyKey).toBe(tries[0]);
    expect((await row()).emailedAt).not.toBeNull();
    // Never twice once sent.
    await runMorningDigest(db, new Date(now.getTime() + 2 * 3600_000), {send: up, sleep: async () => {}});
    expect(sent).toHaveLength(1);

    // A provider refusal (4xx) settles it: no retry.
    await db.digest.deleteMany();
    await db.notification.deleteMany({where: {kind: 'digest'}});
    await db.userProfile.update({where: {userId: catId}, data: {digestLastOn: null, digestSentAt: null}});
    const refused = async (): Promise<MailResult> => ({kind: 'failed', status: 422});
    await runMorningDigest(db, now, {send: refused, sleep: async () => {}});
    expect((await row()).emailedAt).not.toBeNull();
    await runMorningDigest(db, new Date(now.getTime() + 3600_000), {send: up, sleep: async () => {}});
    expect(sent).toHaveLength(1);
  });

  /* --------------------------------------------------------------- MAP-2 guests' notifications */

  it('MAP-2: a guest sees their assignment notification on the board they hold a seat on; a removed guest does not', async () => {
    const card = await newCard('For the guest');
    await db.boardMember.create({data: {boardId: board, userId: bobId, workspaceId: ws, role: 'member'}});
    expect((await ann.request('PUT', `/site-api/cards/${card}/members/${bobId}`)).status).toBe(200);
    expect(await db.notification.count({where: {userId: bobId, kind: 'assigned'}})).toBe(1);
    const list = await bob.get('/site-api/notifications');
    expect(list.status).toBe(200);
    expect(list.json.items.map((n: J) => [n.kind, n.boardId, n.cardId])).toEqual([['assigned', board, card]]);
    expect((await bob.get('/site-api/notifications/unread-count')).json.count).toBe(1);
    // A guest never sees a row of that workspace without a board (a channel mention), nor of another board.
    const other = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Other'})).json.board.id as number;
    await db.notification.createMany({
      data: [
        {userId: bobId, workspaceId: ws, kind: 'message_mention', actorId: annId},
        {userId: bobId, workspaceId: ws, kind: 'assigned', actorId: annId, boardId: other},
      ],
    });
    expect((await bob.get('/site-api/notifications')).json.items).toHaveLength(1);
    expect((await bob.get('/site-api/notifications/unread-count')).json.count).toBe(1);
    // Seat removed: nothing shows any more.
    await db.boardMember.deleteMany({where: {boardId: board, userId: bobId}});
    expect((await bob.get('/site-api/notifications')).json.items).toEqual([]);
    expect((await bob.get('/site-api/notifications/unread-count')).json.count).toBe(0);
  });

  /* --------------------------------------------------------------- FE-2 dueAt */

  it('FE-2: every board card carries dueAt; My Day puts a passed due time in overdue', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const day = new Date(`${today}T00:00:00.000Z`);
    const [passed, later, dayOnly] = [await newCard('Passed'), await newCard('Later'), await newCard('Day only')];
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Math.max(Date.now() + 60_000, Math.min(Date.now() + 3600_000, day.getTime() + 86_399_000)));
    await db.card.update({where: {id: passed}, data: {dueDate: day, dueAt: past}});
    await db.card.update({where: {id: later}, data: {dueDate: day, dueAt: future}});
    await db.card.update({where: {id: dayOnly}, data: {dueDate: day}});
    for (const id of [passed, later, dayOnly]) await db.cardMember.create({data: {cardId: id, userId: annId, workspaceId: ws}});

    const open = (await ann.get(`/site-api/boards/${board}`)).json;
    const byId = new Map<number, J>(open.lanes[0].cards.map((c: J) => [c.id, c]));
    expect(byId.get(passed)!.dueAt).toBe(past.toISOString());
    expect(byId.get(dayOnly)!.dueAt).toBeNull();
    const changes = (await ann.get(`/site-api/boards/${board}/changes?since=0`)).json;
    expect(changes.cards.find((c: J) => c.id === later).dueAt).toBe(future.toISOString());
    const page = (await ann.get(`/site-api/lanes/${lane}/cards`)).json;
    expect(page.items.find((c: J) => c.id === passed).dueAt).toBe(past.toISOString());

    const myDay = (await ann.get(`/site-api/my-day?today=${today}`)).json;
    const group = new Map<number, string>(myDay.items.map((i: J) => [i.id, i.group]));
    expect(group.get(passed)).toBe('overdue');
    expect(group.get(dayOnly)).toBe('today');
    if (future.toISOString().slice(0, 10) === today) expect(group.get(later)).toBe('today');
    expect(myDay.items.find((i: J) => i.id === passed).dueAt).toBe(past.toISOString());
  });

  /* --------------------------------------------------------------- API-7 comment clientId */

  it('API-7: the same comment clientId twice at once makes one comment and one notification', async () => {
    const card = await newCard('Talk');
    await db.cardMember.create({data: {cardId: card, userId: catId, workspaceId: ws}});
    const post = () => ann.post(`/site-api/cards/${card}/comments`, {body: 'Hello', clientId: 'c-123_abc'});
    const [a, b] = await Promise.all([post(), post()]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.json.comment.id).toBe(b.json.comment.id);
    expect(await db.comment.count({where: {cardId: card}})).toBe(1);
    expect(await db.notification.count({where: {userId: catId, kind: 'comment'}})).toBe(1);
    // Later repeat: the same comment, 200, nobody told again; the count on the card is still 1.
    const again = await post();
    expect(again.status).toBe(200);
    expect(again.json.repeated).toBe(true);
    expect(again.json.card.commentCount).toBe(1);
    expect(await db.notification.count({where: {userId: catId, kind: 'comment'}})).toBe(1);
    // Someone else with the same key on that card never gets Ann's comment.
    const theirs = await cat.post(`/site-api/cards/${card}/comments`, {body: 'Mine', clientId: 'c-123_abc'});
    expect(theirs.status).toBe(409);
    expect(JSON.stringify(theirs.json)).not.toContain('Hello');
    // No key: as before; a bad key: 422.
    expect((await ann.post(`/site-api/cards/${card}/comments`, {body: 'No key'})).status).toBe(201);
    expect((await ann.post(`/site-api/cards/${card}/comments`, {body: 'Bad', clientId: 'has space'})).status).toBe(422);
    expect((await ann.post(`/site-api/cards/${card}/comments`, {body: 'Bad', clientId: 'x'.repeat(65)})).status).toBe(422);
  });

  /* --------------------------------------------------------------- MAP-17 / REQ-5 */

  it('MAP-17: the workspace cap counts owned workspaces (a handed-over one counts for its new owner)', async () => {
    for (let i = 0; i < 9; i++) expect((await bob.post('/site-api/workspaces', {name: `B${i}`})).status).toBe(201);
    // Bob owns 9; Ann hands Alpha to Bob: now 10, so Bob cannot create another.
    await db.workspaceMember.update({where: {workspaceId_userId: {workspaceId: ws, userId: annId}}, data: {role: 'admin'}});
    await db.workspaceMember.create({data: {workspaceId: ws, userId: bobId, role: 'owner'}});
    const refused = await bob.post('/site-api/workspaces', {name: 'Over'});
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe('limit_reached');
    expect(refused.json.message).toMatch(/own up to 10/);
  });
});
