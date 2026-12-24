import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {runMorningDigest} from '../../src/server/jobs/morning-digest';
import {fakeSend, refused} from '../support/platform-email';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

type J = Record<string, any>;
const STRANGER = 'zqx-wave2-stranger@example.test';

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

  const newCard = async (title: string) => (await ann.post(`/site-api/lanes/${lane}/cards`, {title})).json.items[0].id as number;

  /* --------------------------------------------------------------- OPS-6 digest retry */

  it('OPS-6: a digest email the platform did not take is sent by the next run, once; a refused one is not retried', async () => {
    const now = new Date(`${new Date().toISOString().slice(0, 10)}T09:00:00.000Z`);
    const card = await newCard('Due today');
    await db.card.update({where: {id: card}, data: {dueDate: new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`)}});
    await db.cardMember.create({data: {cardId: card, userId: catId, workspaceId: ws}});
    await db.userProfile.upsert({
      where: {userId: catId},
      create: {userId: catId, digestHour: 7, digestTz: 'UTC', emailNotifyMode: 'digest'},
      update: {digestHour: 7, digestTz: 'UTC', emailNotifyMode: 'digest'},
    });
    const down = fakeSend(() => refused('try_later'));
    const first = await runMorningDigest(db, now, {send: down.send, sleep: async () => {}});
    expect(first.made).toBe(1);
    expect(first.unsent).toBe(1);
    const row = () => db.digest.findFirstOrThrow({where: {userId: catId}, select: {emailedAt: true, cardIds: true}});
    expect((await row()).emailedAt).toBeNull();
    expect((await row()).cardIds).toEqual([card]); // DATA-9: JSON, values kept
    // The digest's notification row is stamped with the database's real clock, but this test runs the job on a fixed
    // clock (09:00 UTC today): put the row on the test's clock too, or the retry window (RETRY_HOURS back from the
    // job's `now`) misses it whenever the suite runs before about 04:00 UTC.
    await db.$executeRaw`UPDATE notifications SET created_at = ${now} WHERE user_id = ${catId} AND kind = 'digest'`;
    // The next hourly run: nothing new to make, the unsent email goes out.
    const {send: up, sent} = fakeSend();
    const second = await runMorningDigest(db, new Date(now.getTime() + 3600_000), {send: up, sleep: async () => {}});
    expect(second.made).toBe(0);
    expect(second.emailed).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.idempotencyKey).toBe(down.sent[0]!.idempotencyKey);
    expect(sent[0]!.stream).toBe('transactional');
    expect((await row()).emailedAt).not.toBeNull();
    // Never twice once sent.
    await runMorningDigest(db, new Date(now.getTime() + 2 * 3600_000), {send: up, sleep: async () => {}});
    expect(sent).toHaveLength(1);

    // A refusal of the email itself (`invalid`) settles it: no retry.
    await db.digest.deleteMany();
    await db.notification.deleteMany({where: {kind: 'digest'}});
    await db.userProfile.update({where: {userId: catId}, data: {digestLastOn: null, digestSentAt: null}});
    await runMorningDigest(db, now, {send: fakeSend(() => refused('invalid')).send, sleep: async () => {}});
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
