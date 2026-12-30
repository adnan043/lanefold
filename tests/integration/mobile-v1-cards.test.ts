import {createHash} from 'node:crypto';

import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {setCacheModeForTests} from '../../src/platform/cache';
import {getDb} from '../../src/platform/db';
import {inRequestScope} from '../../src/platform/request-scope';
import {app} from '../../src/server/app';
import {type Browser, codeFrom, configureEnv, DATABASE_URL, db, mailGateOpen, ORIGIN, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Roadmap item 21: the token clients' API (`/site-api/mobile/v1/*`, the MCP server's) against a real Postgres, signed in
 * the way the MCP server signs in (an emailed code, `/site-api/auth/token/code` + `/code/verify`, bound to one install).
 * The journey an AI tool runs, then the refusals: the website's access rules, the demo admin, the rate limits.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;
const DEVICE = 'mcp-install-aaaaaaaaaaaaaaaa';
const V1 = '/site-api/mobile/v1';

/** An MCP install: no Origin, no cookies; its install id and app headers on every call. */
class Client {
  accessToken = '';
  constructor(readonly device = DEVICE, readonly ip = '198.51.100.21') {}

  async request(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers = new Headers({'cf-connecting-ip': this.ip, 'user-agent': 'lanefold-mcp/0.1.0', 'x-device-id': this.device, 'x-app-version': '0.1.0', 'x-app-platform': 'mcp', ...extra});
    if (this.accessToken && !('authorization' in extra)) headers.set('authorization', `Bearer ${this.accessToken}`);
    if (body !== undefined) headers.set('content-type', 'application/json');
    for (const [name, value] of Object.entries(extra)) if (value === '') headers.delete(name);
    const res = await inRequestScope(async () => {
      const pending: Promise<unknown>[] = [];
      const ctx = {waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {}, props: {}};
      const response = await app.request(`${ORIGIN}${path}`, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)}, {}, ctx as never);
      while (pending.length) await pending.shift();
      await getDb()?.$disconnect();
      return response;
    });
    const text = await res.text();
    const json = (text ? JSON.parse(text) : {}) as J;
    if (typeof json.accessToken === 'string') this.accessToken = json.accessToken;
    return {status: res.status, json, headers: res.headers, text};
  }

  get = (path: string, extra?: Record<string, string>) => this.request('GET', `${V1}${path}`, undefined, extra);
  post = (path: string, body: unknown = {}) => this.request('POST', `${V1}${path}`, body);
  patch = (path: string, body: unknown) => this.request('PATCH', `${V1}${path}`, body);

  /** `lanefold-mcp login`: the email, then the 6-digit code from it. */
  async login(email: string) {
    await mailGateOpen();
    expect((await this.request('POST', '/site-api/auth/token/code', {email})).status).toBe(200);
    const verified = await this.request('POST', '/site-api/auth/token/code/verify', {email, code: codeFrom(email)});
    expect(verified.status).toBe(200);
    return this;
  }
}

/** soft-limit.ts `dbLimited`'s subject for a person (a hash of the id, never the id). */
const subjectOf = (id: number) => createHash('sha256').update(`rl-user|${id}`).digest('hex');

describe.skipIf(!DATABASE_URL)('token clients API v1: the MCP server journey (integration, real Postgres)', () => {
  // Fake storage, as the import/export file tests: the platform's files API and the storage host, bytes kept in memory.
  const harnessFetch = globalThis.fetch;
  const bytes = new Map<string, Uint8Array>();
  const meta = new Map<string, {name: string; contentType: string; size: number}>();
  let seq = 0;
  beforeAll(() => {
    configureEnv();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const ok = (data: unknown, status = 200) => new Response(JSON.stringify({data}), {status, headers: {'content-type': 'application/json'}});
      const store = /^https:\/\/store\.example\/(file_[0-9a-z]+)/.exec(url);
      if (store && (init?.method ?? 'GET') === 'PUT') {
        // The bytes go to the storage with the grant's own headers only: never the client's bearer token.
        expect(new Headers(init?.headers).has('authorization')).toBe(false);
        bytes.set(store[1]!, new Uint8Array(await new Response(init!.body as BodyInit).arrayBuffer()));
        return new Response(null, {status: 200});
      }
      const hit = /\/api\/site\/v1\/files(\/.*)?$/.exec(url.split('?')[0]!);
      if (!hit) return harnessFetch(input, init);
      const path = hit[1] ?? '';
      if (path === '/uploads') {
        const body = JSON.parse(String(init?.body)) as {name: string; contentType: string; size: number};
        const id = `file_${String(++seq).padStart(26, '0')}`;
        meta.set(id, body);
        return ok({file: {id, ...body, visibility: 'private', status: 'pending'}, upload: {method: 'PUT', url: `https://store.example/${id}`, headers: {'content-type': body.contentType}, expiresAt: ''}}, 201);
      }
      const done = /^\/(file_[0-9a-z]+)\/complete$/.exec(path);
      if (done) return ok({file: {id: done[1], ...meta.get(done[1]!)!, size: bytes.get(done[1]!)?.length ?? 0, status: 'ready'}});
      if (/\/delete$/.test(path)) return ok({deleted: true});
      return new Response('{}', {status: 404});
    }) as typeof fetch;
  });
  afterAll(async () => {
    globalThis.fetch = harnessFetch;
    await db.$disconnect();
  });

  let ann: Browser;
  let annId: number;
  let melId: number;
  let wsA: number;
  let product: number;
  let roadmap: number;
  let secret: number;
  const email = (name: string) => `${name}@example.test`;

  beforeEach(async () => {
    await resetDatabase();
    setCacheModeForTests('memory');
    ann = await signedIn(app, email('ann'), undefined, '203.0.113.121');
    for (const [name, ip] of [['mel', '203.0.113.122'], ['vic', '203.0.113.123'], ['out', '203.0.113.124'], ['demo', '203.0.113.125']] as const) {
      await signedIn(app, email(name), undefined, ip);
    }
    const [a, m, v, o, d] = await Promise.all(['ann', 'mel', 'vic', 'out', 'demo'].map(n => userId(email(n))));
    annId = a!;
    melId = m!;
    await db.user.update({where: {id: annId}, data: {name: 'Ann Lee'}});
    await db.user.update({where: {id: melId}, data: {name: 'Mel Lane'}});
    wsA = (
      await db.workspace.create({
        data: {
          name: 'Alpha', slug: 'alpha', plan: 'team', createdBy: annId, memberCount: 4,
          members: {create: [{userId: annId, role: 'owner'}, {userId: melId, role: 'member'}, {userId: v!, role: 'viewer'}, {userId: d!, role: 'member'}]},
        },
        select: {id: true},
      })
    ).id;
    await db.workspace.create({data: {name: 'Other', slug: 'other', plan: 'team', createdBy: o!, memberCount: 1, members: {create: [{userId: o!, role: 'owner'}]}}});
    const board = async (name: string, lanes: string[], visibility = 'workspace') => {
      const res = await ann.post(`/site-api/workspaces/${wsA}/boards`, {name, visibility, lanes});
      expect(res.status).toBe(201);
      return res.json.board.id as number;
    };
    product = await board('Product', ['To do', 'Doing', 'Done']);
    roadmap = await board('Roadmap', ['Later']);
    secret = await board('Secret', ['Hidden'], 'private');
    for (const [name, colorHex] of [['Bug', '#E5484D'], ['Urgent', '#F76B15']]) {
      expect((await ann.post(`/site-api/boards/${product}/labels`, {name, colorHex})).status).toBe(201);
    }
    const role = await db.role.upsert({
      where: {slug: 'demo-read-only'},
      create: {slug: 'demo-read-only', name: 'Demo (read-only)', description: 'The store preview demo admin.'},
      update: {},
      select: {id: true},
    });
    await db.userRole.create({data: {userId: d!, roleId: role.id}});
  });

  it('logs in with a code, then makes, changes, moves, comments, ticks, attaches, reads and archives a card', async () => {
    const ai = await new Client().login(email('ann'));

    // list_workspaces, list_boards
    const workspaces = await ai.get('/workspaces');
    expect(workspaces.status).toBe(200);
    expect(workspaces.json.items).toEqual([{id: wsA, name: 'Alpha', role: 'owner', plan: 'team'}]);
    const boards = await ai.get(`/workspaces/${wsA}/boards`);
    expect(boards.json.items.map((b: J) => b.name)).toEqual(['Secret', 'Roadmap', 'Product']);
    const page = await ai.get(`/workspaces/${wsA}/boards?limit=2`);
    expect(page.json.items).toHaveLength(2);
    expect((await ai.get(`/workspaces/${wsA}/boards?after=${page.json.next}`)).json.items.map((b: J) => b.name)).toEqual(['Product']);

    // create_card: the list, labels and members by NAME (no case, outer spaces ignored)
    const made = await ai.post(`/boards/${product}/cards`, {
      list: ' to do ', title: 'Fix the login page', description: 'Steps to reproduce', priority: 'high', dueDate: '2027-01-15', labels: ['bug'], members: ['mel lane'],
    });
    expect(made.status).toBe(201);
    const card = made.json.card;
    expect(card).toMatchObject({
      title: 'Fix the login page', description: 'Steps to reproduce', priority: 'high', dueDate: '2027-01-15', done: false,
      board: {id: product, name: 'Product'}, list: {name: 'To do'}, labels: [{name: 'Bug'}], members: [{id: melId, name: 'Mel Lane'}],
    });

    // update_card: labels and members by name, added and taken off
    const updated = await ai.patch(`/cards/${card.id}`, {title: 'Fix the login page now', addLabels: ['Urgent'], removeLabels: ['Bug'], addMembers: ['Ann Lee'], removeMembers: ['Mel Lane']});
    expect(updated.status).toBe(200);
    expect(updated.json.card).toMatchObject({title: 'Fix the login page now', labels: [{name: 'Urgent'}], members: [{id: annId, name: 'Ann Lee'}]});

    // search_cards with the app's operators
    const found = await ai.get(`/workspaces/${wsA}/search?q=${encodeURIComponent('label:urgent login')}`);
    expect(found.status).toBe(200);
    expect(found.json.items.map((x: J) => x.id)).toEqual([card.id]);
    expect(found.json.items[0]).toMatchObject({board: {id: product, name: 'Product'}, list: 'To do', labels: ['Urgent']});

    // move_card: another list (top), then another board's list (by names)
    const other = (await ai.post(`/boards/${product}/cards`, {list: 'Doing', title: 'Already doing'})).json.card;
    const moved = await ai.post(`/cards/${card.id}/move`, {list: 'Doing', position: 'top'});
    expect(moved.status).toBe(200);
    expect(moved.json.card).toEqual({id: card.id, board: {id: product, name: 'Product'}, list: {id: other.list.id, name: 'Doing'}});
    const shown = await ai.get(`/boards/${product}`);
    expect(shown.json.lists.find((l: J) => l.name === 'Doing').cards.map((x: J) => x.id)).toEqual([card.id, other.id]);
    const { json: {rev: roadmapRev} } = await ann.get(`/site-api/boards/${roadmap}/rev`);
    const away = await ai.post(`/cards/${card.id}/move`, {board: 'roadmap', list: 'later'});
    expect(away.status).toBe(200);
    expect(away.json.card).toMatchObject({board: {id: roadmap, name: 'Roadmap'}, list: {name: 'Later'}});

    // add_comment, add_checklist, set_checklist_item
    const comment = await ai.post(`/cards/${card.id}/comments`, {text: 'On it', clientId: 'mcp-1'});
    expect(comment.status).toBe(201);
    expect(comment.json.comment).toMatchObject({text: 'On it', author: 'Ann Lee'});
    expect((await ai.post(`/cards/${card.id}/comments`, {text: 'On it', clientId: 'mcp-1'})).json.repeated).toBe(true);
    const checklist = await ai.post(`/cards/${card.id}/checklists`, {title: 'Steps', items: ['Reproduce', 'Fix', 'Test']});
    expect(checklist.status).toBe(201);
    expect(checklist.json.checklist.items.map((i: J) => i.text)).toEqual(['Reproduce', 'Fix', 'Test']);
    const tick = await ai.patch(`/checklist-items/${checklist.json.checklist.items[0].id}`, {done: true});
    expect(tick.status).toBe(200);
    expect(tick.json.card.checklist).toEqual({done: 1, total: 3});

    // attach_file: grant, PUT straight to the storage, complete
    const content = new TextEncoder().encode('login fails after 3 tries');
    const grant = await ai.post(`/cards/${card.id}/attachments`, {name: 'notes.txt', contentType: 'text/plain', size: content.length});
    expect(grant.status).toBe(201);
    expect(grant.json.upload).toMatchObject({method: 'PUT', url: expect.stringMatching(/^https:\/\/store\.example\//)});
    expect((await fetch(grant.json.upload.url, {method: 'PUT', headers: grant.json.upload.headers, body: content})).status).toBe(200);
    const completed = await ai.post(`/attachments/${grant.json.attachmentId}/complete`);
    expect(completed.status).toBe(200);
    expect(completed.json.attachment).toMatchObject({name: 'notes.txt', contentType: 'text/plain', size: content.length});

    // add_sub_card, link_cards
    const sub = await ai.post(`/cards/${card.id}/sub-cards`, {title: 'Write the test'});
    expect(sub.status).toBe(201);
    expect(sub.json.subCard).toMatchObject({title: 'Write the test', list: 'Later', done: false});
    const link = await ai.post(`/cards/${card.id}/links`, {cardId: other.id, kind: 'relates'});
    expect(link.status).toBe(201);
    expect(link.json.link.card).toMatchObject({id: other.id, title: 'Already doing', board: 'Product', list: 'Doing'});

    // get_card: all of it back, names only
    const read = await ai.get(`/cards/${card.id}`);
    expect(read.status).toBe(200);
    expect(read.json.card).toMatchObject({
      id: card.id, title: 'Fix the login page now', description: 'Steps to reproduce', board: {id: roadmap, name: 'Roadmap'}, list: {name: 'Later'},
      dueDate: '2027-01-15', priority: 'high', done: false,
      // Labels belong to a board: the move kept those with a namesake on Roadmap (none).
      labels: [], members: [{id: annId, name: 'Ann Lee'}],
      checklists: [{title: 'Steps', items: [{text: 'Reproduce', done: true}, {text: 'Fix', done: false}, {text: 'Test', done: false}]}],
      comments: [{text: 'On it', author: 'Ann Lee'}],
      attachments: [{name: 'notes.txt', kind: 'file', contentType: 'text/plain', size: content.length}],
      subCards: [{title: 'Write the test', list: 'Later', done: false}],
      links: [{kind: 'relates', card: {id: other.id, title: 'Already doing'}}],
      canWrite: true,
    });
    expect(read.text).not.toMatch(/@example\.test/);

    // set_card_done, archive_card
    expect((await ai.post(`/cards/${card.id}/done`, {done: true})).json.card).toEqual({id: card.id, title: 'Fix the login page now', done: true});
    const archived = await ai.post(`/cards/${card.id}/archive`);
    expect(archived.status).toBe(200);
    expect((await ai.get(`/cards/${card.id}`)).json.card.archived).toBe(true);

    // The same writes as the website: activity rows, and the boards' change feeds see the card.
    const kinds = new Set((await db.activity.findMany({where: {cardId: card.id}, select: {kind: true}})).map(a => a.kind));
    for (const kind of ['card.created', 'card.updated', 'card.label_added', 'card.label_removed', 'card.member_added', 'card.member_removed', 'card.moved', 'comment.created', 'checklist.created', 'checklist.item_added', 'checklist.item_updated', 'attachment.added', 'card.subcard_added', 'card.link_added', 'card.archived']) {
      expect(kinds, kind).toContain(kind);
    }
    const delta = await ann.get(`/site-api/boards/${roadmap}/changes?since=${roadmapRev}`);
    expect(delta.status).toBe(200);
    expect(delta.json.cards.map((x: J) => x.id)).toContain(card.id);
    expect(await db.comment.count({where: {cardId: card.id}})).toBe(1);
  });

  it('answers names it cannot match with the choices, never one the person cannot see', async () => {
    const ai = await new Client().login(email('mel'));
    const unknown = await ai.post(`/boards/${product}/cards`, {list: 'Backlog', title: 'Nope'});
    expect(unknown.status).toBe(422);
    expect(unknown.json).toMatchObject({error: 'invalid_input', fieldCodes: {list: 'unknown'}});
    expect(unknown.json.choices.map((x: J) => x.name)).toEqual(['To do', 'Doing', 'Done']);
    await ann.post(`/site-api/boards/${product}/lanes`, {name: 'doing'});
    const twice = await ai.post(`/boards/${product}/cards`, {list: 'Doing', title: 'Nope'});
    expect(twice.status).toBe(422);
    expect(twice.json.fieldCodes).toEqual({list: 'ambiguous'});
    expect(twice.json.choices).toHaveLength(2);
    // A board by name: only the boards Mel can see (not the private one she has no seat on).
    const card = (await ai.post(`/boards/${product}/cards`, {list: 'To do', title: 'Mine'})).json.card;
    const wrongBoard = await ai.post(`/cards/${card.id}/move`, {board: 'Secret', list: 'Hidden'});
    expect(wrongBoard.status).toBe(422);
    expect(wrongBoard.json.choices.map((x: J) => x.name).sort()).toEqual(['Product', 'Roadmap']);
    // A person who can't be assigned on this board is not a choice; nothing was written for the refused card.
    const nobody = await ai.patch(`/cards/${card.id}`, {addMembers: ['Out Sider']});
    expect(nobody.status).toBe(422);
    expect(JSON.stringify(nobody.json)).not.toMatch(/@/);
    expect(await db.card.count({where: {title: 'Nope'}})).toBe(0);
  });

  it("refuses what the website refuses: another workspace 404, a viewer's write 403, a private board without a seat 404", async () => {
    const card = (await (await new Client().login(email('ann'))).post(`/boards/${product}/cards`, {list: 'To do', title: 'Shared'})).json.card;
    const hidden = (await (await new Client('mcp-install-hhhhhhhhhhhhhhhh').login(email('ann'))).post(`/boards/${secret}/cards`, {list: 'Hidden', title: 'Hidden'})).json.card;

    const out = await new Client('mcp-install-oooooooooooooooo', '198.51.100.31').login(email('out'));
    expect((await out.get(`/cards/${card.id}`)).status).toBe(404);
    expect((await out.get(`/boards/${product}`)).status).toBe(404);
    expect((await out.get(`/workspaces/${wsA}/boards`)).status).toBe(404);
    expect((await out.post(`/boards/${product}/cards`, {list: 'To do', title: 'x'})).status).toBe(404);
    expect((await out.patch(`/cards/${card.id}`, {title: 'x'})).status).toBe(404);
    expect((await out.post(`/cards/${card.id}/comments`, {text: 'x'})).status).toBe(404);
    expect((await out.get(`/workspaces/${wsA}/search?q=Shared`)).status).toBe(404);

    const vic = await new Client('mcp-install-vvvvvvvvvvvvvvvv', '198.51.100.32').login(email('vic'));
    expect((await vic.get(`/cards/${card.id}`)).status).toBe(200);
    for (const res of [
      await vic.patch(`/cards/${card.id}`, {title: 'x'}),
      await vic.post(`/boards/${product}/cards`, {list: 'To do', title: 'x'}),
      await vic.post(`/cards/${card.id}/comments`, {text: 'x'}),
      await vic.post(`/cards/${card.id}/move`, {list: 'Done'}),
      await vic.post(`/cards/${card.id}/archive`),
      await vic.post(`/cards/${card.id}/attachments`, {name: 'a.txt', contentType: 'text/plain', size: 3}),
    ]) {
      expect(res.status).toBe(403);
    }

    const mel = await new Client('mcp-install-mmmmmmmmmmmmmmmm', '198.51.100.33').login(email('mel'));
    expect((await mel.get(`/boards/${secret}`)).status).toBe(404);
    expect((await mel.get(`/cards/${hidden.id}`)).status).toBe(404);
    expect((await mel.post(`/boards/${secret}/cards`, {list: 'Hidden', title: 'x'})).status).toBe(404);
    expect((await mel.post(`/cards/${card.id}/move`, {board: secret, list: 'Hidden'})).status).toBe(404);
    expect((await mel.post(`/cards/${card.id}/links`, {cardId: hidden.id})).status).toBe(404);
    expect(await db.card.count({where: {title: 'x'}})).toBe(0);
  });

  it('signed out or another install: 401; the demo admin reads but never writes; rate limits answer 429', async () => {
    expect((await new Client().get('/workspaces')).status).toBe(401);
    const ai = await new Client().login(email('ann'));
    expect((await ai.get('/workspaces')).status).toBe(200);
    expect((await ai.get('/workspaces', {'x-device-id': 'mcp-install-zzzzzzzzzzzzzzzz'})).status).toBe(401);
    expect((await ai.get('/workspaces', {'x-device-id': ''})).status).toBe(401);
    expect((await ai.get('/workspaces', {authorization: 'Bearer nonsense'})).status).toBe(401);

    const demo = await new Client('mcp-install-dddddddddddddddd', '198.51.100.34').login(email('demo'));
    expect((await demo.get(`/boards/${product}`)).status).toBe(200);
    const refused = await demo.post(`/boards/${product}/cards`, {list: 'To do', title: 'Demo card'});
    expect(refused.status).toBe(403);
    expect(refused.json.error).toBe('forbidden');
    expect(await db.card.count({where: {title: 'Demo card'}})).toBe(0);

    // 120 reads and 60 writes a minute per person (counted in login_attempts, kind rl:api-*).
    const subject = subjectOf(annId);
    await db.loginAttempt.createMany({data: Array.from({length: 120}, () => ({kind: 'rl:api-read', ipHash: subject, succeeded: true}))});
    const tooMany = await ai.get('/workspaces');
    expect(tooMany.status).toBe(429);
    expect(tooMany.json.error).toBe('rate_limited');
    expect(tooMany.headers.get('retry-after')).toBe('60');
    await db.loginAttempt.createMany({data: Array.from({length: 60}, () => ({kind: 'rl:api-write', ipHash: subject, succeeded: true}))});
    const writes = await ai.post(`/boards/${product}/cards`, {list: 'To do', title: 'One too many'});
    expect(writes.status).toBe(429);
    expect(await db.card.count({where: {title: 'One too many'}})).toBe(0);
  });
});
