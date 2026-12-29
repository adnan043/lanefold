import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {watchersToTell} from '../../src/server/card-watch';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

type J = Record<string, any>;

/** Board watch (docs/product/features/board-watch.md): the toggle, who is told, who is not (real Postgres). */
describe.skipIf(!DATABASE_URL)('board watch (integration, real Postgres)', () => {
  let ann: Browser; // owner of A, the actor
  let cat: Browser; // member of A, watches the board
  let vic: Browser; // viewer in A
  let bob: Browser; // another workspace
  let dee: Browser; // member of A, loses access in some tests
  let wsA: number;
  let boardA: number;
  let laneA: number;
  let laneB: number;
  let card: number;
  let annId: number;
  let catId: number;
  let deeId: number;

  const ids = async (email: string) => (await db.user.findUniqueOrThrow({where: {email}, select: {id: true}})).id;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.71');
    cat = await signedIn(app, 'cat@example.test', undefined, '203.0.113.72');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.73');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.74');
    dee = await signedIn(app, 'dee@example.test', undefined, '203.0.113.75');
    wsA = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    await bob.post('/site-api/workspaces', {name: 'Beta'});
    annId = await ids('ann@example.test');
    catId = await ids('cat@example.test');
    deeId = await ids('dee@example.test');
    await db.workspaceMember.createMany({
      data: [
        {workspaceId: wsA, userId: catId, role: 'member'},
        {workspaceId: wsA, userId: await ids('vic@example.test'), role: 'viewer'},
        {workspaceId: wsA, userId: deeId, role: 'member'},
      ],
    });
    boardA = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Roadmap', lanes: ['To do', 'Doing']})).json.board.id;
    const lanes = (await ann.get(`/site-api/boards/${boardA}`)).json.lanes;
    laneA = lanes[0].id;
    laneB = lanes[1].id;
    card = (await ann.post(`/site-api/lanes/${laneA}/cards`, {title: 'Watched'})).json.items[0].id;
  });

  const watch = (who: Browser, on: boolean, board = boardA) => who.request('PUT', `/site-api/boards/${board}/watch`, {watching: on});
  const boardRead = async (who: Browser) => (await who.get(`/site-api/boards/${boardA}`)).json as J;
  const heard = (userId: number, kind?: string) => db.notification.count({where: {userId, ...(kind ? {kind} : {})}});

  it('watch, unwatch and repeat: idempotent, and the board read says watching for the viewer only', async () => {
    expect((await boardRead(cat)).board.watching).toBe(false);
    const on = await watch(cat, true);
    expect(on.status).toBe(200);
    expect(on.json).toEqual({watching: true});
    expect((await watch(cat, true)).status).toBe(200);
    expect(await db.boardWatcher.count({where: {boardId: boardA, userId: catId}})).toBe(1);
    expect((await db.boardWatcher.findFirstOrThrow({where: {boardId: boardA, userId: catId}})).workspaceId).toBe(wsA);
    expect((await boardRead(cat)).board.watching).toBe(true);
    expect((await boardRead(ann)).board.watching).toBe(false); // someone else's flag is not mine
    const off = await watch(cat, false);
    expect(off.json).toEqual({watching: false});
    expect((await watch(cat, false)).status).toBe(200);
    expect(await db.boardWatcher.count({where: {boardId: boardA}})).toBe(0);
    expect((await boardRead(cat)).board.watching).toBe(false);
  });

  it('refuses a body that is not {watching: boolean}', async () => {
    expect((await cat.request('PUT', `/site-api/boards/${boardA}/watch`, {watching: 'yes'})).status).toBe(422);
    expect((await cat.request('PUT', `/site-api/boards/${boardA}/watch`, {})).status).toBe(422);
    expect(await db.boardWatcher.count()).toBe(0);
  });

  it('a viewer may watch; another workspace, a missing board and a signed-out visitor may not', async () => {
    expect((await watch(vic, true)).status).toBe(200);
    expect((await watch(bob, true)).status).toBe(404);
    expect((await watch(bob, false)).status).toBe(404);
    expect((await watch(ann, true, 99_999_999)).status).toBe(404);
    expect((await watch(new Browser(app, '203.0.113.79'), true)).status).toBe(401);
    expect(await db.boardWatcher.count()).toBe(1); // the viewer only
  });

  it('a private board without a seat answers 404', async () => {
    expect((await ann.request('PATCH', `/site-api/boards/${boardA}`, {visibility: 'private'})).status).toBe(200);
    expect((await watch(dee, true)).status).toBe(404);
    expect(await db.boardWatcher.count()).toBe(0);
  });

  it('refuses the read-only demo admin (D11)', async () => {
    const demo = await signedIn(app, 'demo@example.test', undefined, '203.0.113.76');
    const demoId = await ids('demo@example.test');
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: demoId, role: 'member'}});
    const role = await db.role.upsert({
      where: {slug: 'demo-read-only'},
      create: {slug: 'demo-read-only', name: 'Demo (read-only)', description: 'The store preview demo admin.'},
      update: {},
      select: {id: true},
    });
    await db.userRole.create({data: {userId: demoId, roleId: role.id}});
    expect((await demo.get(`/site-api/boards/${boardA}`)).status).toBe(200); // reading still works
    const res = await watch(demo, true);
    expect(res.status).toBe(403);
    expect(res.json.error).toBe('forbidden');
    expect(await db.boardWatcher.count()).toBe(0);
  });

  it("another member's comment, new card and move reach the board watcher once, even when they also watch the card", async () => {
    await watch(cat, true);
    await cat.request('PUT', `/site-api/cards/${card}/watch`); // also watches this card: still one notification each
    await db.notification.deleteMany({});

    expect((await ann.post(`/site-api/cards/${card}/comments`, {body: 'On it', mentions: []})).status).toBe(201);
    expect(await heard(catId, 'comment')).toBe(1);

    expect((await ann.post(`/site-api/cards/${card}/move`, {laneId: laneB})).status).toBe(200);
    expect(await heard(catId, 'card_moved')).toBe(1);

    const added = await ann.post(`/site-api/lanes/${laneA}/cards`, {titles: ['One', 'Two', 'Three']});
    expect(added.status).toBe(201);
    // One notification for the whole add, pointing at its first card.
    expect(await heard(catId, 'card_created')).toBe(1);
    const note = await db.notification.findFirstOrThrow({where: {userId: catId, kind: 'card_created'}, select: {cardId: true, boardId: true, actorId: true}});
    expect(note).toEqual({cardId: added.json.items[0].id, boardId: boardA, actorId: annId});

    // A card cat did not watch before: watching the board is enough.
    const other = added.json.items[1].id;
    expect((await ann.request('PATCH', `/site-api/cards/${other}/details`, {completed: true})).status).toBe(200);
    expect(await db.notification.count({where: {userId: catId, kind: 'card_done', cardId: other}})).toBe(1);

    // The actor is never told about their own actions.
    expect(await heard(annId)).toBe(0);
  });

  it('your own actions on a board you watch never notify you', async () => {
    await watch(cat, true);
    await db.notification.deleteMany({});
    await cat.post(`/site-api/cards/${card}/comments`, {body: 'Mine', mentions: []});
    await cat.post(`/site-api/cards/${card}/move`, {laneId: laneB});
    await cat.post(`/site-api/lanes/${laneA}/cards`, {title: 'My card'});
    expect(await heard(catId)).toBe(0);
  });

  it('removed from the workspace: the watch row goes and nothing more arrives', async () => {
    await watch(dee, true);
    expect((await ann.delete(`/site-api/workspaces/${wsA}/members/${deeId}`)).status).toBe(200);
    expect(await db.boardWatcher.count({where: {userId: deeId}})).toBe(0);
    await ann.post(`/site-api/cards/${card}/comments`, {body: 'After', mentions: []});
    await ann.post(`/site-api/lanes/${laneA}/cards`, {title: 'Later'});
    expect(await heard(deeId)).toBe(0);
  });

  it('a board made private without them stops notifications; a removed seat drops the watch', async () => {
    await watch(dee, true);
    expect((await ann.request('PATCH', `/site-api/boards/${boardA}`, {visibility: 'private'})).status).toBe(200);
    await db.notification.deleteMany({});
    await ann.post(`/site-api/cards/${card}/comments`, {body: 'Private now', mentions: []});
    await ann.post(`/site-api/cards/${card}/move`, {laneId: laneB});
    expect(await heard(deeId)).toBe(0);

    // Given a seat, they hear again; the seat removed, the watch is dropped with their other traces.
    expect((await ann.request('PUT', `/site-api/boards/${boardA}/members/${deeId}`, {role: 'member'})).status).toBe(200);
    await ann.post(`/site-api/cards/${card}/move`, {laneId: laneA});
    expect(await heard(deeId, 'card_moved')).toBe(1);
    expect((await ann.delete(`/site-api/boards/${boardA}/members/${deeId}`)).status).toBe(200);
    expect(await db.boardWatcher.count({where: {userId: deeId}})).toBe(0);
  });

  it('an archived board notifies no one who only watches the board', async () => {
    await watch(cat, true);
    expect(await watchersToTell(db, {workspaceId: wsA, boardId: boardA, cardId: card}, annId)).toEqual([catId]);
    expect((await ann.request('PATCH', `/site-api/boards/${boardA}`, {archived: true})).status).toBe(200);
    expect(await watchersToTell(db, {workspaceId: wsA, boardId: boardA, cardId: card}, annId)).toEqual([]);
    // Watching it stays possible (reading an archived board is allowed) and still tells no one.
    expect((await watch(vic, true)).status).toBe(200);
    expect(await watchersToTell(db, {workspaceId: wsA, boardId: boardA, cardId: card}, annId)).toEqual([]);
  });

  it('repeated adds by one actor leave ONE unread card_created per watcher per board; read it and the next add notifies again', async () => {
    await watch(cat, true);
    await db.notification.deleteMany({});
    for (let i = 0; i < 5; i++) expect((await ann.post(`/site-api/lanes/${laneA}/cards`, {title: `Add ${i}`})).status).toBe(201);
    expect(await heard(catId, 'card_created')).toBe(1);
    // Another actor is another notice.
    await dee.post(`/site-api/lanes/${laneA}/cards`, {title: 'By dee'});
    expect(await heard(catId, 'card_created')).toBe(2);
    // Once read, the next add by the same actor is new news.
    await db.notification.updateMany({where: {userId: catId}, data: {readAt: new Date()}});
    await ann.post(`/site-api/lanes/${laneA}/cards`, {title: 'After reading'});
    expect(await heard(catId, 'card_created')).toBe(3);
  });

  it('watch notices never use up the hourly budget of a mention or an assignment', async () => {
    await watch(cat, true);
    await db.notification.deleteMany({});
    // 20 single adds and 20 moves by ann: watch notices for cat, from one actor (the per-actor cap is 20).
    for (let i = 0; i < 20; i++) expect((await ann.post(`/site-api/lanes/${laneA}/cards`, {title: `Card ${i}`})).status).toBe(201);
    for (let i = 0; i < 20; i++) expect((await ann.post(`/site-api/cards/${card}/move`, {laneId: i % 2 === 0 ? laneB : laneA})).status).toBe(200);
    // Merged into ONE card_created, then 19 moves: the per-actor cap of 20 for watch notices is reached.
    expect(await heard(catId, 'card_created')).toBe(1);
    expect(await heard(catId, 'card_moved')).toBe(19);
    // The mention still arrives, and so does an assignment.
    expect((await ann.post(`/site-api/cards/${card}/comments`, {body: 'Over to you @cat', mentions: [catId]})).status).toBe(201);
    expect(await heard(catId, 'mentioned')).toBe(1);
    expect((await ann.request('PUT', `/site-api/cards/${card}/members/${catId}`)).status).toBe(200);
    expect(await heard(catId, 'assigned')).toBe(1);
    // Watch kinds stay capped among themselves: the 21st watch notice from ann is dropped.
    expect(await heard(catId, 'comment')).toBe(0);
  });

  it("a card's own followers come first when more than 100 people would be told", async () => {
    const many = Array.from({length: 105}, (_, i) => ({email: `w${i}@example.test`, name: `W${i}`, passwordHash: 'x', status: 'active'}));
    await db.user.createMany({data: many});
    const people = await db.user.findMany({where: {email: {startsWith: 'w', endsWith: '@example.test'}}, select: {id: true}, orderBy: {id: 'asc'}});
    expect(people.length).toBe(105);
    await db.workspaceMember.createMany({data: people.map(p => ({workspaceId: wsA, userId: p.id, role: 'member'}))});
    await db.boardWatcher.createMany({data: people.map(p => ({boardId: boardA, userId: p.id, workspaceId: wsA}))});
    // The card's own follower has the highest id of all: a plain ORDER BY user_id would cut them.
    const late = people[people.length - 1]!.id;
    await db.cardWatcher.create({data: {cardId: card, userId: late}});
    const told = await watchersToTell(db, {workspaceId: wsA, boardId: boardA, cardId: card}, annId);
    expect(told.length).toBe(100);
    expect(told[0]).toBe(late);
  });

  it('the board watch of another board does not leak into this one', async () => {
    const other = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Other'})).json.board.id;
    await watch(cat, true, other);
    await db.notification.deleteMany({});
    await ann.post(`/site-api/cards/${card}/move`, {laneId: laneB});
    await ann.post(`/site-api/lanes/${laneA}/cards`, {title: 'Elsewhere'});
    expect(await heard(catId)).toBe(0);
  });
});
