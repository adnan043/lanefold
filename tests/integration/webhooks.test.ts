import {createHmac} from 'node:crypto';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {setCacheModeForTests} from '../../src/platform/cache';
import {app} from '../../src/server/app';
// Registers the job handlers, as the site's entry does (src/pages/site-api/[...path].ts): locally a sent job runs at once.
import '../../src/server/background';
import {WRITES_PER_HOUR} from '../../src/server/routes/webhooks';
import {deliverRound, LOG_SIZE, queueWebhookEvents, sweepWebhooks} from '../../src/server/webhooks/deliver';
import {DISABLE_AFTER, MAX_ATTEMPTS} from '../../src/server/webhooks/policy';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

type J = Record<string, any>;

/**
 * Roadmap item 12, outgoing webhooks (docs/product/features/webhooks.md), against a real Postgres with `fetch` stubbed:
 * no request ever leaves the machine. Who may manage them; the plan; the cap; which card changes send which events (a
 * bulk move of 3 cards is 3 events), filtered by event and board; the payload (no email, no description text); the
 * signature with the secret shown once (and not after a rotate); redirects, timeouts, 5xx and 4xx; auto-disable with a
 * notice; the delivery log and its cleanup.
 */

const RECEIVER = 'https://hooks.example.com';
type Hit = {url: string; method: string; headers: Headers; body: string; redirect: RequestRedirect | undefined; signal: AbortSignal | null | undefined};
const hits: Hit[] = [];
/** What the stub receiver answers next (default 200). A function may throw to stand for a network error or a timeout. */
let reply: (hit: Hit) => Response = () => new Response('ok', {status: 200});

const harnessFetch = globalThis.fetch;
const stubFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith(`${RECEIVER}/`)) {
    const hit: Hit = {
      url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: String(init?.body ?? ''),
      redirect: init?.redirect,
      signal: init?.signal,
    };
    hits.push(hit);
    return reply(hit);
  }
  // The harness answers the fake platform; anything else would be a real outgoing request: refuse it.
  if (url.startsWith('https://platform.example.test')) return harnessFetch(input, init);
  throw new Error(`unexpected outgoing request in a test: ${url}`);
};

const sign = (secret: string, ts: string, body: string) => 'v1=' + createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
const verifies = (hit: Hit, secret: string) =>
  hit.headers.get('lanefold-webhook-signature') === sign(secret, hit.headers.get('lanefold-webhook-timestamp') ?? '', hit.body);
const bodies = () => hits.map(h => JSON.parse(h.body) as J);

describe.skipIf(!DATABASE_URL)('outgoing webhooks (integration, real Postgres)', () => {
  let ann: Browser; // owner of Alpha
  let ada: Browser; // admin of Alpha
  let meg: Browser; // member of Alpha
  let vic: Browser; // viewer of Alpha
  let bob: Browser; // owner of Beta
  let annId: number;
  let adaId: number;
  let megId: number;
  let vicId: number;
  let bobId: number;
  let wsA: number;
  let wsB: number;
  let boardA: number;
  let laneA: number;
  let laneA2: number;
  let n = 0;

  beforeAll(() => {
    configureEnv();
    globalThis.fetch = stubFetch;
  });
  afterAll(async () => {
    globalThis.fetch = harnessFetch;
    await db.$disconnect();
  });
  afterEach(() => {
    reply = () => new Response('ok', {status: 200});
  });
  beforeEach(async () => {
    await resetDatabase();
    setCacheModeForTests('memory');
    hits.length = 0;
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.91');
    ada = await signedIn(app, 'ada@example.test', undefined, '203.0.113.92');
    meg = await signedIn(app, 'meg@example.test', undefined, '203.0.113.93');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.94');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.95');
    [annId, adaId, megId, vicId, bobId] = await Promise.all(['ann', 'ada', 'meg', 'vic', 'bob'].map(u => userId(`${u}@example.test`)));
    ({ws: wsA, board: boardA, lane: laneA} = await workspace('alpha', 'pro', [
      {userId: annId, role: 'owner'},
      {userId: adaId, role: 'admin'},
      {userId: megId, role: 'member'},
      {userId: vicId, role: 'viewer'},
    ]));
    laneA2 = (await db.lane.create({data: {boardId: boardA, workspaceId: wsA, name: 'Doing', position: 'b0'}, select: {id: true}})).id;
    ({ws: wsB} = await workspace('beta', 'pro', [{userId: bobId, role: 'owner'}]));
    n = 0;
  });

  async function workspace(slug: string, plan: string, members: {userId: number; role: string}[]) {
    const ws = await db.workspace.create({
      data: {name: slug, slug, plan, createdBy: members[0]!.userId, memberCount: members.length, members: {create: members}},
      select: {id: true},
    });
    const board = await db.board.create({data: {workspaceId: ws.id, name: `${slug} board`, createdBy: members[0]!.userId}, select: {id: true}});
    const lane = await db.lane.create({data: {boardId: board.id, workspaceId: ws.id, name: `${slug} list`, position: 'a0'}, select: {id: true}});
    return {ws: ws.id, board: board.id, lane: lane.id};
  }

  async function card(title: string, lane = laneA, board = boardA, ws = wsA) {
    return (await db.card.create({
      data: {workspaceId: ws, boardId: board, laneId: lane, title, position: `a${String(n++).padStart(4, '0')}`, descriptionMd: 'TOPSECRET-OLD'},
      select: {id: true},
    })).id;
  }

  const base = (ws = wsA) => `/site-api/workspaces/${ws}/webhooks`;
  async function create(who: Browser, body: J = {}, ws = wsA) {
    return who.post(base(ws), {url: `${RECEIVER}/in`, events: ['card.created', 'card.updated', 'card.moved', 'card.completed', 'card.reopened', 'card.archived', 'comment.created'], ...body});
  }
  /** Creates one endpoint and returns its id and the secret shown once. */
  async function hook(body: J = {}): Promise<{id: number; secret: string}> {
    const res = await create(ann, body);
    expect(res.status).toBe(201);
    return {id: res.json.endpoint.id, secret: res.json.secret};
  }

  async function makeDemo(): Promise<Browser> {
    const demo = await signedIn(app, 'demo@example.test', undefined, '203.0.113.96');
    const demoId = await userId('demo@example.test');
    const role = await db.role.upsert({
      where: {slug: 'demo-read-only'},
      create: {slug: 'demo-read-only', name: 'Demo (read-only)', description: 'The store preview demo admin.'},
      update: {},
      select: {id: true},
    });
    await db.userRole.create({data: {userId: demoId, roleId: role.id}});
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: demoId, role: 'admin'}});
    return demo;
  }

  it('owners and admins manage webhooks; members and viewers get 403, other workspaces 404, signed out 401', async () => {
    const made = await create(ann, {description: 'CRM sync'});
    expect(made.status).toBe(201);
    expect(made.json.secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    expect(made.json.endpoint).toMatchObject({url: `${RECEIVER}/in`, description: 'CRM sync', boardId: null, enabled: true, failureCount: 0});
    const id = made.json.endpoint.id;

    const list = await ada.get(base());
    expect(list.status).toBe(200);
    expect(list.json.available).toBe(true);
    expect(list.json.max).toBe(5);
    expect(list.json.endpoints).toHaveLength(1);
    expect(JSON.stringify(list.json)).not.toMatch(/whsec_|secretSalt|secret_salt/);
    expect(list.json.boards.map((b: J) => b.id)).toContain(boardA);

    const patched = await ada.request('PATCH', `${base()}/${id}`, {description: 'Renamed', events: ['card.moved'], boardId: boardA});
    expect(patched.status).toBe(200);
    expect(patched.json.endpoint).toMatchObject({description: 'Renamed', events: ['card.moved'], boardId: boardA, boardName: 'alpha board'});

    for (const who of [meg, vic]) {
      expect((await who.get(base())).status).toBe(403);
      expect((await create(who)).status).toBe(403);
      expect((await who.request('PATCH', `${base()}/${id}`, {description: 'x'})).status).toBe(403);
      expect((await who.delete(`${base()}/${id}`)).status).toBe(403);
      expect((await who.post(`${base()}/${id}/rotate`)).status).toBe(403);
      expect((await who.post(`${base()}/${id}/test`)).status).toBe(403);
      expect((await who.get(`${base()}/${id}/deliveries`)).status).toBe(403);
    }
    // Bob: not a member of Alpha (404), and Alpha's endpoint id through his own workspace is no such webhook (404).
    expect((await bob.get(base())).status).toBe(404);
    expect((await create(bob)).status).toBe(404);
    expect((await bob.request('PATCH', `${base(wsB)}/${id}`, {description: 'x'})).status).toBe(404);
    expect((await bob.delete(`${base(wsB)}/${id}`)).status).toBe(404);
    expect((await bob.post(`${base(wsB)}/${id}/rotate`)).status).toBe(404);
    expect((await bob.post(`${base(wsB)}/${id}/test`)).status).toBe(404);
    expect((await bob.get(`${base(wsB)}/${id}/deliveries`)).status).toBe(404);
    // A board of another workspace cannot be chosen.
    const bobBoard = (await db.board.findFirst({where: {workspaceId: wsB}, select: {id: true}}))!.id;
    expect((await ann.request('PATCH', `${base()}/${id}`, {boardId: bobBoard})).status).toBe(404);

    const out = new Browser(app, '203.0.113.99');
    expect((await out.get(base())).status).toBe(401);
    expect((await out.post(base(), {url: `${RECEIVER}/x`, events: ['card.moved']})).status).toBe(401);

    expect((await ann.delete(`${base()}/${id}`)).status).toBe(200);
    expect(await db.webhookEndpoint.count()).toBe(0);
    // Audited, never with the address (it may carry the receiver's own secret).
    const audits = await db.auditEvent.findMany({where: {action: {startsWith: 'webhook.'}}, select: {action: true, meta: true}, orderBy: {id: 'asc'}});
    expect(audits.map(a => a.action)).toEqual(['webhook.created', 'webhook.updated', 'webhook.deleted']);
    expect(JSON.stringify(audits)).not.toContain('hooks.example.test');
  });

  it('validates the address and the events on the server', async () => {
    for (const url of ['http://hooks.example.test/x', 'https://127.0.0.1/x', 'https://localhost/x', 'https://hooks.example.com:8443/x', 'https://u:p@hooks.example.test/', 'https://db.internal/']) {
      const res = await create(ann, {url});
      expect(res.status, url).toBe(422);
      expect(res.json.fieldCodes?.url).toMatch(/^webhook_url_/);
    }
    expect((await create(ann, {events: []})).status).toBe(422);
    expect((await create(ann, {events: ['card.deleted']})).status).toBe(422);
    expect((await create(ann, {description: 'x'.repeat(201)})).status).toBe(422);
    expect(await db.webhookEndpoint.count()).toBe(0);
  });

  it('refuses the read-only demo admin on every write (D11); reading still works', async () => {
    const {id} = await hook();
    const demo = await makeDemo();
    expect((await demo.get(base())).status).toBe(200);
    expect((await create(demo)).status).toBe(403);
    expect((await demo.request('PATCH', `${base()}/${id}`, {description: 'x'})).status).toBe(403);
    expect((await demo.delete(`${base()}/${id}`)).status).toBe(403);
    expect((await demo.post(`${base()}/${id}/rotate`)).status).toBe(403);
    expect((await demo.post(`${base()}/${id}/test`)).status).toBe(403);
    const delivery = await db.webhookDelivery.create({
      data: {endpointId: id, workspaceId: wsA, eventId: 'evt_demoaaaaaaaaaaaaaaaaaaaa', eventType: 'card.created', event: {}, status: 'failed'},
      select: {id: true},
    });
    expect((await demo.post(`${base()}/${id}/deliveries/${delivery.id}/redeliver`)).status).toBe(403);
    expect(await db.webhookEndpoint.count()).toBe(1);
    expect(hits).toHaveLength(0);
  });

  it('Free plan: locked (available false, writes 403), and changes are not queued; with Pro they are', async () => {
    const {id} = await hook();
    await db.workspace.update({where: {id: wsA}, data: {plan: 'free'}});
    const list = await ann.get(base());
    expect(list.status).toBe(200);
    expect(list.json.available).toBe(false);
    expect(list.json.endpoints).toHaveLength(1); // still listed, so it can be deleted
    const locked = await create(ann);
    expect(locked.status).toBe(403);
    expect(locked.json.error).toBe('plan_feature');
    expect((await ann.post(`${base()}/${id}/test`)).status).toBe(403);
    const cardId = await card('Free card');
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 'Changed on free'});
    expect(await db.webhookDelivery.count()).toBe(0);
    expect(hits).toHaveLength(0);

    await db.workspace.update({where: {id: wsA}, data: {plan: 'pro'}});
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 'Changed on pro'});
    expect(hits).toHaveLength(1);
    expect((await ann.delete(`${base()}/${id}`)).status).toBe(200);
  });

  it('at most 5 webhooks per workspace', async () => {
    for (let i = 0; i < 5; i++) expect((await create(ann, {url: `${RECEIVER}/n${i}`})).status).toBe(201);
    const sixth = await create(ann, {url: `${RECEIVER}/n6`});
    expect(sixth.status).toBe(409);
    expect(await db.webhookEndpoint.count({where: {workspaceId: wsA}})).toBe(5);
    // Another workspace has its own five.
    expect((await create(bob, {}, wsB)).status).toBe(201);
  });

  it('sends one event per card change: create, update, move, bulk move of 3 (3 events), complete, reopen, archive, comment', async () => {
    const {secret} = await hook();
    const made = await ann.post(`/site-api/lanes/${laneA}/cards`, {title: 'Webhook card'});
    expect(made.status).toBe(201);
    const cardId = made.json.items[0].id;
    expect(bodies().map(b => b.type)).toEqual(['card.created']);

    hits.length = 0;
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 'Renamed'});
    expect(bodies()).toHaveLength(1);
    expect(bodies()[0]).toMatchObject({type: 'card.updated', changes: ['title'], descriptionChanged: false, card: {id: cardId, title: 'Renamed'}});

    hits.length = 0;
    expect((await ann.post(`/site-api/cards/${cardId}/move`, {laneId: laneA2})).status).toBe(200);
    expect(bodies()).toEqual([expect.objectContaining({type: 'card.moved', from: {listId: laneA}, to: {listId: laneA2}})]);

    hits.length = 0;
    const three = [await card('b1'), await card('b2'), await card('b3')];
    const bulk = await ann.post(`/site-api/boards/${boardA}/cards/bulk`, {action: 'move', cardIds: three, laneId: laneA2});
    expect(bulk.status).toBe(200);
    expect(bodies().map(b => b.type)).toEqual(['card.moved', 'card.moved', 'card.moved']);
    expect(bodies().map(b => b.card.id).sort()).toEqual([...three].sort());
    expect(new Set(bodies().map(b => b.id)).size).toBe(3);

    hits.length = 0;
    await ann.request('PATCH', `/site-api/cards/${cardId}/details`, {completed: true});
    await ann.request('PATCH', `/site-api/cards/${cardId}/details`, {completed: false});
    expect(bodies().map(b => b.type)).toEqual(['card.completed', 'card.reopened']);

    hits.length = 0;
    expect((await ann.post(`/site-api/cards/${cardId}/comments`, {body: 'A private comment text'})).status).toBe(201);
    expect(bodies()).toHaveLength(1);
    expect(bodies()[0]).toMatchObject({type: 'comment.created', comment: {id: expect.any(Number)}});
    expect(hits[0]!.body).not.toContain('A private comment text');

    hits.length = 0;
    expect((await ann.post(`/site-api/cards/${cardId}/archive`)).status).toBe(200);
    expect(bodies().map(b => b.type)).toEqual(['card.archived']);
    expect(bodies()[0]!.card.archived).toBe(true);

    // Every request was signed with the secret shown at create.
    expect(hits.every(h => verifies(h, secret))).toBe(true);
    // One delivery row per event, all delivered.
    const rows = await db.webhookDelivery.findMany({select: {status: true, attempts: true}});
    expect(rows.length).toBe(10);
    expect(rows.every(r => r.status === 'delivered' && r.attempts === 1)).toBe(true);
  });

  it("the list menu's Move all cards and Archive all cards, and bulk archive, send exactly one event per card", async () => {
    await hook({events: ['card.moved', 'card.archived']});
    const moving = [await card('l1'), await card('l2'), await card('l3')];
    const res = await ann.post(`/site-api/lanes/${laneA}/move-cards`, {toLaneId: laneA2});
    expect(res.status).toBe(200);
    expect(bodies().map(b => b.type)).toEqual(['card.moved', 'card.moved', 'card.moved']);
    expect(bodies().map(b => b.card.id).sort()).toEqual([...moving].sort());
    expect(bodies().every(b => b.from.listId === laneA && b.to.listId === laneA2)).toBe(true);

    hits.length = 0;
    const archived = await ann.post(`/site-api/lanes/${laneA2}/archive-cards`);
    expect(archived.status).toBe(200);
    expect(archived.json.archived).toBe(3);
    expect(bodies().map(b => b.type)).toEqual(['card.archived', 'card.archived', 'card.archived']);
    expect(bodies().map(b => b.card.id).sort()).toEqual([...moving].sort());
    // Cards archived earlier in that list are not reported again.
    hits.length = 0;
    const more = [await card('l4', laneA2), await card('l5', laneA2)];
    await ann.post(`/site-api/lanes/${laneA2}/archive-cards`);
    expect(bodies().map(b => b.card.id).sort()).toEqual([...more].sort());

    hits.length = 0;
    const two = [await card('k1'), await card('k2')];
    expect((await ann.post(`/site-api/boards/${boardA}/cards/bulk`, {action: 'archive', cardIds: two})).status).toBe(200);
    expect(bodies().map(b => b.type)).toEqual(['card.archived', 'card.archived']);
    // Every delivery is its own event: no event was queued twice.
    const rows = await db.webhookDelivery.findMany({select: {eventId: true}});
    expect(new Set(rows.map(r => r.eventId)).size).toBe(rows.length);
    expect(rows).toHaveLength(10);
  });

  it('filters by event type and by board', async () => {
    const other = await db.board.create({data: {workspaceId: wsA, name: 'Other', createdBy: annId}, select: {id: true}});
    const otherLane = (await db.lane.create({data: {boardId: other.id, workspaceId: wsA, name: 'L', position: 'a0'}, select: {id: true}})).id;
    await hook({url: `${RECEIVER}/moves`, events: ['card.moved']});
    await hook({url: `${RECEIVER}/alpha-created`, events: ['card.created'], boardId: boardA});

    await ann.post(`/site-api/lanes/${otherLane}/cards`, {title: 'On the other board'});
    expect(hits).toHaveLength(0); // created on another board; the mover does not want card.created
    await ann.post(`/site-api/lanes/${laneA}/cards`, {title: 'On alpha'});
    expect(hits.map(h => h.url)).toEqual([`${RECEIVER}/alpha-created`]);

    hits.length = 0;
    const c1 = await card('m1', otherLane, other.id);
    await ann.post(`/site-api/cards/${c1}/move`, {laneId: otherLane, afterId: null});
    const c2 = await card('m2');
    await ann.post(`/site-api/cards/${c2}/move`, {laneId: laneA2});
    expect(hits.map(h => h.url)).toEqual([`${RECEIVER}/moves`]);
  });

  it("never sends a person's own Inbox (it is not the workspace's), even to an all-boards endpoint", async () => {
    const inbox = await db.board.create({data: {workspaceId: wsA, name: 'Inbox', inboxOf: megId, createdBy: megId}, select: {id: true}});
    const inboxLane = (await db.lane.create({data: {boardId: inbox.id, workspaceId: wsA, name: 'Inbox', position: 'a0'}, select: {id: true}})).id;
    await hook({url: `${RECEIVER}/all`});
    const res = await meg.post(`/site-api/lanes/${inboxLane}/cards`, {title: 'My private note'});
    expect(res.status).toBe(201);
    expect(hits).toHaveLength(0);
    expect(await db.webhookDelivery.count()).toBe(0);
    await ann.post(`/site-api/lanes/${laneA}/cards`, {title: 'Shared'});
    expect(hits).toHaveLength(1);
  });

  it('the payload has no email and no description text; a disabled endpoint gets nothing', async () => {
    const {id} = await hook();
    const cardId = await card('Private board card');
    await ann.request('PATCH', `/site-api/cards/${cardId}/details`, {descriptionMd: 'TOPSECRET-NEW plans for meg@example.test'});
    expect(hits).toHaveLength(1);
    const body = JSON.parse(hits[0]!.body) as J;
    expect(body).toMatchObject({version: 1, type: 'card.updated', changes: ['description'], descriptionChanged: true, actor: {id: annId, name: 'ann'}});
    expect(body.workspace).toEqual({id: wsA, name: 'alpha'});
    expect(body.card.url).toMatch(new RegExp(`/app/b/${boardA}/c/${cardId}$`));
    expect(hits[0]!.body).not.toMatch(/@|TOPSECRET|descriptionMd/);
    expect(hits[0]!.headers.get('content-type')).toBe('application/json');
    expect(hits[0]!.headers.get('lanefold-webhook-id')).toBe(body.id);

    hits.length = 0;
    await ann.request('PATCH', `${base()}/${id}`, {enabled: false});
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 'quiet'});
    expect(hits).toHaveLength(0);
  });

  it('the signature verifies with the secret shown at create and fails after a rotate (the new one verifies)', async () => {
    const {id, secret} = await hook();
    expect((await ann.post(`${base()}/${id}/test`)).status).toBe(202);
    expect(hits).toHaveLength(1);
    expect(JSON.parse(hits[0]!.body)).toMatchObject({type: 'webhook.test', test: true, card: null});
    expect(verifies(hits[0]!, secret)).toBe(true);
    expect(verifies(hits[0]!, secret.replace(/.$/, c => (c === '0' ? '1' : '0')))).toBe(false);

    const rotated = await ann.post(`${base()}/${id}/rotate`);
    expect(rotated.status).toBe(200);
    expect(rotated.json.secret).toMatch(/^whsec_/);
    expect(rotated.json.secret).not.toBe(secret);
    hits.length = 0;
    await ann.post(`${base()}/${id}/test`);
    expect(verifies(hits[0]!, secret)).toBe(false);
    expect(verifies(hits[0]!, rotated.json.secret)).toBe(true);
    // The secret is never stored: only a salt, and it is not the secret.
    const row = await db.webhookEndpoint.findUniqueOrThrow({where: {id}, select: {secretSalt: true}});
    expect(rotated.json.secret).not.toContain(row.secretSalt);
    const stored = await db.webhookDelivery.findMany({select: {event: true, error: true, eventId: true}});
    expect(JSON.stringify(stored)).not.toContain('whsec_');
  });

  it('never follows a redirect (one request, failed, not retried)', async () => {
    const {id} = await hook();
    reply = () => new Response(null, {status: 302, headers: {location: 'https://169.254.169.254/'}});
    await ann.post(`${base()}/${id}/test`);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.redirect).toBe('manual');
    expect(hits[0]!.method).toBe('POST');
    expect(hits[0]!.signal).toBeInstanceOf(AbortSignal);
    const row = await db.webhookDelivery.findFirstOrThrow({select: {status: true, statusCode: true, error: true, nextAttemptAt: true}});
    expect(row).toEqual({status: 'failed', statusCode: 302, error: 'redirect', nextAttemptAt: null});
  });

  it('timeouts and 5xx are tried again later (up to the last try); 4xx is not', async () => {
    const {secret} = await hook({events: ['card.updated']});
    const cardId = await card('Retry me');
    reply = () => {
      throw Object.assign(new Error('The operation timed out.'), {name: 'TimeoutError'});
    };
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 't1'});
    let row = await db.webhookDelivery.findFirstOrThrow({select: {id: true, status: true, attempts: true, error: true, nextAttemptAt: true}});
    expect(row).toMatchObject({status: 'retrying', attempts: 1, error: 'timeout'});
    expect(row.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 60_000);

    // Due again: the next tries answer 503 until the last one.
    reply = () => new Response('busy', {status: 503});
    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
      await db.webhookDelivery.update({where: {id: row.id}, data: {nextAttemptAt: new Date(Date.now() - 1000)}});
      await deliverRound(db, 'https://platform.example.test/');
      row = await db.webhookDelivery.findFirstOrThrow({select: {id: true, status: true, attempts: true, error: true, nextAttemptAt: true}});
      expect(row.attempts).toBe(attempt);
    }
    expect(row).toMatchObject({status: 'failed', attempts: MAX_ATTEMPTS, error: 'server_error', nextAttemptAt: null});
    expect(hits).toHaveLength(MAX_ATTEMPTS);
    // The same event id every try (a receiver can drop repeats), each signed.
    expect(new Set(hits.map(h => h.headers.get('lanefold-webhook-id'))).size).toBe(1);
    expect(hits.every(h => verifies(h, secret))).toBe(true);

    // 4xx (not 429): failed at once, never tried again.
    hits.length = 0;
    reply = () => new Response('nope', {status: 404});
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 't2'});
    const four = await db.webhookDelivery.findFirstOrThrow({where: {status: {not: 'failed'}, error: null}, select: {id: true}}).catch(() => null);
    expect(four).toBeNull();
    const latest = await db.webhookDelivery.findFirstOrThrow({orderBy: {id: 'desc'}, select: {status: true, statusCode: true, nextAttemptAt: true, attempts: true}});
    expect(latest).toEqual({status: 'failed', statusCode: 404, nextAttemptAt: null, attempts: 1});
    expect(hits).toHaveLength(1);
    // 429 is retried.
    reply = () => new Response('slow down', {status: 429});
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 't3'});
    expect(await db.webhookDelivery.findFirstOrThrow({orderBy: {id: 'desc'}, select: {status: true, error: true}})).toEqual({status: 'retrying', error: 'rate_limited'});
  });

  it(`turns an endpoint off after ${DISABLE_AFTER} failed deliveries in a row and tells owners and admins; a success resets`, async () => {
    const {id} = await hook({events: ['card.updated']});
    const cardId = await card('Failing');
    reply = () => new Response('gone', {status: 410});
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 'f1'});
    expect((await db.webhookEndpoint.findUniqueOrThrow({where: {id}})).failureCount).toBe(1);
    reply = () => new Response('ok', {status: 200});
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 'ok'});
    expect((await db.webhookEndpoint.findUniqueOrThrow({where: {id}})).failureCount).toBe(0);

    await db.webhookEndpoint.update({where: {id}, data: {failureCount: DISABLE_AFTER - 2}});
    reply = () => new Response('gone', {status: 410});
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 'f19'});
    let ep = await db.webhookEndpoint.findUniqueOrThrow({where: {id}});
    expect(ep).toMatchObject({enabled: true, failureCount: DISABLE_AFTER - 1});
    expect(await db.notification.count({where: {kind: 'webhook_disabled'}})).toBe(0);
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 'f20'});
    ep = await db.webhookEndpoint.findUniqueOrThrow({where: {id}});
    expect(ep).toMatchObject({enabled: false, disabledReason: 'failing', failureCount: DISABLE_AFTER});
    const notices = await db.notification.findMany({where: {kind: 'webhook_disabled'}, select: {userId: true, workspaceId: true}});
    expect(notices.map(x => x.userId).sort()).toEqual([annId, adaId].sort());
    expect(notices.every(x => x.workspaceId === wsA)).toBe(true);

    // Off: nothing more is queued; the screen shows why. On again by an admin: failures start over.
    hits.length = 0;
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 'f21'});
    expect(hits).toHaveLength(0);
    expect((await ann.get(base())).json.endpoints[0]).toMatchObject({enabled: false, disabledReason: 'failing'});
    expect((await ann.post(`${base()}/${id}/test`)).status).toBe(409);
    await ada.request('PATCH', `${base()}/${id}`, {enabled: true});
    expect(await db.webhookEndpoint.findUniqueOrThrow({where: {id}})).toMatchObject({enabled: true, disabledReason: null, failureCount: 0});
    // Test events never count towards turning it off.
    await db.webhookEndpoint.update({where: {id}, data: {failureCount: DISABLE_AFTER - 1}});
    await ann.post(`${base()}/${id}/test`);
    expect(await db.webhookEndpoint.findUniqueOrThrow({where: {id}})).toMatchObject({enabled: true, failureCount: DISABLE_AFTER - 1});
  });

  it('the delivery log: newest first, bounded, no bodies; redeliver sends the same event again', async () => {
    const {id} = await hook({events: ['card.updated']});
    const cardId = await card('Logged');
    reply = () => new Response('no', {status: 400});
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 'first'});
    const log = await ann.get(`${base()}/${id}/deliveries`);
    expect(log.status).toBe(200);
    expect(log.json.items).toHaveLength(1);
    const item = log.json.items[0];
    expect(Object.keys(item).sort()).toEqual(['attemptedAt', 'attempts', 'createdAt', 'durationMs', 'error', 'eventId', 'eventType', 'id', 'nextAttemptAt', 'status', 'statusCode']);
    expect(item).toMatchObject({eventType: 'card.updated', status: 'failed', statusCode: 400, error: 'rejected', attempts: 1});
    expect(JSON.stringify(log.json)).not.toMatch(/first|Logged|"event"|body/);

    reply = () => new Response('ok', {status: 200});
    hits.length = 0;
    expect((await ann.post(`${base()}/${id}/deliveries/${item.id}/redeliver`)).status).toBe(202);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.headers.get('lanefold-webhook-id')).toBe(item.eventId);
    expect((await ann.get(`${base()}/${id}/deliveries`)).json.items[0]).toMatchObject({id: item.id, status: 'delivered', attempts: 1});
    // Another workspace's delivery id, or an unknown one: 404.
    expect((await ann.post(`${base()}/${id}/deliveries/999999/redeliver`)).status).toBe(404);
    expect((await bob.post(`${base(wsB)}/${id}/deliveries/${item.id}/redeliver`)).status).toBe(404);

    // Bounded: LOG_SIZE rows per endpoint are kept once the sender has run.
    await db.webhookDelivery.createMany({
      data: Array.from({length: LOG_SIZE + 10}, (_, i) => ({
        endpointId: id, workspaceId: wsA, eventId: `evt_bulk${String(i).padStart(20, '0')}`, eventType: 'card.updated', event: {}, status: 'delivered',
      })),
    });
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 'trim'});
    expect(await db.webhookDelivery.count({where: {endpointId: id}})).toBe(LOG_SIZE);
    expect((await ann.get(`${base()}/${id}/deliveries`)).json.items).toHaveLength(LOG_SIZE);
  });

  it('the hourly sweep deletes deliveries older than 14 days and arms a job for overdue ones', async () => {
    const {id} = await hook();
    const cardId = await card('Old');
    const old = new Date(Date.now() - 15 * 86_400_000);
    await db.webhookDelivery.createMany({
      data: [
        {endpointId: id, workspaceId: wsA, eventId: 'evt_oldaaaaaaaaaaaaaaaaaaaaa', eventType: 'card.updated', event: {}, status: 'delivered', createdAt: old},
        {endpointId: id, workspaceId: wsA, eventId: 'evt_newaaaaaaaaaaaaaaaaaaaaa', eventType: 'card.updated', event: {}, status: 'delivered'},
      ],
    });
    await db.webhookDrainSlot.create({data: {slot: 'now:1', createdAt: new Date(Date.now() - 2 * 3600_000)}});
    // An overdue queued row (its job was lost): the sweep gets it sent.
    await queueWebhookEvents(db, 'https://platform.example.test/', []);
    await db.webhookDelivery.create({
      data: {
        endpointId: id, workspaceId: wsA, eventId: 'evt_lostaaaaaaaaaaaaaaaaaaaa', eventType: 'card.archived', status: 'pending', nextAttemptAt: new Date(Date.now() - 3600_000),
        event: {id: 'evt_lostaaaaaaaaaaaaaaaaaaaa', type: 'card.archived', occurredAt: new Date().toISOString(), workspaceId: wsA, boardId: boardA, cardId, actorId: annId},
      },
    });
    const swept = await sweepWebhooks(db, 'https://platform.example.test/');
    expect(swept).toEqual({deliveries: 1, slots: 1});
    expect((await db.webhookDelivery.findMany({select: {eventId: true}, orderBy: {id: 'asc'}})).map(r => r.eventId)).toEqual(['evt_newaaaaaaaaaaaaaaaaaaaaa', 'evt_lostaaaaaaaaaaaaaaaaaaaa']);
    expect(bodies().map(b => b.id)).toEqual(['evt_lostaaaaaaaaaaaaaaaaaaaa']);
  });

  /** A second board of Alpha with one list. */
  async function boardTwo() {
    const id = (await db.board.create({data: {workspaceId: wsA, name: 'Second', createdBy: annId}, select: {id: true}})).id;
    const lane = (await db.lane.create({data: {boardId: id, workspaceId: wsA, name: 'Second list', position: 'a0'}, select: {id: true}})).id;
    return {id, lane};
  }
  /** A real card made through the API (valid position, list counter kept), for the routes that move or copy it. */
  async function apiCard(title: string, lane = laneA): Promise<number> {
    const res = await ann.post(`/site-api/lanes/${lane}/cards`, {title});
    expect(res.status).toBe(201);
    return res.json.items[0].id;
  }
  const dueNow = () => db.webhookDelivery.updateMany({where: {nextAttemptAt: {not: null}}, data: {nextAttemptAt: new Date(Date.now() - 1000)}});

  it('a move to another board is sent on the board it arrived on', async () => {
    const two = await boardTwo();
    await hook({url: `${RECEIVER}/alpha`, events: ['card.moved'], boardId: boardA});
    await hook({url: `${RECEIVER}/second`, events: ['card.moved'], boardId: two.id});
    const cardId = await apiCard('Travels');
    expect((await ann.post(`/site-api/cards/${cardId}/move-to-board`, {boardId: two.id, laneId: two.lane})).status).toBe(200);
    expect(hits.map(h => h.url)).toEqual([`${RECEIVER}/second`]);
    expect(bodies()[0]).toMatchObject({type: 'card.moved', board: {id: two.id}, card: {id: cardId}, from: {listId: laneA}, to: {listId: two.lane}});
  });

  it('a retry or a redelivery is skipped (out_of_scope) once the card has left the endpoint\'s board', async () => {
    const two = await boardTwo();
    const {id} = await hook({events: ['card.moved'], boardId: boardA});
    const cardId = await apiCard('Leaves');
    reply = () => new Response('busy', {status: 503});
    await ann.post(`/site-api/cards/${cardId}/move`, {laneId: laneA2});
    const row = await db.webhookDelivery.findFirstOrThrow({select: {id: true, status: true}});
    expect(row.status).toBe('retrying');
    reply = () => new Response('ok', {status: 200});
    expect((await ann.post(`/site-api/cards/${cardId}/move-to-board`, {boardId: two.id, laneId: two.lane})).status).toBe(200);
    hits.length = 0;
    await dueNow();
    await deliverRound(db, 'https://platform.example.test/');
    expect(hits).toHaveLength(0);
    expect(await db.webhookDelivery.findUniqueOrThrow({where: {id: row.id}, select: {status: true, error: true, nextAttemptAt: true}})).toEqual({
      status: 'skipped', error: 'out_of_scope', nextAttemptAt: null,
    });
    // Redeliver: still nothing goes out.
    expect((await ann.post(`${base()}/${id}/deliveries/${row.id}/redeliver`)).status).toBe(202);
    expect(hits).toHaveLength(0);
    expect(await db.webhookDelivery.findUniqueOrThrow({where: {id: row.id}, select: {status: true, error: true}})).toEqual({status: 'skipped', error: 'out_of_scope'});
  });

  it('a copied card, a card copied to another board and a Flow\'s move each send their event', async () => {
    const two = await boardTwo();
    const cardId = await apiCard('Original');
    await hook({events: ['card.created', 'card.moved']});
    const copy = await ann.post(`/site-api/cards/${cardId}/copy`, {});
    expect(copy.status).toBe(201);
    const across = await ann.post(`/site-api/cards/${cardId}/copy-to-board`, {boardId: two.id, laneId: two.lane});
    expect(across.status).toBe(201);
    expect(bodies().map(b => [b.type, b.board.id, b.card.id, b.actor?.id])).toEqual([
      ['card.created', boardA, copy.json.cardId, annId],
      ['card.created', two.id, across.json.cardId, annId],
    ]);

    hits.length = 0;
    const flow = await ann.post(`/site-api/boards/${boardA}/flows`, {name: 'Into Doing', trigger: {kind: 'card_created'}, actions: [{type: 'move', laneId: laneA2}]});
    expect(flow.status).toBe(201);
    const made = await ann.post(`/site-api/lanes/${laneA}/cards`, {title: 'Moved by a flow'});
    expect(made.status).toBe(201);
    const flowCard = made.json.items[0].id;
    // card.created by Ann, then card.moved by the Flow (no actor).
    expect(bodies().map(b => [b.type, b.card.id, b.actor?.id ?? null])).toEqual([
      ['card.created', flowCard, annId],
      ['card.moved', flowCard, null],
    ]);
    expect(bodies()[1]).toMatchObject({from: {listId: laneA}, to: {listId: laneA2}, card: {list: {id: laneA2}}});
  });

  it('card.updated names only the fields whose value changed; nothing when nothing changed', async () => {
    await hook({events: ['card.updated']});
    const cardId = await card('Same');
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 'Same'});
    await ann.request('PATCH', `/site-api/cards/${cardId}/details`, {title: 'Same'});
    expect(hits).toHaveLength(0);
    await ann.request('PATCH', `/site-api/cards/${cardId}/details`, {title: 'Same', priority: 'high'});
    expect(bodies().map(b => b.changes)).toEqual([['priority']]);
    hits.length = 0;
    // Bulk: only the cards whose priority really changes.
    const other = await card('Other');
    expect((await ann.post(`/site-api/boards/${boardA}/cards/bulk`, {action: 'set_priority', priority: 'high', cardIds: [cardId, other]})).status).toBe(200);
    expect(bodies().map(b => b.card.id)).toEqual([other]);
  });

  it('a read-only workspace gets 409 on writes; delete still works', async () => {
    const {id} = await hook();
    await db.workspace.update({where: {id: wsA}, data: {memberCount: 100_000, graceUntil: new Date(Date.now() - 86_400_000)}});
    const res = await create(ann);
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('workspace_read_only');
    expect((await ann.post(`${base()}/${id}/test`)).status).toBe(409);
    expect((await ann.request('DELETE', `${base()}/${id}`)).status).toBe(200);
  });

  it('queued deliveries end skipped (plan) when the plan drops, and nothing is sent', async () => {
    await hook({events: ['card.updated']});
    const cardId = await card('Plan');
    reply = () => new Response('busy', {status: 503});
    await ann.request('PATCH', `/site-api/cards/${cardId}`, {title: 'p1'});
    expect((await db.webhookDelivery.findFirstOrThrow({select: {status: true}})).status).toBe('retrying');
    await db.workspace.update({where: {id: wsA}, data: {plan: 'free'}});
    hits.length = 0;
    await dueNow();
    await deliverRound(db, 'https://platform.example.test/');
    expect(hits).toHaveLength(0);
    expect(await db.webhookDelivery.findFirstOrThrow({select: {status: true, error: true}})).toEqual({status: 'skipped', error: 'plan'});
  });

  it("redeliver with another workspace's delivery id is a 404 and sends nothing", async () => {
    const {id} = await hook();
    const theirs = await create(bob, {}, wsB);
    expect((await bob.post(`${base(wsB)}/${theirs.json.endpoint.id}/test`)).status).toBe(202);
    const delivery = await db.webhookDelivery.findFirstOrThrow({where: {workspaceId: wsB}, select: {id: true, attempts: true}});
    hits.length = 0;
    expect((await ann.post(`${base()}/${id}/deliveries/${delivery.id}/redeliver`)).status).toBe(404);
    expect(hits).toHaveLength(0);
    expect((await db.webhookDelivery.findUniqueOrThrow({where: {id: delivery.id}, select: {attempts: true}})).attempts).toBe(delivery.attempts);
  });

  it('a row leased too many times without a result ends failed (abandoned); a stale lease does not overwrite', async () => {
    const {id} = await hook({events: ['card.updated']});
    const cardId = await card('Crashy');
    const event = {id: 'evt_crashaaaaaaaaaaaaaaaaaaa', type: 'card.updated', occurredAt: new Date().toISOString(), workspaceId: wsA, boardId: boardA, cardId, actorId: annId, changes: ['title']};
    const row = await db.webhookDelivery.create({
      data: {endpointId: id, workspaceId: wsA, eventId: event.id, eventType: 'card.updated', event, status: 'retrying', attempts: MAX_ATTEMPTS, nextAttemptAt: new Date(Date.now() - 1000)},
      select: {id: true},
    });
    await deliverRound(db, 'https://platform.example.test/');
    expect(hits).toHaveLength(0);
    expect(await db.webhookDelivery.findUniqueOrThrow({where: {id: row.id}, select: {status: true, error: true, attempts: true, nextAttemptAt: true}})).toEqual({
      status: 'failed', error: 'abandoned', attempts: MAX_ATTEMPTS, nextAttemptAt: null,
    });
  });

  it('the sweep never deletes a delivery still waiting for a retry, however old', async () => {
    const {id} = await hook();
    const old = new Date(Date.now() - 20 * 86_400_000);
    await db.webhookDelivery.create({
      data: {endpointId: id, workspaceId: wsA, eventId: 'evt_waitaaaaaaaaaaaaaaaaaaaa', eventType: 'card.updated', event: {}, status: 'retrying', createdAt: old, nextAttemptAt: new Date(Date.now() + 3600_000)},
    });
    expect((await sweepWebhooks(db, 'https://platform.example.test/')).deliveries).toBe(0);
    expect(await db.webhookDelivery.count()).toBe(1);
  });

  it('a change of address counts toward the hourly limit; other edits do not', async () => {
    const {id} = await hook();
    for (let i = 1; i < WRITES_PER_HOUR; i++) expect((await ann.request('PATCH', `${base()}/${id}`, {url: `${RECEIVER}/n${i}`})).status).toBe(200);
    expect((await ann.request('PATCH', `${base()}/${id}`, {description: 'still fine', url: `${RECEIVER}/n${WRITES_PER_HOUR - 1}`})).status).toBe(200);
    expect((await ann.request('PATCH', `${base()}/${id}`, {url: `${RECEIVER}/over`})).status).toBe(429);
  });

  it(`limits create, rotate, test and redeliver to ${WRITES_PER_HOUR} an hour per workspace`, async () => {
    const {id} = await hook();
    for (let i = 1; i < WRITES_PER_HOUR; i++) expect((await ann.post(`${base()}/${id}/test`)).status).toBe(202);
    const over = await ada.post(`${base()}/${id}/rotate`);
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toBe('3600');
    // Another workspace is not affected.
    expect((await create(bob, {}, wsB)).status).toBe(201);
  });
});
