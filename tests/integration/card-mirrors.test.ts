import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

type J = Record<string, any>;

/** Mirror cards (docs/product/features/card-links.md): a card of board A shown on board B (real Postgres). */
describe.skipIf(!DATABASE_URL)('mirror cards (integration, real Postgres)', () => {
  let ann: Browser; // owner of Alpha
  let cat: Browser; // member of Alpha
  let vic: Browser; // viewer in Alpha
  let bob: Browser; // another workspace
  let gus: Browser; // a guest: a seat on board B only
  let wsA: number;
  let boardA: number;
  let boardB: number;
  let laneA: number;
  let laneB1: number;
  let laneB2: number;
  let card: number;
  let catId: number;
  let bobBoard: number;
  let bobLane: number;

  const ids = async (email: string) => (await db.user.findUniqueOrThrow({where: {email}, select: {id: true}})).id;
  const newCard = async (who: Browser, lane: number, title: string) => (await who.post(`/site-api/lanes/${lane}/cards`, {title})).json.items[0].id as number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.71');
    cat = await signedIn(app, 'cat@example.test', undefined, '203.0.113.72');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.73');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.74');
    gus = await signedIn(app, 'gus@example.test', undefined, '203.0.113.75');
    wsA = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    const wsB = (await bob.post('/site-api/workspaces', {name: 'Beta'})).json.workspace.id;
    catId = await ids('cat@example.test');
    await db.workspaceMember.createMany({
      data: [
        {workspaceId: wsA, userId: catId, role: 'member'},
        {workspaceId: wsA, userId: await ids('vic@example.test'), role: 'viewer'},
      ],
    });
    boardA = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Source board', lanes: ['Backlog']})).json.board.id;
    boardB = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Team board', lanes: ['This week', 'Next week']})).json.board.id;
    laneA = (await ann.get(`/site-api/boards/${boardA}`)).json.lanes[0].id;
    [laneB1, laneB2] = (await ann.get(`/site-api/boards/${boardB}`)).json.lanes.map((l: J) => l.id);
    card = await newCard(ann, laneA, 'Launch plan');
    await db.boardMember.create({data: {boardId: boardB, userId: await ids('gus@example.test'), workspaceId: wsA, role: 'member'}});
    bobBoard = (await bob.post(`/site-api/workspaces/${wsB}/boards`, {name: 'Bobs', lanes: ['Q']})).json.board.id;
    bobLane = (await bob.get(`/site-api/boards/${bobBoard}`)).json.lanes[0].id;
  });

  const mirror = (who: Browser, id = card, boardId: unknown = boardB, laneId: unknown = laneB1) => who.post(`/site-api/cards/${id}/mirrors`, {boardId, laneId});
  const boardRead = async (who: Browser, id = boardB) => (await who.get(`/site-api/boards/${id}`)).json as J;
  const mirrorIds = async () => (await db.cardMirror.findMany({orderBy: {id: 'asc'}, select: {id: true}})).map(m => m.id);
  const source = async () => db.card.findUniqueOrThrow({where: {id: card}, select: {boardId: true, laneId: true, position: true}});

  it('shows the source card on the other board with its live face; the source panel lists "Mirrored on"', async () => {
    const before = await source();
    const res = await mirror(cat);
    expect(res.status).toBe(201);
    expect(res.json.mirror).toMatchObject({boardId: boardB, boardName: 'Team board', laneName: 'This week'});
    // The source never moves.
    expect(await source()).toEqual(before);
    // Its live title and labels: change them on board A, read board B.
    await ann.request('PATCH', `/site-api/cards/${card}`, {title: 'Launch plan v2'});
    const label = (await ann.post(`/site-api/boards/${boardA}/labels`, {name: 'Urgent', colorHex: '#E5484D'})).json.label.id;
    expect((await ann.request('PUT', `/site-api/cards/${card}/labels/${label}`)).status).toBe(200);
    const b = await boardRead(cat);
    expect(b.mirrors).toHaveLength(1);
    expect(b.mirrors[0]).toMatchObject({laneId: laneB1, source: {cardId: card, boardId: boardA, boardName: 'Source board', card: {id: card, title: 'Launch plan v2', laneId: laneB1, labels: [{id: label, name: 'Urgent'}]}}});
    // A mirror is no card of board B: not in its lanes' cards, counts or numbers.
    expect((b.lanes as J[]).flatMap(l => l.cards)).toEqual([]);
    expect((b.lanes as J[]).map(l => l.cardCount)).toEqual([0, 0]);
    const panel = (await ann.get(`/site-api/cards/${card}/links`)).json as J;
    expect(panel.mirrors).toEqual([{id: b.mirrors[0].id, boardId: boardB, boardName: 'Team board', laneName: 'This week'}]);
  });

  it('a viewer on B who can\'t read A sees "a card you can\'t open": no source data in the board read or the delta', async () => {
    expect((await ann.request('PATCH', `/site-api/boards/${boardA}`, {visibility: 'private'})).status).toBe(200);
    expect((await mirror(ann)).status).toBe(201);
    for (const who of [gus, cat]) {
      const b = await boardRead(who);
      expect(b.mirrors).toHaveLength(1);
      expect(b.mirrors[0].source).toBeNull();
      const text = JSON.stringify(b);
      expect(text).not.toMatch(/Launch plan|Source board|Backlog/);
      expect(text).not.toContain(`"cardId":${card}`);
    }
    const rev = (await boardRead(gus)).board.rev;
    expect((await ann.request('PATCH', `/site-api/boards/${boardB}`, {name: 'Team board!'})).status).toBe(200);
    const delta = (await gus.get(`/site-api/boards/${boardB}/changes?since=${rev}`)).json as J;
    expect(delta.mirrors).toHaveLength(1);
    expect(delta.mirrors[0].source).toBeNull();
    expect(JSON.stringify(delta)).not.toMatch(/Launch plan|Source board|Backlog/);
    // The lane page never carries mirrors.
    const page = (await gus.get(`/site-api/lanes/${laneB1}/cards?after=`)).json as J;
    expect(JSON.stringify(page)).not.toMatch(/Launch plan|Source board/);
    // The owner sees it in full.
    expect((await boardRead(ann)).mirrors[0].source.card.title).toBe('Launch plan');
  });

  it('moves only the mirror: another list, the top, after another mirror; the source stays; the delta carries it', async () => {
    const other = await newCard(ann, laneA, 'Other');
    const m1 = (await mirror(ann)).json;
    expect((await mirror(ann, other, boardB, laneB2)).status).toBe(201);
    const [id1, id2] = await mirrorIds();
    expect(m1.mirror.id).toBe(id1);
    const before = await source();
    const rev = (await boardRead(cat)).board.rev;
    // To the second list, at its end (after the other mirror).
    const moved = await cat.post(`/site-api/mirrors/${id1}/move`, {laneId: laneB2});
    expect(moved.status).toBe(200);
    expect(moved.json.laneId).toBe(laneB2);
    let b = await boardRead(cat);
    expect((b.mirrors as J[]).map(m => [m.id, m.laneId])).toEqual([[id2, laneB2], [id1, laneB2]]);
    // To the top of that list.
    expect((await cat.post(`/site-api/mirrors/${id1}/move`, {laneId: laneB2, afterId: null})).status).toBe(200);
    b = await boardRead(cat);
    expect((b.mirrors as J[]).map(m => m.id)).toEqual([id1, id2]);
    // After the other one again.
    expect((await cat.post(`/site-api/mirrors/${id1}/move`, {laneId: laneB2, afterId: id2})).status).toBe(200);
    expect(((await boardRead(cat)).mirrors as J[]).map(m => m.id)).toEqual([id2, id1]);
    expect(await source()).toEqual(before);
    const delta = (await ann.get(`/site-api/boards/${boardB}/changes?since=${rev}`)).json as J;
    expect((delta.mirrors as J[]).find(m => m.id === id1)!.laneId).toBe(laneB2);
    // A stale neighbour, a list of another board, a bad body.
    expect((await cat.post(`/site-api/mirrors/${id1}/move`, {laneId: laneB1, afterId: id2})).status).toBe(409);
    expect((await cat.post(`/site-api/mirrors/${id1}/move`, {laneId: laneA})).status).toBe(422);
    expect((await cat.post(`/site-api/mirrors/${id1}/move`, {laneId: 'x'})).status).toBe(422);
  });

  it('removes only the mirror; the card stays; activity on the source card holds ids only', async () => {
    await mirror(ann);
    const [id] = await mirrorIds();
    expect((await cat.delete(`/site-api/mirrors/${id}`)).status).toBe(200);
    expect(await mirrorIds()).toEqual([]);
    expect((await boardRead(cat)).mirrors).toEqual([]);
    expect(await db.card.count({where: {id: card, archivedAt: null}})).toBe(1);
    expect((await cat.delete(`/site-api/mirrors/${id}`)).status).toBe(404);
    const acts = await db.activity.findMany({where: {kind: {startsWith: 'card.mirror_'}}, orderBy: {id: 'asc'}, select: {cardId: true, boardId: true, kind: true, meta: true}});
    expect(acts.map(a => [a.cardId, a.boardId, a.kind])).toEqual([
      [card, boardA, 'card.mirror_added'],
      [card, boardA, 'card.mirror_removed'],
    ]);
    expect(JSON.stringify(acts)).not.toMatch(/Team board|Launch plan/);
  });

  it('a mirror create bumps the mirror board: open copies get it through the delta', async () => {
    const rev = (await boardRead(cat)).board.rev;
    await mirror(ann);
    const delta = (await cat.get(`/site-api/boards/${boardB}/changes?since=${rev}`)).json as J;
    expect(delta.mirrors).toHaveLength(1);
    expect(delta.mirrors[0].source.card.title).toBe('Launch plan');
    // Nothing changed: the poll answer carries no mirrors key at all (no extra work).
    const quiet = (await cat.get(`/site-api/boards/${boardB}/changes?since=${delta.rev}`)).json as J;
    expect(quiet.mirrors).toBeUndefined();
  });

  it('source archived: the mirror hides (and comes back on restore); source deleted or board gone: the mirror goes', async () => {
    await mirror(ann);
    expect((await ann.post(`/site-api/cards/${card}/archive`)).status).toBe(200);
    expect((await boardRead(cat)).mirrors).toEqual([]);
    expect((await ann.post(`/site-api/cards/${card}/restore`)).status).toBe(200);
    expect((await boardRead(cat)).mirrors).toHaveLength(1);
    // An archived source board hides it too.
    expect((await ann.request('PATCH', `/site-api/boards/${boardA}`, {archived: true})).status).toBe(200);
    expect((await boardRead(cat)).mirrors).toEqual([]);
    expect((await ann.request('PATCH', `/site-api/boards/${boardA}`, {archived: false})).status).toBe(200);
    // Deleted card: cascade.
    await db.card.delete({where: {id: card}});
    expect(await mirrorIds()).toEqual([]);
    // Deleted mirror board: cascade.
    const again = await newCard(ann, laneA, 'Again');
    expect((await mirror(ann, again)).status).toBe(201);
    await db.board.delete({where: {id: boardB}});
    expect(await mirrorIds()).toEqual([]);
  });

  it('refuses: the card\'s own board, a list of another board, twice on one board, an archived source', async () => {
    expect((await mirror(ann, card, boardA, laneA)).status).toBe(422);
    expect((await mirror(ann, card, boardB, laneA)).status).toBe(422);
    expect((await mirror(ann, card, boardB, 'x')).status).toBe(422);
    expect((await mirror(ann)).status).toBe(201);
    const twice = await mirror(ann, card, boardB, laneB2);
    expect(twice.status).toBe(409);
    expect(twice.json.error).toBe('already_mirrored');
    const other = await newCard(ann, laneA, 'Archived one');
    await ann.post(`/site-api/cards/${other}/archive`);
    expect((await mirror(ann, other)).status).toBe(404);
    expect(await mirrorIds()).toHaveLength(1);
  });

  it('who may: read A and write B; a viewer of B 403; another workspace 404; signed out 401', async () => {
    expect((await mirror(vic)).status).toBe(403); // vic reads A but only views B
    expect((await mirror(bob)).status).toBe(404);
    expect((await mirror(ann, card, bobBoard, bobLane)).status).toBe(404); // never across workspaces
    expect((await mirror(new Browser(app, '203.0.113.79'))).status).toBe(401);
    // Gus writes B but can't read A: the source is a 404 to him.
    expect((await mirror(gus)).status).toBe(404);
    expect((await mirror(cat)).status).toBe(201);
    const [id] = await mirrorIds();
    expect((await vic.post(`/site-api/mirrors/${id}/move`, {laneId: laneB2})).status).toBe(403);
    expect((await vic.delete(`/site-api/mirrors/${id}`)).status).toBe(403);
    expect((await bob.post(`/site-api/mirrors/${id}/move`, {laneId: laneB2})).status).toBe(404);
    expect((await bob.delete(`/site-api/mirrors/${id}`)).status).toBe(404);
    expect((await new Browser(app, '203.0.113.79').delete(`/site-api/mirrors/${id}`)).status).toBe(401);
    // Gus writes B: he may move and remove the mirror even though he can't open its card.
    expect((await gus.post(`/site-api/mirrors/${id}/move`, {laneId: laneB2})).status).toBe(200);
    expect((await gus.delete(`/site-api/mirrors/${id}`)).status).toBe(200);
  });

  it('a read-only seat on a PRIVATE source may not mirror its card out, even to a board it writes (AUTHZ-01)', async () => {
    // Source board private; cat is seated on it as a VIEWER (reads, cannot write), but is a full member of
    // the target board B. Mirroring would re-expose the private card to B's members, so it must be refused —
    // exactly as moving/copying it is (card-move-board.ts). A writer on the source (the owner) still may.
    expect((await ann.request('PATCH', `/site-api/boards/${boardA}`, {visibility: 'private'})).status).toBe(200);
    await db.boardMember.create({data: {boardId: boardA, userId: catId, workspaceId: wsA, role: 'viewer'}});
    expect((await cat.get(`/site-api/boards/${boardA}`)).status).toBe(200); // cat can READ the private source
    const leak = await mirror(cat); // ...but not re-share it
    expect(leak.status).toBe(403);
    expect(leak.json.error).toBe('forbidden');
    expect(await mirrorIds()).toEqual([]); // nothing leaked
    expect((await mirror(ann)).status).toBe(201); // a writer on the source still may
  });

  it('refuses the read-only demo admin on create, move and remove (D11)', async () => {
    await mirror(ann);
    const [id] = await mirrorIds();
    const demo = await signedIn(app, 'demo@example.test', undefined, '203.0.113.76');
    const demoId = await ids('demo@example.test');
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: demoId, role: 'admin'}});
    const role = await db.role.upsert({
      where: {slug: 'demo-read-only'},
      create: {slug: 'demo-read-only', name: 'Demo (read-only)', description: 'The store preview demo admin.'},
      update: {},
      select: {id: true},
    });
    await db.userRole.create({data: {userId: demoId, roleId: role.id}});
    expect((await boardRead(demo)).mirrors).toHaveLength(1); // reading still works
    const other = await newCard(ann, laneA, 'Other');
    for (const res of [await mirror(demo, other), await demo.post(`/site-api/mirrors/${id}/move`, {laneId: laneB2}), await demo.delete(`/site-api/mirrors/${id}`)]) {
      expect(res.status).toBe(403);
      expect(res.json.error).toBe('forbidden');
    }
    expect(await mirrorIds()).toEqual([id]);
    expect((await db.cardMirror.findUniqueOrThrow({where: {id}, select: {laneId: true}})).laneId).toBe(laneB1);
  });

  it('a source moved onto the mirror\'s board deletes that mirror (never a card twice on one board)', async () => {
    await mirror(ann);
    const third = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Third', lanes: ['T']})).json.board.id as number;
    const laneC = (await boardRead(ann, third)).lanes[0].id as number;
    expect((await mirror(ann, card, third, laneC)).status).toBe(201);
    const res = await ann.post(`/site-api/cards/${card}/move-to-board`, {boardId: boardB, laneId: laneB2});
    expect(res.status).toBe(200);
    // The row on the target board is gone (in the move's own transaction); the mirror on the third board stays.
    expect((await db.cardMirror.findMany({where: {cardId: card}, select: {boardId: true}})).map(m => m.boardId)).toEqual([third]);
    const b = await boardRead(ann);
    expect(b.mirrors).toEqual([]);
    expect(((await ann.get(`/site-api/cards/${card}/links`)).json.mirrors as J[]).map(m => m.boardId)).toEqual([third]);
  });

  it('a change to the source card bumps every board mirroring it: the mirror\'s delta carries the new face (live)', async () => {
    await mirror(ann);
    const other = await newCard(ann, laneA, 'Not mirrored');
    const rev = BigInt((await boardRead(cat)).board.rev);
    // A card without mirrors changes: board B is not bumped.
    expect((await ann.request('PATCH', `/site-api/cards/${other}`, {title: 'Still not mirrored'})).status).toBe(200);
    expect(BigInt((await boardRead(cat)).board.rev)).toBe(rev);
    // The source is renamed on board A: board B's rev goes up after the answer, and its delta has the new title.
    expect((await ann.request('PATCH', `/site-api/cards/${card}`, {title: 'Launch plan v3'})).status).toBe(200);
    expect(BigInt((await boardRead(cat)).board.rev)).toBeGreaterThan(rev);
    const delta = (await cat.get(`/site-api/boards/${boardB}/changes?since=${rev}`)).json as J;
    expect(delta.mirrors).toHaveLength(1);
    expect(delta.mirrors[0].source.card.title).toBe('Launch plan v3');
  });

  it('mirror add and remove stamp the source card: its own board\'s delta carries it ("Mirrored on" refreshes)', async () => {
    let rev = (await boardRead(ann, boardA)).board.rev;
    expect((await mirror(ann)).status).toBe(201);
    let delta = (await ann.get(`/site-api/boards/${boardA}/changes?since=${rev}`)).json as J;
    expect((delta.cards as J[]).map(c => c.id)).toContain(card);
    rev = delta.rev;
    const [id] = await mirrorIds();
    expect((await cat.delete(`/site-api/mirrors/${id}`)).status).toBe(200);
    delta = (await ann.get(`/site-api/boards/${boardA}/changes?since=${rev}`)).json as J;
    expect((delta.cards as J[]).map(c => c.id)).toContain(card);
  });

  it('caps the boards per card under a lock: two creates at 19 leave exactly 20', async () => {
    const made = await db.board.createManyAndReturn({data: Array.from({length: 21}, (_, i) => ({workspaceId: wsA, name: `M${i}`})), select: {id: true}});
    const lanes = await db.lane.createManyAndReturn({data: made.map(b => ({workspaceId: wsA, boardId: b.id, name: 'L', position: 'a0'})), select: {id: true, boardId: true}});
    await db.cardMirror.createMany({data: lanes.slice(0, 19).map(l => ({workspaceId: wsA, cardId: card, boardId: l.boardId, laneId: l.id, position: 'a0'}))});
    const [x, y] = [lanes[19]!, lanes[20]!];
    const res = await Promise.all([mirror(ann, card, x.boardId, x.id), mirror(cat, card, y.boardId, y.id)]);
    expect(res.map(r => r.status).sort()).toEqual([201, 409]);
    expect(res.find(r => r.status === 409)!.json.error).toBe('mirror_limit');
    expect(await db.cardMirror.count({where: {cardId: card}})).toBe(20);
  });

  it('an archived list on B hides its mirrors', async () => {
    await mirror(ann);
    expect((await ann.post(`/site-api/lanes/${laneB1}/archive`)).status).toBe(200);
    expect((await boardRead(ann)).mirrors).toEqual([]);
  });

  it('caps mirrors per board', async () => {
    const lane = await db.lane.findUniqueOrThrow({where: {id: laneA}, select: {workspaceId: true, boardId: true}});
    const made = await db.card.createManyAndReturn({
      data: Array.from({length: 100}, (_, i) => ({workspaceId: lane.workspaceId, boardId: lane.boardId, laneId: laneA, title: `n${i}`, position: `b${String(i).padStart(3, '0')}`})),
      select: {id: true},
    });
    await db.cardMirror.createMany({data: made.map((m, i) => ({workspaceId: wsA, cardId: m.id, boardId: boardB, laneId: laneB1, position: `a${String(i).padStart(3, '0')}`}))});
    const res = await mirror(ann);
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('mirror_limit');
    expect((await boardRead(ann)).mirrors).toHaveLength(100);
  });

  it('never sends an email address', async () => {
    await ann.request('PUT', `/site-api/cards/${card}/members/${catId}`);
    await mirror(ann);
    const b = await boardRead(cat);
    expect(b.mirrors[0].source.card.members).toEqual([{id: catId, name: 'cat'}]);
    for (const who of [ann, cat, vic, gus]) expect(JSON.stringify(await boardRead(who))).not.toMatch(/@example\.test/);
  });
});
