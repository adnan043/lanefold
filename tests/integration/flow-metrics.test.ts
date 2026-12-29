import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {cache} from '../../src/platform/cache';
import {invalidateAppSettings} from '../../src/server/entitlements';
import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

type J = Record<string, any>;

const DAY = 86_400_000;
const todayUtc = () => new Date().toISOString().slice(0, 10);
/** Noon UTC, `n` days before today (UTC). */
const ago = (n: number, hour = 12) => new Date(Date.parse(`${todayUtc()}T00:00:00Z`) - n * DAY + hour * 3_600_000);

/**
 * Flow metrics, `GET /boards/:id/metrics` (docs/product/features/flow-metrics.md), against real Postgres: the activity
 * every way a card moves writes (the precondition), the cumulative flow of a scripted history, lead and cycle times,
 * the query's validation, the plan gate and who may read it.
 */
describe.skipIf(!DATABASE_URL)('flow metrics (integration, real Postgres)', () => {
  let ann: Browser;
  let ben: Browser;
  let vic: Browser;
  let eve: Browser;
  let ws: number;
  let board: number;
  let todo: number;
  let doing: number;
  let finished: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await db.appSettings.update({where: {id: 1}, data: {billingMode: 'PAID'}});
    await invalidateAppSettings();
    await cache.delPrefix('flow:');
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.81');
    ben = await signedIn(app, 'ben@example.test', undefined, '203.0.113.82');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.83');
    eve = await signedIn(app, 'eve@example.test', undefined, '203.0.113.84');
    ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    await eve.post('/site-api/workspaces', {name: 'Eve'});
    await db.workspace.update({where: {id: ws}, data: {plan: 'pro'}});
    const id = async (email: string) => (await db.user.findUniqueOrThrow({where: {email}, select: {id: true}})).id;
    await db.workspaceMember.create({data: {workspaceId: ws, userId: await id('ben@example.test'), role: 'member'}});
    await db.workspaceMember.create({data: {workspaceId: ws, userId: await id('vic@example.test'), role: 'viewer'}});
    board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Roadmap', lanes: ['To do', 'Doing', 'Finished']})).json.board.id;
    [todo, doing, finished] = (await ann.get(`/site-api/boards/${board}`)).json.lanes.map((l: J) => l.id);
  });

  const add = async (lane: number, titles: string[]): Promise<number[]> =>
    (await ann.post(`/site-api/lanes/${lane}/cards`, {titles})).json.items.map((c: J) => c.id);
  const metrics = (who: Browser, query = '', b = board) => who.get(`/site-api/boards/${b}/metrics?window=14&today=${todayUtc()}${query}`);
  const seriesOf = (m: J, lane: number): number[] => m.cfd.series.find((s: J) => s.laneId === lane).counts;
  /** Backdate the rows a step wrote: activity of `kind` for `cards` (newest such rows) to `at`. */
  const backdate = (kind: string, cards: number[], at: Date) =>
    db.activity.updateMany({where: {boardId: board, kind, cardId: {in: cards}}, data: {createdAt: at}});

  describe('every way a card changes list or is archived writes a row per card (the precondition)', () => {
    it('single move, bulk move, bulk archive and restore, move all cards, archive all cards', async () => {
      const [a, b, c, d] = await add(todo, ['A', 'B', 'C', 'D']);
      expect((await ann.post(`/site-api/cards/${a}/move`, {laneId: doing, afterId: null})).status).toBe(200);
      expect((await ann.post(`/site-api/boards/${board}/cards/bulk`, {cardIds: [b, c], action: 'move', laneId: doing})).status).toBe(200);
      const moved = await db.activity.findMany({where: {boardId: board, kind: 'card.moved'}, orderBy: {id: 'asc'}, select: {cardId: true, meta: true}});
      expect(moved).toEqual([
        {cardId: a, meta: {from: todo, to: doing}},
        {cardId: b, meta: {from: todo, to: doing, partOf: 'cards.bulk'}},
        {cardId: c, meta: {from: todo, to: doing, partOf: 'cards.bulk'}},
      ]);

      expect((await ann.post(`/site-api/boards/${board}/cards/bulk`, {cardIds: [b, c], action: 'archive'})).status).toBe(200);
      expect((await ann.post(`/site-api/boards/${board}/cards/bulk`, {cardIds: [b], action: 'restore'})).status).toBe(200);
      const arch = await db.activity.findMany({where: {boardId: board, kind: {in: ['card.archived', 'card.restored']}}, orderBy: {id: 'asc'}, select: {cardId: true, kind: true, meta: true}});
      expect(arch).toEqual([
        {cardId: b, kind: 'card.archived', meta: {partOf: 'cards.bulk'}},
        {cardId: c, kind: 'card.archived', meta: {partOf: 'cards.bulk'}},
        {cardId: b, kind: 'card.restored', meta: {partOf: 'cards.bulk'}},
      ]);

      // "Move all cards" of Doing (a and b) to Finished, then "Archive all cards" of Finished.
      expect((await ann.post(`/site-api/lanes/${doing}/move-cards`, {toLaneId: finished})).status).toBe(200);
      const listMoves = await db.activity.findMany({where: {boardId: board, kind: 'card.moved', meta: {path: ['partOf'], equals: 'lane.moved'}}, select: {cardId: true, meta: true}});
      expect(listMoves.map(r => r.cardId).sort()).toEqual([a, b].sort());
      expect(listMoves[0]!.meta).toMatchObject({from: doing, to: finished});
      expect((await ann.post(`/site-api/lanes/${finished}/archive-cards`, {})).status).toBe(200);
      const listArch = await db.activity.findMany({where: {boardId: board, kind: 'card.archived', meta: {path: ['partOf'], equals: 'lane.updated'}}, select: {cardId: true}});
      expect(listArch.map(r => r.cardId).sort()).toEqual([a, b].sort());

      // The board feed still says each bulk / list action once: no per-card rows in it.
      const feed = (await ann.get(`/site-api/boards/${board}/activity`)).json.items as J[];
      expect(feed.filter(i => i.kind === 'card.moved')).toHaveLength(1);
      expect(feed.filter(i => i.kind === 'card.archived')).toHaveLength(0);
      expect(feed.filter(i => i.kind === 'cards.bulk')).toHaveLength(3);
      // The card's own history shows its bulk move.
      const history = (await ann.get(`/site-api/cards/${c}/activity`)).json;
      expect(JSON.stringify(history)).toContain('card.moved');
      expect(d).toBeGreaterThan(0);
    });
  });

  it('cumulative flow of a scripted history: creation, single and bulk moves, completion, archive', async () => {
    const [a, b, c, d] = await add(todo, ['A', 'B', 'C', 'D']);
    await db.card.updateMany({where: {id: {in: [a, b, c, d]}}, data: {createdAt: ago(10)}});
    await ann.post(`/site-api/cards/${a}/move`, {laneId: doing, afterId: null});
    await backdate('card.moved', [a], ago(8));
    await ann.post(`/site-api/boards/${board}/cards/bulk`, {cardIds: [b, c], action: 'move', laneId: doing});
    await backdate('card.moved', [b, c], ago(6));
    expect((await ann.request('PATCH', `/site-api/cards/${b}`, {completed: true})).status).toBe(200);
    await db.card.update({where: {id: b}, data: {completedAt: ago(4)}});
    await ann.post(`/site-api/cards/${c}/archive`);
    await backdate('card.archived', [c], ago(3));
    await db.card.update({where: {id: c}, data: {archivedAt: ago(3)}});
    // F: created D-2 in To do, completed D-1 without moving (lead time only).
    const [f] = await add(todo, ['F']);
    await db.card.update({where: {id: f}, data: {createdAt: ago(2)}});
    await ann.request('PATCH', `/site-api/cards/${f}`, {completed: true});
    await db.card.update({where: {id: f}, data: {completedAt: ago(1)}});
    // E: created today.
    await add(todo, ['E']);

    const res = await metrics(ann, '&tz=UTC');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const m = res.json;
    expect(m.days).toHaveLength(14);
    expect(m.days.at(-1)).toBe(todayUtc());
    expect(m.lanes.map((l: J) => l.id)).toEqual([todo, doing, finished]);
    //            D-13 ........................................ D
    expect(seriesOf(m, todo)).toEqual([0, 0, 0, 4, 4, 3, 3, 1, 1, 1, 1, 2, 1, 2]);
    expect(seriesOf(m, doing)).toEqual([0, 0, 0, 0, 0, 1, 1, 3, 3, 2, 1, 1, 1, 1]);
    expect(seriesOf(m, finished)).toEqual(new Array(14).fill(0));
    expect(m.cfd.done).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 2, 2]);

    // Lead: B 6.0 days, F 1.0; cycle: B left To do at D-6 → 2.0; F never left the first list.
    expect(m.lead).toMatchObject({count: 2, median: 3.5, p85: 5.3});
    expect(m.cycle).toMatchObject({count: 1, median: 2, p85: 2, skipped: 1});
    expect(m.lead.histogram).toEqual([0, 1, 0, 1, 0, 0, 0]);
    expect(m.capped).toBe(false);
    expect(JSON.stringify(m)).not.toMatch(/@example\.test|"title"/);
  });

  it('a reorder inside the first list does not start the cycle time', async () => {
    const [r, other] = await add(todo, ['R', 'S']);
    await db.card.update({where: {id: r!}, data: {createdAt: ago(13)}});
    // Day 1: R reordered below S, still in To do.
    expect((await ann.post(`/site-api/cards/${r}/move`, {laneId: todo, afterId: other})).status).toBe(200);
    await db.activity.updateMany({where: {cardId: r, kind: 'card.moved', meta: {path: ['to'], equals: todo}}, data: {createdAt: ago(12)}});
    // Day 10: R leaves To do. Day 12: R is completed.
    expect((await ann.post(`/site-api/cards/${r}/move`, {laneId: doing, afterId: null})).status).toBe(200);
    await db.activity.updateMany({where: {cardId: r, kind: 'card.moved', meta: {path: ['to'], equals: doing}}, data: {createdAt: ago(3)}});
    await ann.request('PATCH', `/site-api/cards/${r}`, {completed: true});
    await db.card.update({where: {id: r!}, data: {completedAt: ago(1)}});

    const m = (await metrics(ann)).json;
    expect(m.cycle).toMatchObject({count: 1, median: 2, skipped: 0});
    expect(m.lead).toMatchObject({count: 1, median: 12});
    // The reorder kept R in To do in the cumulative flow too.
    expect(seriesOf(m, todo)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1]); // S was added today
  });

  it('a card that left for another board counts here until it left, and there from then on', async () => {
    const other = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Other', lanes: ['Inbox']})).json.board.id;
    const inbox = (await ann.get(`/site-api/boards/${other}`)).json.lanes[0].id;
    const [g] = await add(todo, ['G']);
    await db.card.update({where: {id: g}, data: {createdAt: ago(10)}});
    expect((await ann.post(`/site-api/cards/${g}/move-to-board`, {boardId: other, laneId: inbox})).status).toBe(200);
    await db.activity.updateMany({where: {cardId: g, kind: 'card.moved'}, data: {createdAt: ago(5)}});

    expect(seriesOf((await metrics(ann)).json, todo)).toEqual([0, 0, 0, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
    expect(seriesOf((await metrics(ann, '', other)).json, inbox)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
  });

  it('counts a day in the viewer\'s time zone', async () => {
    const [h] = await add(todo, ['H']);
    await db.card.update({where: {id: h}, data: {createdAt: ago(5), completedAt: ago(3, 22)}}); // D-3 22:00 UTC
    expect((await metrics(ann, '&tz=UTC')).json.cfd.done.indexOf(1)).toBe(10);
    await cache.delPrefix('flow:');
    expect((await metrics(ann, '&tz=Asia/Tokyo')).json.cfd.done.indexOf(1)).toBe(11); // D-2 07:00 in Tokyo
  });

  it('is cached for a few minutes: a change shows after the cache is cleared, not before', async () => {
    await add(todo, ['A']);
    expect(seriesOf((await metrics(ann)).json, todo).at(-1)).toBe(1);
    await add(todo, ['B']);
    expect(seriesOf((await metrics(ann)).json, todo).at(-1)).toBe(1);
    await cache.delPrefix('flow:');
    expect(seriesOf((await metrics(ann)).json, todo).at(-1)).toBe(2);
  });

  it('validates the window, today and the time zone (422)', async () => {
    const day = (n: number) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);
    for (const q of ['window=7', 'window=abc', 'window=300', `window=30&today=${day(5)}`, 'window=30&today=2026-02-30', 'window=30&today=yesterday', 'window=30&tz=Mars/Olympus', 'window=30&tz=../../etc']) {
      const res = await ann.get(`/site-api/boards/${board}/metrics?${q}`);
      expect(res.status, q).toBe(422);
    }
    for (const q of ['', 'window=14', 'window=90', `window=30&today=${day(1)}`, 'window=30&tz=America/New_York']) {
      expect((await ann.get(`/site-api/boards/${board}/metrics?${q}`)).status, q).toBe(200);
    }
  });

  it('a Free workspace gets 403 plan_feature (nothing computed); free for all opens it', async () => {
    await db.workspace.update({where: {id: ws}, data: {plan: 'free'}});
    const res = await metrics(ann);
    expect(res.status).toBe(403);
    expect(res.json.error).toBe('plan_feature');
    expect(typeof res.json.upgradeAvailable).toBe('boolean');
    expect(res.json.cfd).toBeUndefined();
    await db.workspace.update({where: {id: ws}, data: {plan: 'team'}});
    expect((await metrics(ann)).status).toBe(200);
    await db.workspace.update({where: {id: ws}, data: {plan: 'free'}});
    await db.appSettings.update({where: {id: 1}, data: {billingMode: 'FREE_FOR_ALL'}});
    await invalidateAppSettings();
    expect((await metrics(ann)).status).toBe(200);
  });

  it('members and viewers read it; a private board without a seat, another workspace and a bad id are 404; signed out 401', async () => {
    expect((await metrics(ben)).status).toBe(200);
    expect((await metrics(vic)).status).toBe(200);
    for (const res of [await metrics(eve), await eve.get('/site-api/boards/abc/metrics'), await metrics(eve, '', 999_999_999)]) {
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.json)).not.toContain('To do');
    }
    const secret = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Secret', lanes: ['To do'], visibility: 'private'})).json.board.id;
    expect((await metrics(ben, '', secret)).status).toBe(404);
    expect((await metrics(ann, '', secret)).status).toBe(200);
    // Someone else's Inbox board: 404, also for a member of its workspace.
    const annId = (await db.user.findUniqueOrThrow({where: {email: 'ann@example.test'}, select: {id: true}})).id;
    const inbox = (await db.board.create({data: {workspaceId: ws, name: 'Inbox', visibility: 'private', createdBy: annId, inboxOf: annId}, select: {id: true}})).id;
    expect((await metrics(ben, '', inbox)).status).toBe(404);
    // A Free workspace's stranger still gets 404, not the plan's 403 (no oracle).
    await db.workspace.update({where: {id: ws}, data: {plan: 'free'}});
    expect((await metrics(eve)).status).toBe(404);
    expect((await metrics(new Browser(app))).status).toBe(401);
  });
});
