import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

/** "Show card numbers", a board setting on PATCH /boards/:id (Trello-like board UI, real Postgres). */
describe.skipIf(!DATABASE_URL)('board card numbers setting (integration, real Postgres)', () => {
  let ann: Browser; // workspace owner (board admin)
  let bob: Browser; // another workspace
  let cat: Browser; // member of Ann's workspace, not a board admin
  let vic: Browser; // viewer of Ann's workspace
  let ws: number;
  let board: number;

  const stored = async () => (await db.board.findUniqueOrThrow({where: {id: board}, select: {cardNumbers: true}})).cardNumbers;
  const patch = (who: Browser, body: unknown, id = board) => who.request('PATCH', `/site-api/boards/${id}`, body);

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.81');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.82');
    cat = await signedIn(app, 'cat@example.test', undefined, '203.0.113.83');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.84');
    ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    await bob.post('/site-api/workspaces', {name: 'Beta'});
    await db.workspaceMember.create({data: {workspaceId: ws, userId: await userId('cat@example.test'), role: 'member'}});
    await db.workspaceMember.create({data: {workspaceId: ws, userId: await userId('vic@example.test'), role: 'viewer'}});
    board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Ops', lanes: ['To do']})).json.board.id;
  });

  it('is off for a new board, and the board answer says so', async () => {
    expect(await stored()).toBe(false);
    expect((await ann.get(`/site-api/boards/${board}`)).json.board.cardNumbers).toBe(false);
  });

  it('a board admin turns it on and off; the board answer and the change feed carry it', async () => {
    const before = (await ann.get(`/site-api/boards/${board}`)).json.board.rev as string;
    expect((await patch(ann, {cardNumbers: true})).status).toBe(200);
    expect(await stored()).toBe(true);
    expect((await ann.get(`/site-api/boards/${board}`)).json.board.cardNumbers).toBe(true);
    // Another open copy of the board learns it from the poll (the rev moved).
    const delta = (await cat.get(`/site-api/boards/${board}/changes?since=${before}`)).json;
    expect(delta.board.cardNumbers).toBe(true);
    expect((await patch(ann, {cardNumbers: false})).status).toBe(200);
    expect(await stored()).toBe(false);
  });

  it('refuses anything but true or false (422), changing nothing', async () => {
    for (const bad of ['true', 1, null, {}, []]) expect((await patch(ann, {cardNumbers: bad})).status, JSON.stringify(bad)).toBe(422);
    expect(await stored()).toBe(false);
  });

  it('a member who is not a board admin and a viewer are refused (403), changing nothing', async () => {
    for (const who of [cat, vic]) expect((await patch(who, {cardNumbers: true})).status).toBe(403);
    expect(await stored()).toBe(false);
  });

  it("another workspace's user gets 404 and signed-out gets 401", async () => {
    expect((await patch(bob, {cardNumbers: true})).status).toBe(404);
    expect((await bob.get(`/site-api/boards/${board}`)).status).toBe(404);
    const anon = new Browser(app, '203.0.113.89');
    expect((await patch(anon, {cardNumbers: true})).status).toBe(401);
    expect(await stored()).toBe(false);
  });
});
