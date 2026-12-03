import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

import {app} from '../../src/server/app';
import {getDb} from '../../src/platform/db';
import {inRequestScope} from '../../src/platform/request-scope';
import {dbLimited} from '../../src/server/soft-limit';
import {env} from './support/cloudflare-workers';
import {Browser, configureEnv, DATABASE_URL, db, ORIGIN, resetDatabase, signedIn} from './support/harness';

type J = Record<string, any>;

/**
 * Fix wave "api-edge" (real Postgres): bad bodies are 4xx, limits hold under parallel bursts, outages and busy rows are
 * 503, a blocked account deletion is 409, access requests from strangers store nothing, uploads are checked against
 * the stored file, board settings move the rev, and a deleted DM peer reads as deleted.
 */
describe.skipIf(!DATABASE_URL)('api edge fixes (integration, real Postgres)', () => {
  let ann: Browser; // owner of A
  let mia: Browser; // member of A
  let bob: Browser; // owner of B, nothing in A
  let ids: Record<string, number>;
  let wsA: number;
  let channel: number;
  let board: number;

  // The platform's file API (what src/platform/files.ts calls): `stored` is what the next completion reports.
  const harnessFetch = globalThis.fetch;
  let fileSeq = 0;
  let stored: {size?: number; contentType?: string} = {};
  beforeAll(() => {
    configureEnv();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const hit = /\/api\/site\/v1\/files(\/.*)?$/.exec(url.split('?')[0]!);
      if (!hit) return harnessFetch(input, init);
      const path = hit[1] ?? '';
      const ok = (data: unknown, status = 200) => new Response(JSON.stringify({data}), {status, headers: {'content-type': 'application/json'}});
      if (path === '/uploads') {
        const body = JSON.parse(String(init?.body)) as {name: string; contentType: string; size: number};
        const id = `file_${String(++fileSeq).padStart(26, '0')}`;
        return ok({file: {id, ...body, visibility: 'private', status: 'pending'}, upload: {method: 'PUT', url: `https://store.example/${id}`, headers: {}, expiresAt: ''}}, 201);
      }
      const done = /^\/(file_[0-9a-z]+)\/complete$/.exec(path);
      if (done) return ok({file: {id: done[1], status: 'ready', ...stored}});
      if (/^\/(file_[0-9a-z]+)$/.test(path) && init?.method === 'DELETE') return ok({deleted: true});
      return new Response('{}', {status: 404});
    }) as typeof fetch;
  });
  afterAll(async () => {
    globalThis.fetch = harnessFetch;
    await db.$disconnect();
  });
  afterEach(() => {
    stored = {};
    vi.restoreAllMocks();
  });
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.161');
    mia = await signedIn(app, 'mia@example.test', undefined, '203.0.113.162');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.163');
    wsA = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    await bob.post('/site-api/workspaces', {name: 'Beta'});
    const users = await db.user.findMany({select: {id: true, email: true}});
    ids = Object.fromEntries(users.map(u => [u.email.split('@')[0]!, u.id]));
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: ids.mia!, role: 'member'}});
    channel = (await ann.post(`/site-api/workspaces/${wsA}/conversations`, {kind: 'channel', name: 'general'})).json.conversation.id;
    board = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Secret', lanes: ['To do'], visibility: 'private'})).json.board.id;
  }, 30_000);

  /** A request with a body sent as is (the harness always sends JSON.stringify of its body). */
  async function rawRequest(b: Browser, method: string, path: string, body: string) {
    if (!b.cookie('site_csrf')) await b.get('/site-api/auth/csrf');
    const headers = new Headers({
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      'cf-connecting-ip': b.ip,
      'user-agent': 'integration-test',
      'content-type': 'application/json',
      'x-csrf-token': b.cookie('site_csrf') ?? '',
      cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join('; '),
    });
    return inRequestScope(async () => {
      const res = await app.request(`${ORIGIN}${path}`, {method, headers, body}, {}, {waitUntil() {}, passThroughOnException() {}, props: {}} as never);
      await getDb()?.$disconnect();
      const text = await res.text();
      return {status: res.status, json: (text ? JSON.parse(text) : {}) as J, headers: res.headers};
    });
  }

  /* ---- API-1 / API-2: bad input is a 4xx ------------------------------------------------------------------------ */

  it('a malformed or empty JSON body answers 400 invalid_input, never 500 (API-1)', async () => {
    const lane = (await db.lane.findFirstOrThrow({where: {boardId: board}, select: {id: true}})).id;
    const routes: [string, string][] = [
      ['PATCH', `/site-api/workspaces/${wsA}`],
      ['POST', `/site-api/lanes/${lane}/cards`],
      ['POST', `/site-api/conversations/${channel}/messages`],
      ['PATCH', `/site-api/boards/${board}/sharing`],
    ];
    for (const [method, path] of routes) {
      for (const body of ['{"a":', '']) {
        const res = await rawRequest(ann, method, path, body);
        expect(res.status, `${method} ${path} ${JSON.stringify(body)}`).toBe(400);
        expect(res.json.error).toBe('invalid_input');
      }
    }
  });

  it('a NUL byte or a lone surrogate in a name answers 422, nothing is stored (API-2)', async () => {
    for (const name of ['a\u0000b', 'a\ud800b']) {
      const res = await ann.post('/site-api/workspaces', {name});
      expect(res.status).toBe(422);
      expect(res.json.fieldCodes).toEqual({name: 'invalid'});
    }
    expect(await db.workspace.count({where: {createdBy: ids.ann!}})).toBe(1);
  });

  /* ---- API-3 / DATA-3 / MAP-11: limits hold under bursts -------------------------------------------------------- */

  it('40 parallel chat sends by one person store at most 20; the rest are 429, none 500 (API-3 / DATA-3)', async () => {
    const sends = await Promise.all(
      Array.from({length: 40}, (_, i) => mia.post(`/site-api/conversations/${channel}/messages`, {body: `burst ${i}`, clientId: `burst-${i}-${Date.now()}`}))
    );
    const statuses = sends.map(s => s.status);
    expect(statuses.filter(s => s !== 201 && s !== 429)).toEqual([]);
    const stored = await db.message.count({where: {senderId: ids.mia!}});
    expect(stored).toBeLessThanOrEqual(20);
    expect(statuses.filter(s => s === 201)).toHaveLength(stored);
    const refused = sends.find(s => s.status === 429);
    expect(refused?.headers.get('retry-after')).toBe('30');
    // The seq has no gaps: a refused send spends nothing.
    const seqs = (await db.message.findMany({where: {conversationId: channel}, select: {seq: true}, orderBy: {seq: 'asc'}})).map(m => Number(m.seq));
    expect(seqs).toEqual(Array.from({length: seqs.length}, (_, i) => i + 1));
    // Another person is not held back by mia's full minute.
    expect((await ann.post(`/site-api/conversations/${channel}/messages`, {body: 'hi', clientId: `ann-${Date.now()}`})).status).toBe(201);
  }, 60_000);

  it('the exact limiter lets exactly `max` of a parallel burst through (MAP-11)', async () => {
    const out = await Promise.all(Array.from({length: 30}, () => dbLimited(db, ids.mia!, 'test-burst', 7, 60)));
    expect(out.filter(limited => !limited)).toHaveLength(7);
    // Per person and per name.
    expect(await dbLimited(db, ids.ann!, 'test-burst', 7, 60)).toBe(false);
    expect(await dbLimited(db, ids.mia!, 'test-other', 7, 60)).toBe(false);
  }, 30_000);

  it('40 parallel mutes (limit 30 a minute) answer at most 30 times 200 (MAP-11)', async () => {
    const res = await Promise.all(Array.from({length: 40}, () => mia.request('PUT', `/site-api/conversations/${channel}/mute`, {})));
    const statuses = res.map(r => r.status);
    expect(statuses.filter(s => s !== 200 && s !== 429)).toEqual([]);
    expect(statuses.filter(s => s === 200).length).toBeLessThanOrEqual(30);
    expect(statuses.filter(s => s === 429).length).toBeGreaterThanOrEqual(10);
  }, 60_000);

  /* ---- OPS-4 / OPS-13: an outage is a 503 ------------------------------------------------------------------------ */

  it('/health checks the database: 200 when it answers, 503 + Retry-After when it does not; API routes answer 503 (OPS-4)', async () => {
    const up = await ann.get('/site-api/health');
    expect(up.status).toBe(200);
    expect(up.json).toMatchObject({ok: true, database: true, databaseUp: true});
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const good = env.DATABASE_URL;
    env.DATABASE_URL = 'postgresql://nobody:nothing@127.0.0.1:1/none';
    try {
      const down = await ann.get('/site-api/health');
      expect(down.status).toBe(503);
      expect(down.json).toMatchObject({ok: false, databaseUp: false});
      expect(down.headers.get('retry-after')).toBe('30');
      const list = await ann.get('/site-api/workspaces');
      expect(list.status).toBe(503);
      expect(list.json.error).toBe('site_database_unavailable');
      expect(list.headers.get('retry-after')).toBe('30');
      // A public share link during the outage: the log line keeps the route, never the token (OPS-13).
      const token = 'Zx9yW8vU7tS6rQ5pO4nM3lK2jI1hG0fE_dC-bA9zY8x';
      expect((await new Browser(app).get(`/site-api/public/boards/${token}`)).status).toBe(503);
      const logged = errors.mock.calls.map(call => call.map(String).join(' ')).join('\n');
      expect(logged).toContain('/public/boards/:token');
      expect(logged).not.toContain(token);
    } finally {
      env.DATABASE_URL = good;
    }
  });

  /* ---- MAP-15 / REQ-3: a blocked deletion is a 409 --------------------------------------------------------------- */

  it('deleting the only owner of a shared workspace answers 409 last_workspace_owner, nothing deleted (MAP-15)', async () => {
    const res = await ann.post('/site-api/auth/delete-account', {password: 'a long test passphrase', confirm: 'DELETE'});
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('last_workspace_owner');
    expect(await db.user.count({where: {id: ids.ann!}})).toBe(1);
  });

  /* ---- SEC-1 / MAP-9: access requests ---------------------------------------------------------------------------- */

  it('a stranger asking for a board stores and notifies nothing; real and missing boards answer the same (SEC-1 / MAP-9)', async () => {
    const real = await bob.post(`/site-api/boards/${board}/access-request`, {});
    const missing = await bob.post('/site-api/boards/999999/access-request', {});
    // REQ-6: the answer says no request was sent (and is the same for a real and a missing board).
    expect([real.status, real.json]).toEqual([200, {status: 'needs_invite'}]);
    expect([missing.status, missing.json]).toEqual([200, {status: 'needs_invite'}]);
    expect(await db.boardAccessRequest.count()).toBe(0);
    expect(await db.notification.count({where: {kind: 'access_request'}})).toBe(0);
    expect((await bob.get(`/site-api/boards/${board}/access-request`)).json).toEqual((await bob.get('/site-api/boards/999999/access-request')).json);
  });

  it('a workspace member, or someone holding the board link, has a way in: the request is stored and admins told (SEC-1)', async () => {
    expect((await mia.post(`/site-api/boards/${board}/access-request`, {})).status).toBe(202);
    expect(await db.boardAccessRequest.count({where: {boardId: board, userId: ids.mia!}})).toBe(1);
    expect(await db.notification.count({where: {userId: ids.ann!, kind: 'access_request'}})).toBe(1);
    const link = await ann.post(`/site-api/boards/${board}/invite-link`, {role: 'member'});
    const token = String(link.json.url).split('/').pop()!;
    expect((await bob.post(`/site-api/boards/${board}/access-request`, {token: 'x'.repeat(40)})).json).toEqual({status: 'needs_invite'});
    expect(await db.boardAccessRequest.count({where: {userId: ids.bob!}})).toBe(0);
    expect((await bob.post(`/site-api/boards/${board}/access-request`, {token})).status).toBe(202);
    expect(await db.boardAccessRequest.count({where: {boardId: board, userId: ids.bob!}})).toBe(1);
    // A body that is not an object is refused, not repaired.
    expect((await bob.post(`/site-api/boards/${board}/access-request`, [])).status).toBe(422);
  });

  /* ---- API-6 ------------------------------------------------------------------------------------------------------ */

  it('POST /boards/:id/invite-link with a non-object body is 422 and the link is unchanged (API-6)', async () => {
    expect((await ann.post(`/site-api/boards/${board}/invite-link`, {role: 'viewer'})).status).toBe(201);
    const before = await db.board.findUniqueOrThrow({where: {id: board}, select: {inviteLinkHash: true, inviteLinkRole: true}});
    for (const body of [[], 'member', 123, null]) {
      expect((await ann.request('POST', `/site-api/boards/${board}/invite-link`, body)).status, JSON.stringify(body)).toBe(422);
    }
    expect(await db.board.findUniqueOrThrow({where: {id: board}, select: {inviteLinkHash: true, inviteLinkRole: true}})).toEqual(before);
  });

  /* ---- CODE-3: board settings move the rev ------------------------------------------------------------------------- */

  it('changing sharing or stale-days moves the board rev and writes an activity row (CODE-3)', async () => {
    const rev = async () => (await db.board.findUniqueOrThrow({where: {id: board}, select: {rev: true}})).rev;
    const activity = () => db.activity.count({where: {boardId: board, kind: 'board.updated'}});
    const [rev0, act0] = await Promise.all([rev(), activity()]);
    expect((await ann.request('PATCH', `/site-api/boards/${board}/sharing`, {memberInvites: 'members'})).status).toBe(200);
    const rev1 = await rev();
    expect(rev1).toBeGreaterThan(rev0);
    const put = await ann.request('PUT', `/site-api/boards/${board}/stale-days`, {staleDays: 7});
    expect(put.json).toEqual({staleDays: 7});
    expect(await rev()).toBeGreaterThan(rev1);
    expect(await activity()).toBe(act0 + 2);
  });

  /* ---- SEC-3: completion checks the stored file ------------------------------------------------------------------- */

  it('a chat file whose stored size differs from the announced one is refused, never counted (SEC-3)', async () => {
    const used = async () => (await db.workspace.findUniqueOrThrow({where: {id: wsA}, select: {storageUsedBytes: true}})).storageUsedBytes;
    const before = await used();
    const grant = await mia.post(`/site-api/conversations/${channel}/attachments`, {name: 'plan.pdf', contentType: 'application/pdf', size: 1000});
    expect(grant.status).toBe(201);
    stored = {size: 9_000_000, contentType: 'application/pdf'};
    const done = await mia.post(`/site-api/chat/attachments/${grant.json.attachmentId}/complete`, {});
    expect(done.status).toBe(409);
    expect(done.json.error).toBe('file_mismatch');
    expect(await db.attachment.count({where: {id: grant.json.attachmentId}})).toBe(0);
    expect(await used()).toBe(before);
    // The same size and type: counted as before.
    const ok = await mia.post(`/site-api/conversations/${channel}/attachments`, {name: 'plan.pdf', contentType: 'application/pdf', size: 1000});
    stored = {size: 1000, contentType: 'application/pdf'};
    expect((await mia.post(`/site-api/chat/attachments/${ok.json.attachmentId}/complete`, {})).status).toBe(200);
    expect(Number(await used())).toBe(Number(before) + 1000);
  });

  it('a board background whose stored type differs is refused and the board keeps its look (SEC-3)', async () => {
    const grant = await ann.post(`/site-api/boards/${board}/background/upload`, {name: 'bg.png', contentType: 'image/png', size: 2000});
    expect(grant.status).toBe(201);
    stored = {size: 2000, contentType: 'text/html'};
    const done = await ann.post(`/site-api/boards/${board}/background/${grant.json.uploadId}/complete`, {});
    expect(done.status).toBe(409);
    expect(await db.attachment.count({where: {id: grant.json.uploadId}})).toBe(0);
    expect((await db.board.findUniqueOrThrow({where: {id: board}, select: {bgFileId: true}})).bgFileId).toBeNull();
  });

  /* ---- PRIV-10: a deleted DM peer ------------------------------------------------------------------------------------ */

  it('after the other person deletes their account, the DM shows peer null (PRIV-10)', async () => {
    const dm = (await ann.post(`/site-api/workspaces/${wsA}/conversations`, {kind: 'dm', userIds: [ids.mia]})).json.conversation;
    expect(dm.peer).toEqual({id: ids.mia, name: 'mia'});
    expect((await mia.post('/site-api/auth/delete-account', {password: 'a long test passphrase', confirm: 'DELETE'})).status).toBe(200);
    const list = await ann.get(`/site-api/workspaces/${wsA}/conversations`);
    const row = (list.json.items as J[]).find(c => c.id === dm.id);
    expect(row).toMatchObject({kind: 'dm', peer: null, name: null});
    const one = await ann.get(`/site-api/conversations/${dm.id}`);
    expect(one.json.conversation).toMatchObject({peer: null, name: null});
  });
});
