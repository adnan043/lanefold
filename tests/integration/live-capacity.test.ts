import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

/**
 * Wave 2.1 "Capacity for 20k" (integration, real Postgres):
 *   - PERF-1: the realtime token grants exactly what boardAccess() lets the person read, and writes publish small
 *     events to exactly those channels (the platform's realtime is mocked: what was asked of it is recorded);
 *   - DATA-6: a write waiting on a busy board's row lock gives up after BOARD_LOCK_TIMEOUT (503 `busy`), not 10 s;
 *   - PERF-3: a card move with a cold settings cache does not wait on itself.
 */
const rt = vi.hoisted(() => ({
  published: [] as {channels: string[]; event: string; data: unknown}[],
  grants: [] as {sub?: string; channels?: string[]; ttlSeconds?: number}[],
  tokenAnswer: null as null | {ok: false; problem: string; code: string; status: number; message: string},
}));
vi.mock('../../src/platform/realtime', () => ({
  publishBatch: async (_url: string, events: {channels: string | string[]; event: string; data?: unknown}[]) => {
    for (const e of events) rt.published.push({channels: [e.channels].flat(), event: e.event, data: e.data ?? null});
    return {ok: true, test: false, ids: []};
  },
  connectionToken: async (_url: string, grant: {sub?: string; channels?: string[]; ttlSeconds?: number}) => {
    rt.grants.push(grant);
    return rt.tokenAnswer ?? {ok: true, test: false, token: 'tok', expiresAt: new Date().toISOString()};
  },
}));

import {app} from '../../src/server/app';
import {invalidateAppSettings} from '../../src/server/entitlements';
import {realtimeAnswered, withLiveEvents} from '../../src/server/live';
import {notifyOrThrow} from '../../src/server/notifications';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

describe.skipIf(!DATABASE_URL)('capacity for 20k (integration, real Postgres)', () => {
  let ann: Browser; // owner of A
  let mia: Browser; // member of A, seat on the private board
  let nick: Browser; // member of A, no seat
  let gus: Browser; // guest: a seat on A's visible board only
  let bob: Browser; // owner of B
  let wsA: number;
  let wsB: number;
  let ids: Record<string, number>;
  let pub: number;
  let priv: number;
  let pubLane: number;
  let privLane: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    realtimeAnswered(true);
    rt.tokenAnswer = null;
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.61');
    mia = await signedIn(app, 'mia@example.test', undefined, '203.0.113.62');
    nick = await signedIn(app, 'nick@example.test', undefined, '203.0.113.63');
    gus = await signedIn(app, 'gus@example.test', undefined, '203.0.113.64');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.65');
    wsA = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    wsB = (await bob.post('/site-api/workspaces', {name: 'Beta'})).json.workspace.id;
    const users = await db.user.findMany({select: {id: true, email: true}});
    ids = Object.fromEntries(users.map(u => [u.email.split('@')[0]!, u.id]));
    await db.workspaceMember.createMany({
      data: [
        {workspaceId: wsA, userId: ids.mia!, role: 'member'},
        {workspaceId: wsA, userId: ids.nick!, role: 'member'},
      ],
    });
    pub = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Open', lanes: ['To do', 'Doing']})).json.board.id;
    priv = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Secret', lanes: ['To do']})).json.board.id;
    await db.board.update({where: {id: priv}, data: {visibility: 'private'}});
    await db.boardMember.createMany({
      data: [
        {boardId: priv, userId: ids.mia!, workspaceId: wsA, role: 'member'},
        {boardId: pub, userId: ids.gus!, workspaceId: wsA, role: 'member'},
      ],
    });
    pubLane = (await ann.get(`/site-api/boards/${pub}`)).json.lanes[0].id;
    privLane = (await ann.get(`/site-api/boards/${priv}`)).json.lanes[0].id;
    rt.published.length = 0;
    rt.grants.length = 0;
  });

  const channelsOf = (event: string) => rt.published.filter(p => p.event === event).flatMap(p => p.channels);

  /* ------------------------------------------------------------------------------------------ the token */

  it('the token grants the person their own channel and their workspaces, by role; nothing of another workspace', async () => {
    expect((await new Browser(app).post('/site-api/realtime/token')).status).toBe(401);
    const grantOf = async (b: Browser) => {
      rt.grants.length = 0;
      const res = await b.post('/site-api/realtime/token');
      expect(res.status).toBe(200);
      expect(res.json).toEqual({token: 'tok'});
      expect(rt.grants[0]!.ttlSeconds).toBeLessThanOrEqual(900);
      return {sub: rt.grants[0]!.sub, channels: [...rt.grants[0]!.channels!].sort()};
    };
    expect(await grantOf(ann)).toEqual({sub: String(ids.ann), channels: [`private-user.${ids.ann}`, `private-ws.${wsA}.*`].sort()});
    expect(await grantOf(mia)).toEqual({sub: String(ids.mia), channels: [`private-user.${ids.mia}`, `private-ws.${wsA}.open.*`].sort()});
    // A guest is no workspace member: only their own channel (their seated boards are published to it).
    expect(await grantOf(gus)).toEqual({sub: String(ids.gus), channels: [`private-user.${ids.gus}`]});
    const b = await grantOf(bob);
    expect(b.channels.some(c => c.includes(`ws.${wsA}.`))).toBe(false);
    // An archived workspace grants nothing.
    await db.workspace.update({where: {id: wsA}, data: {archivedAt: new Date()}});
    expect((await grantOf(mia)).channels).toEqual([`private-user.${ids.mia}`]);
  });

  it('Realtime off: 404 realtime_off (the app keeps polling) and the flush stops querying', async () => {
    rt.tokenAnswer = {ok: false, problem: 'not_enabled', code: 'E_REALTIME_NOT_ENABLED', status: 404, message: 'off'};
    const res = await mia.post('/site-api/realtime/token');
    expect(res.status).toBe(404);
    expect(res.json.error).toBe('realtime_off');
    expect((await ann.post(`/site-api/lanes/${pubLane}/cards`, {titles: ['x']})).status).toBe(201);
    expect(rt.published).toEqual([]);
    realtimeAnswered(true);
  });

  it('refuses a cross-site token request', async () => {
    const res = await mia.request('POST', '/site-api/realtime/token', undefined, {'sec-fetch-site': 'cross-site'});
    expect(res.status).toBe(403);
  });

  /* ---------------------------------------------------------------------------------------- publishing */

  it('a visible board: its workspace channel and its guest; the new rev; nothing of another workspace', async () => {
    const res = await ann.post(`/site-api/lanes/${pubLane}/cards`, {titles: ['one']});
    expect(res.status).toBe(201);
    const ev = rt.published.filter(p => p.event === 'board.changed');
    expect(ev).toHaveLength(1);
    expect(ev[0]!.channels.sort()).toEqual([`private-ws.${wsA}.open.board.${pub}`, `private-user.${ids.gus}`].sort());
    const rev = (await ann.get(`/site-api/boards/${pub}/rev`)).json.rev;
    expect(ev[0]!.data).toEqual({boardId: pub, rev});
    // Ids and counters only: no title, no name.
    expect(JSON.stringify(rt.published)).not.toMatch(/one|Open|Alpha/);
    expect(rt.published.flatMap(p => p.channels).some(c => c.includes(`ws.${wsB}.`))).toBe(false);
  });

  it('a private board: the admin channel and its seat, never the members channel or a seatless member', async () => {
    expect((await mia.post(`/site-api/lanes/${privLane}/cards`, {titles: ['hidden']})).status).toBe(201);
    const chans = channelsOf('board.changed');
    // Its seats (mia, and ann who made it), as read from board_members.
    const seats = (await db.boardMember.findMany({where: {boardId: priv}, select: {userId: true}})).map(s => `private-user.${s.userId}`);
    expect(seats).toContain(`private-user.${ids.mia}`);
    expect(chans.sort()).toEqual([`private-ws.${wsA}.admin.board.${priv}`, ...seats].sort());
    expect(chans).not.toContain(`private-user.${ids.nick}`);
    expect(chans.some(c => c.includes('.open.'))).toBe(false);
  });

  it('a move and a read publish (or not) as they should; a refused write publishes nothing', async () => {
    const card = (await ann.post(`/site-api/lanes/${pubLane}/cards`, {titles: ['m']})).json.items[0].id;
    const lane2 = (await ann.get(`/site-api/boards/${pub}`)).json.lanes[1].id;
    rt.published.length = 0;
    await ann.get(`/site-api/boards/${pub}`);
    expect(rt.published).toEqual([]);
    expect((await nick.post(`/site-api/lanes/${privLane}/cards`, {titles: ['no']})).status).toBe(404);
    expect(rt.published).toEqual([]);
    expect((await ann.post(`/site-api/cards/${card}/move`, {laneId: lane2, afterId: null})).status).toBe(200);
    expect(channelsOf('board.changed')).toContain(`private-ws.${wsA}.open.board.${pub}`);
  });

  it('chat: a channel message to the workspace chat channel, a DM to its two people only', async () => {
    const channel = (await ann.post(`/site-api/workspaces/${wsA}/conversations`, {kind: 'channel', name: 'talk'})).json.conversation.id;
    const dm = (await mia.post(`/site-api/workspaces/${wsA}/conversations`, {kind: 'dm', userIds: [ids.ann]})).json.conversation.id;
    rt.published.length = 0;
    expect((await ann.post(`/site-api/conversations/${channel}/messages`, {body: 'hello all', clientId: 'live-c-0001'})).status).toBe(201);
    expect(channelsOf('chat.moved')).toEqual([`private-ws.${wsA}.open.chat`]);
    const sent = rt.published.find(p => p.event === 'chat.moved')!.data as Record<string, unknown>;
    expect(sent).toMatchObject({conversationId: channel, workspaceId: wsA, senderId: ids.ann});
    expect(sent.lastSeq).toBeGreaterThan(0);
    rt.published.length = 0;
    expect((await mia.post(`/site-api/conversations/${dm}/messages`, {body: 'just us', clientId: 'live-c-0002'})).status).toBe(201);
    expect(channelsOf('chat.moved').sort()).toEqual([`private-user.${ids.ann}`, `private-user.${ids.mia}`].sort());
    expect(JSON.stringify(rt.published)).not.toMatch(/just us|hello all/);
  });

  it('notifications: each person on their own channel', async () => {
    await withLiveEvents('https://shop.example.test/site-api/x', () =>
      notifyOrThrow(db as never, [ids.mia!, ids.nick!], {workspaceId: wsA, kind: 'comment', actorId: ids.ann!, boardId: pub})
    );
    expect(channelsOf('notification.new').sort()).toEqual([`private-user.${ids.mia}`, `private-user.${ids.nick}`].sort());
  });

  /* ------------------------------------------------------------------------------- DATA-6 and PERF-3 */

  it('DATA-6: a write queued behind a held board lock answers 503 busy after ~2 s, not after 10 s', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>(resolve => (locked = resolve));
    const holder = db.$transaction(
      async tx => {
        await tx.$queryRaw`SELECT id FROM boards WHERE id = ${pub} FOR UPDATE`;
        locked();
        await held;
      },
      {timeout: 15_000}
    );
    await isLocked;
    const started = Date.now();
    const res = await ann.post(`/site-api/lanes/${pubLane}/cards`, {titles: ['queued']});
    const took = Date.now() - started;
    release();
    await holder;
    expect(res.status).toBe(503);
    expect(res.json.error).toBe('busy');
    expect(res.headers.get('retry-after')).toBe('1');
    expect(took).toBeGreaterThanOrEqual(1500);
    expect(took).toBeLessThan(4000);
    // Nothing was written; once the lock is free the same write goes through.
    expect(await db.card.count({where: {boardId: pub, title: 'queued'}})).toBe(0);
    expect((await ann.post(`/site-api/lanes/${pubLane}/cards`, {titles: ['queued']})).status).toBe(201);
  }, 20_000);

  it('DATA-6: parallel adds on one board all answer, quickly, as 201 or 503 busy; numbers stay unique', async () => {
    const started = Date.now();
    const answers = await Promise.all(Array.from({length: 30}, (_, i) => ann.post(`/site-api/lanes/${pubLane}/cards`, {titles: [`p${i}`]})));
    expect(Date.now() - started).toBeLessThan(15_000);
    for (const a of answers) expect([201, 503]).toContain(a.status);
    for (const a of answers.filter(x => x.status === 503)) expect(a.json.error).toBe('busy');
    const made = answers.filter(a => a.status === 201).length;
    const rows = await db.card.findMany({where: {boardId: pub}, select: {number: true}});
    expect(rows).toHaveLength(made);
    expect(new Set(rows.map(r => r.number)).size).toBe(made);
  }, 30_000);

  it('PERF-3: a move with a cold settings cache completes promptly (the read-only check is not awaited under the lock)', async () => {
    const card = (await ann.post(`/site-api/lanes/${pubLane}/cards`, {titles: ['cold']})).json.items[0].id;
    const lane2 = (await ann.get(`/site-api/boards/${pub}`)).json.lanes[1].id;
    await invalidateAppSettings();
    const started = Date.now();
    const res = await ann.post(`/site-api/cards/${card}/move`, {laneId: lane2, afterId: null});
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
