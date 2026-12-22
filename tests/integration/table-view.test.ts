import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {TABLE_CARDS} from '../../src/server/routes/card-fields';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

type J = Record<string, any>;

/**
 * The Table view's one route, `GET /boards/:id/field-values` (docs/product/features/table-view.md): the board's fields
 * and its open cards' values; access in the query (another workspace, a private board without a seat → 404); a seated
 * guest reads it; bounded, with `partial` when the bound is hit (real Postgres).
 */
describe.skipIf(!DATABASE_URL)('table view field values (integration, real Postgres)', () => {
  let ann: Browser;
  let ben: Browser;
  let eve: Browser;
  let ws: number;
  let board: number;
  let lane: number;
  let card: number;
  let card2: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.61');
    ben = await signedIn(app, 'ben@example.test', undefined, '203.0.113.62');
    eve = await signedIn(app, 'eve@example.test', undefined, '203.0.113.63');
    ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    await eve.post('/site-api/workspaces', {name: 'Eve'});
    const benId = (await db.user.findUniqueOrThrow({where: {email: 'ben@example.test'}, select: {id: true}})).id;
    await db.workspaceMember.create({data: {workspaceId: ws, userId: benId, role: 'member'}});
    board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Roadmap', lanes: ['To do']})).json.board.id;
    lane = (await ann.get(`/site-api/boards/${board}`)).json.lanes[0].id;
    const items = (await ann.post(`/site-api/lanes/${lane}/cards`, {titles: ['One', 'Two']})).json.items;
    [card, card2] = items.map((c: J) => c.id);
  });

  const read = (who: Browser, b = board) => who.get(`/site-api/boards/${b}/field-values`);

  it("answers the board's fields in order and every open card's values, private and not cached", async () => {
    expect((await read(ann)).json).toMatchObject({fields: [], values: {}, partial: false});
    const pts = (await ann.post(`/site-api/boards/${board}/fields`, {name: 'Points', type: 'number'})).json.field;
    const size = (await ann.post(`/site-api/boards/${board}/fields`, {name: 'Size', type: 'dropdown', options: [{name: 'S', colorHex: '#22aa55'}]})).json.field;
    const done = (await ann.post(`/site-api/boards/${board}/fields`, {name: 'Done', type: 'checkbox'})).json.field;
    const opt = size.options[0].id;
    await ann.request('PUT', `/site-api/cards/${card}/fields/${pts.id}`, {value: 5});
    await ann.request('PUT', `/site-api/cards/${card}/fields/${size.id}`, {value: opt});
    await ann.request('PUT', `/site-api/cards/${card2}/fields/${done.id}`, {value: true});

    const res = await read(ben);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.json.fields.map((f: J) => f.name)).toEqual(['Points', 'Size', 'Done']);
    expect(res.json.fields[1].options).toEqual([{id: opt, name: 'S', colorHex: '#22AA55'}]);
    expect(res.json.values).toEqual({[card]: {[pts.id]: 5, [size.id]: opt}, [card2]: {[done.id]: true}});
    expect(res.json.partial).toBe(false);
    expect(typeof res.json.rev).toBe('string');

    // An archived card's values never come.
    await ann.post(`/site-api/cards/${card2}/archive`);
    expect(Object.keys((await read(ann)).json.values)).toEqual([String(card)]);
  });

  it('is a 404 for another workspace, a bad id, and signed out a 401', async () => {
    await ann.post(`/site-api/boards/${board}/fields`, {name: 'Points', type: 'number'});
    for (const res of [await read(eve), await eve.get('/site-api/boards/abc/field-values'), await eve.get('/site-api/boards/999999999/field-values')]) {
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.json)).not.toContain('Points');
    }
    expect((await read(new Browser(app))).status).toBe(401);
  });

  it('a private board is a 404 without a seat; a seated guest from outside reads it', async () => {
    const secret = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Secret', lanes: ['To do'], visibility: 'private'})).json.board.id;
    await ann.post(`/site-api/boards/${secret}/fields`, {name: 'Hidden', type: 'text'});
    const r = await read(ben, secret);
    expect(r.status).toBe(404);
    expect(JSON.stringify(r.json)).not.toContain('Hidden');

    const eveId = (await db.user.findUniqueOrThrow({where: {email: 'eve@example.test'}, select: {id: true}})).id;
    expect((await read(eve, secret)).status).toBe(404);
    await db.boardMember.create({data: {boardId: secret, userId: eveId, workspaceId: ws, role: 'member'}});
    const seated = await read(eve, secret);
    expect(seated.status).toBe(200);
    expect(seated.json.fields.map((f: J) => f.name)).toEqual(['Hidden']);
    // The seat is for that board only.
    expect((await read(eve)).status).toBe(404);
  });

  it('a read-only viewer reads it too (the table shows plain text)', async () => {
    const benId = (await db.user.findUniqueOrThrow({where: {email: 'ben@example.test'}, select: {id: true}})).id;
    await db.workspaceMember.update({where: {workspaceId_userId: {workspaceId: ws, userId: benId}}, data: {role: 'viewer'}});
    expect((await read(ben)).status).toBe(200);
  });

  it(`is bounded to ${TABLE_CARDS} cards' worth of values and says partial, every card whole`, async () => {
    const f1 = (await ann.post(`/site-api/boards/${board}/fields`, {name: 'A', type: 'text'})).json.field.id as number;
    const f2 = (await ann.post(`/site-api/boards/${board}/fields`, {name: 'B', type: 'text'})).json.field.id as number;
    const laneRow = await db.lane.findUniqueOrThrow({where: {id: lane}, select: {workspaceId: true}});
    // Cards in bulk (the API adds at most a few per call): one past the bound, each with a value in both fields.
    const extra = TABLE_CARDS + 1 - 2;
    await db.card.createMany({data: Array.from({length: extra}, (_, i) => ({boardId: board, laneId: lane, workspaceId: laneRow.workspaceId, title: `Bulk ${i}`, position: `z${String(i).padStart(5, '0')}`}))});
    const ids = (await db.card.findMany({where: {boardId: board}, select: {id: true}, orderBy: {id: 'asc'}})).map(c => c.id);
    expect(ids).toHaveLength(TABLE_CARDS + 1);
    await db.cardFieldValue.createMany({data: ids.flatMap(cardId => [f1, f2].map(fieldId => ({cardId, fieldId, workspaceId: laneRow.workspaceId, textValue: 'x'})))});

    const res = await read(ann);
    expect(res.status).toBe(200);
    expect(res.json.partial).toBe(true);
    const got = Object.values(res.json.values) as Record<string, string>[];
    expect(got).toHaveLength(TABLE_CARDS);
    expect(got.every(v => Object.keys(v).length === 2)).toBe(true);
    expect(res.json.values[String(ids.at(-1))]).toBeUndefined();
  });
});
