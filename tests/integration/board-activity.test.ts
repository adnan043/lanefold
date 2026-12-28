import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {BOARD_ACTIVITY_PAGE} from '../../src/server/board-activity';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

type J = Record<string, any>;

/**
 * The board activity feed, `GET /boards/:id/activity` (docs/product/features/board-activity.md): newest first, names
 * and titles from THIS board only, never a comment's text or an email; access in the query (another workspace, a private
 * board without a seat → 404, signed out → 401); keyset pages (real Postgres).
 */
describe.skipIf(!DATABASE_URL)('board activity feed (integration, real Postgres)', () => {
  let ann: Browser;
  let ben: Browser;
  let eve: Browser;
  let ws: number;
  let board: number;
  let todo: number;
  let done: number;
  let card: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.71');
    ben = await signedIn(app, 'ben@example.test', undefined, '203.0.113.72');
    eve = await signedIn(app, 'eve@example.test', undefined, '203.0.113.73');
    ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    await eve.post('/site-api/workspaces', {name: 'Eve'});
    const benId = (await db.user.findUniqueOrThrow({where: {email: 'ben@example.test'}, select: {id: true}})).id;
    await db.workspaceMember.create({data: {workspaceId: ws, userId: benId, role: 'member'}});
    board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Roadmap', lanes: ['To do', 'Done']})).json.board.id;
    [todo, done] = (await ann.get(`/site-api/boards/${board}`)).json.lanes.map((l: J) => l.id);
    card = (await ann.post(`/site-api/lanes/${todo}/cards`, {titles: ['Fix login']})).json.items[0].id;
  });

  const feed = (who: Browser, b = board, before = '') => who.get(`/site-api/boards/${b}/activity${before ? `?before=${before}` : ''}`);

  it('lists what happened, newest first, with names, the card title and both list names; no comment text, no email', async () => {
    await ann.post(`/site-api/cards/${card}/move`, {laneId: done, afterId: null});
    await ann.post(`/site-api/cards/${card}/comments`, {body: 'A very private remark'});
    const res = await feed(ben);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const [comment, moved] = res.json.items;
    expect(comment).toMatchObject({kind: 'comment.created', card: {id: card, title: 'Fix login'}});
    expect(moved).toMatchObject({kind: 'card.moved', card: {id: card, title: 'Fix login'}, from: 'To do', to: 'Done', away: false, here: false});
    expect(typeof moved.actor).toBe('string');
    expect(res.json.items.some((i: J) => i.kind === 'card.created')).toBe(true);
    const body = JSON.stringify(res.json);
    expect(body).not.toContain('A very private remark');
    expect(body).not.toContain('@example.test');
    expect(body).not.toContain('"meta"');
  });

  it('a card moved to another board is "a card" here, and the other board shows only its own list', async () => {
    const other = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Secret', lanes: ['Inbox'], visibility: 'private'})).json.board.id;
    const inbox = (await ann.get(`/site-api/boards/${other}`)).json.lanes[0].id;
    expect((await ann.post(`/site-api/cards/${card}/move-to-board`, {boardId: other, laneId: inbox})).status).toBe(200);

    const away = (await feed(ben)).json.items.find((i: J) => i.kind === 'card.moved');
    expect(away).toMatchObject({card: null, away: true, here: false, to: null, from: null});
    expect(JSON.stringify((await feed(ben)).json)).not.toContain('Inbox');

    const here = (await feed(ann, other)).json.items.find((i: J) => i.kind === 'card.moved');
    expect(here).toMatchObject({card: {id: card, title: 'Fix login'}, here: true, away: false, from: null, to: 'Inbox'});
  });

  it('pages by keyset: 30, then the rest, no row twice', async () => {
    await ann.post(`/site-api/lanes/${todo}/cards`, {titles: Array.from({length: 20}, (_, i) => `A${i}`)});
    await ann.post(`/site-api/lanes/${todo}/cards`, {titles: Array.from({length: 20}, (_, i) => `B${i}`)});
    const first = (await feed(ann)).json;
    expect(first.items).toHaveLength(BOARD_ACTIVITY_PAGE);
    expect(first.next).toBe(first.items.at(-1).id);
    const second = (await feed(ann, board, first.next)).json;
    expect(second.items.length).toBeGreaterThan(0);
    const ids = [...first.items, ...second.items].map((i: J) => BigInt(i.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort((a, b) => (a > b ? -1 : 1)));
    expect(second.next).toBeNull();
  });

  it('is a 404 for another workspace, a bad id and a private board without a seat; signed out a 401', async () => {
    for (const res of [await feed(eve), await eve.get('/site-api/boards/abc/activity'), await eve.get('/site-api/boards/999999999/activity')]) {
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.json)).not.toContain('Fix login');
    }
    const secret = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Secret', lanes: ['To do'], visibility: 'private'})).json.board.id;
    expect((await feed(ben, secret)).status).toBe(404);
    expect((await feed(ann, secret)).status).toBe(200);
    expect((await feed(new Browser(app))).status).toBe(401);
  });

  it('ignores a bad "before" instead of failing', async () => {
    for (const before of ['abc', '-1', '1e9', '99999999999999999999999']) {
      const res = await feed(ann, board, before);
      expect(res.status, before).toBe(200);
    }
  });
});
