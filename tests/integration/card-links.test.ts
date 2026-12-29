import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

type J = Record<string, any>;

/** Card links (docs/product/features/card-links.md): relates / duplicates, who may, what an outsider sees (real Postgres). */
describe.skipIf(!DATABASE_URL)('card links (integration, real Postgres)', () => {
  let ann: Browser; // owner of Alpha
  let cat: Browser; // member of Alpha
  let vic: Browser; // viewer in Alpha
  let bob: Browser; // another workspace
  let wsA: number;
  let boardA: number;
  let boardB: number;
  let laneA: number;
  let laneB: number;
  let one: number;
  let two: number;
  let three: number;
  let bobCard: number;

  const ids = async (email: string) => (await db.user.findUniqueOrThrow({where: {email}, select: {id: true}})).id;
  const newCard = async (who: Browser, lane: number, title: string) => (await who.post(`/site-api/lanes/${lane}/cards`, {title})).json.items[0].id as number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.61');
    cat = await signedIn(app, 'cat@example.test', undefined, '203.0.113.62');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.63');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.64');
    wsA = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    const wsB = (await bob.post('/site-api/workspaces', {name: 'Beta'})).json.workspace.id;
    await db.workspaceMember.createMany({
      data: [
        {workspaceId: wsA, userId: await ids('cat@example.test'), role: 'member'},
        {workspaceId: wsA, userId: await ids('vic@example.test'), role: 'viewer'},
      ],
    });
    boardA = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Roadmap', lanes: ['To do', 'Doing']})).json.board.id;
    boardB = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Secret plans', lanes: ['Ideas']})).json.board.id;
    laneA = (await ann.get(`/site-api/boards/${boardA}`)).json.lanes[0].id;
    laneB = (await ann.get(`/site-api/boards/${boardB}`)).json.lanes[0].id;
    one = await newCard(ann, laneA, 'Dark mode');
    two = await newCard(ann, laneA, 'Theme picker');
    three = await newCard(ann, laneB, 'Hidden launch');
    const bobBoard = (await bob.post(`/site-api/workspaces/${wsB}/boards`, {name: 'Bobs', lanes: ['Q']})).json.board.id;
    bobCard = await newCard(bob, (await bob.get(`/site-api/boards/${bobBoard}`)).json.lanes[0].id, 'Bob card');
  });

  const link = (who: Browser, from: number, to: unknown, kind: unknown = 'relates') => who.post(`/site-api/cards/${from}/links`, {cardId: to, kind});
  const linksOf = async (who: Browser, id: number) => (await who.get(`/site-api/cards/${id}/links`)).json as J;
  const rows = () => db.cardLink.findMany({orderBy: {id: 'asc'}, select: {cardId: true, linkedCardId: true, kind: true}});

  it('adds a relates link that both cards show, stored once with the lower id first', async () => {
    const res = await link(cat, two, one);
    expect(res.status).toBe(201);
    expect(res.json.link).toMatchObject({kind: 'relates', card: {id: one, title: 'Dark mode', boardId: boardA, boardName: 'Roadmap', laneName: 'To do', completed: false, archived: false}});
    expect(await rows()).toEqual([{cardId: Math.min(one, two), linkedCardId: Math.max(one, two), kind: 'relates'}]);
    const fromOne = await linksOf(ann, one);
    expect(fromOne.links).toHaveLength(1);
    expect(fromOne.links[0]).toMatchObject({kind: 'relates', card: {id: two, title: 'Theme picker'}});
    expect(fromOne.canWrite).toBe(true);
    expect((await linksOf(vic, one)).canWrite).toBe(false);
  });

  it('duplicates reads "duplicates" on one card and "duplicated_by" on the other; duplicated_by stores the same row', async () => {
    expect((await link(ann, one, two, 'duplicates')).status).toBe(201);
    expect((await linksOf(ann, one)).links[0].kind).toBe('duplicates');
    expect((await linksOf(ann, two)).links[0].kind).toBe('duplicated_by');
    expect(await rows()).toEqual([{cardId: one, linkedCardId: two, kind: 'duplicates'}]);
    const id = (await linksOf(ann, one)).links[0].id;
    expect((await ann.delete(`/site-api/cards/${one}/links/${id}`)).status).toBe(200);
    expect((await link(ann, one, two, 'duplicated_by')).status).toBe(201);
    expect(await rows()).toEqual([{cardId: two, linkedCardId: one, kind: 'duplicates'}]);
    expect((await linksOf(ann, one)).links[0].kind).toBe('duplicated_by');
  });

  it('refuses a pair linked twice, whatever the kind or direction, and a link to itself', async () => {
    expect((await link(ann, one, two)).status).toBe(201);
    for (const [from, to, kind] of [[one, two, 'relates'], [two, one, 'relates'], [two, one, 'duplicates'], [one, two, 'duplicated_by']] as const) {
      const res = await link(ann, from, to, kind);
      expect(res.status, `${from}->${to} ${kind}`).toBe(409);
      expect(res.json.error).toBe('already_linked');
    }
    expect((await link(ann, one, one)).status).toBe(422);
    expect(await rows()).toHaveLength(1);
    // Two at once: the pair key lets one through.
    await db.cardLink.deleteMany({});
    const both = await Promise.all([link(ann, one, two), link(cat, two, one, 'duplicates')]);
    expect(both.map(r => r.status).sort()).toEqual([201, 409]);
    expect(await rows()).toHaveLength(1);
  });

  it('validates the body: never a blocks link', async () => {
    for (const kind of ['blocks', '', 1, null]) expect((await link(ann, one, two, kind)).status, String(kind)).toBe(422);
    for (const to of ['2', 0, -1, null, 1.5]) expect((await link(ann, one, to)).status, String(to)).toBe(422);
    expect(await rows()).toHaveLength(0);
  });

  it('removes a link from either card (a writer only); the other card loses it too; activity on both cards, ids only', async () => {
    await link(ann, one, two);
    const id = (await linksOf(ann, one)).links[0].id;
    expect((await vic.delete(`/site-api/cards/${two}/links/${id}`)).status).toBe(403);
    expect((await bob.delete(`/site-api/cards/${two}/links/${id}`)).status).toBe(404);
    expect((await cat.delete(`/site-api/cards/${three}/links/${id}`)).status).toBe(404); // not a link of that card
    expect((await cat.delete(`/site-api/cards/${two}/links/${id}`)).status).toBe(200);
    expect((await linksOf(ann, one)).links).toEqual([]);
    expect((await cat.delete(`/site-api/cards/${two}/links/${id}`)).status).toBe(404);
    const acts = await db.activity.findMany({where: {kind: {startsWith: 'card.link_'}}, orderBy: {id: 'asc'}, select: {cardId: true, kind: true, meta: true}});
    expect(acts.map(a => [a.cardId, a.kind])).toEqual([
      [one, 'card.link_added'],
      [two, 'card.link_added'],
      [two, 'card.link_removed'],
      [one, 'card.link_removed'],
    ]);
    expect(JSON.stringify(acts.map(a => a.meta))).not.toMatch(/Dark mode|Theme picker/);
  });

  it('bumps both boards so the open panels refresh: both cards come back in their board deltas', async () => {
    const revA = (await ann.get(`/site-api/boards/${boardA}`)).json.board.rev;
    const revB = (await ann.get(`/site-api/boards/${boardB}`)).json.board.rev;
    expect((await link(ann, one, three)).status).toBe(201);
    expect((await ann.get(`/site-api/boards/${boardA}/changes?since=${revA}`)).json.cards.map((c: J) => c.id)).toContain(one);
    expect((await ann.get(`/site-api/boards/${boardB}/changes?since=${revB}`)).json.cards.map((c: J) => c.id)).toContain(three);
  });

  it('authorization: a viewer 403, another workspace 404 both ways, signed out 401, a missing card 404', async () => {
    expect((await link(vic, one, two)).status).toBe(403);
    expect((await link(bob, one, two)).status).toBe(404);
    expect((await link(ann, one, bobCard)).status).toBe(404); // cross-workspace never
    expect((await link(bob, bobCard, one)).status).toBe(404);
    expect((await link(ann, one, 99_999_999)).status).toBe(404);
    expect((await link(new Browser(app, '203.0.113.69'), one, two)).status).toBe(401);
    expect((await new Browser(app, '203.0.113.69').get(`/site-api/cards/${one}/links`)).status).toBe(401);
    expect((await bob.get(`/site-api/cards/${one}/links`)).status).toBe(404);
    expect((await vic.get(`/site-api/cards/${one}/links`)).status).toBe(200);
    expect(await rows()).toHaveLength(0);
  });

  it('a link to a card on a private board shows as "can\'t open" (no title, number or board) to someone without a seat', async () => {
    await ann.request('PATCH', `/site-api/boards/${boardB}`, {cardNumbers: true});
    expect((await link(ann, one, three)).status).toBe(201);
    expect((await ann.request('PATCH', `/site-api/boards/${boardB}`, {visibility: 'private'})).status).toBe(200);
    // Cat can't read board B now: she can't link to its cards either.
    expect((await link(cat, two, three)).status).toBe(404);
    const seen = await linksOf(cat, one);
    expect(seen.links).toHaveLength(1);
    expect(seen.links[0].card).toBeNull();
    const text = JSON.stringify(seen);
    expect(text).not.toMatch(/Hidden launch|Secret plans|Ideas/);
    expect(text).not.toContain(`"id":${three}`);
    // The owner (workspace owner) sees it in full; a seat brings it back for cat.
    expect((await linksOf(ann, one)).links[0].card).toMatchObject({id: three, title: 'Hidden launch', boardName: 'Secret plans'});
    await db.boardMember.create({data: {boardId: boardB, userId: await ids('cat@example.test'), workspaceId: wsA, role: 'viewer'}});
    expect((await linksOf(cat, one)).links[0].card).toMatchObject({id: three, title: 'Hidden launch'});
  });

  it('archived: the link stays with an archived flag; deleted (the workspace goes): the links go with the cards', async () => {
    await link(ann, one, two);
    expect((await ann.post(`/site-api/cards/${two}/archive`)).status).toBe(200);
    expect((await linksOf(ann, one)).links[0].card).toMatchObject({id: two, archived: true});
    // A deleted card takes its links with it (the foreign key's cascade).
    await db.card.delete({where: {id: two}});
    expect(await rows()).toHaveLength(0);
    expect((await linksOf(ann, one)).links).toEqual([]);
  });

  it('an archived card can no longer be linked from (404), but may be linked to', async () => {
    expect((await ann.post(`/site-api/cards/${two}/archive`)).status).toBe(200);
    expect((await link(ann, two, one)).status).toBe(404);
    expect((await link(ann, one, two)).status).toBe(201);
  });

  it('caps links per card', async () => {
    const many = [] as number[];
    for (let i = 0; i < 50; i++) many.push(i);
    const cards = await db.card.findFirstOrThrow({where: {id: one}, select: {workspaceId: true, boardId: true, laneId: true}});
    const made = await db.card.createManyAndReturn({
      data: many.map(i => ({workspaceId: cards.workspaceId, boardId: cards.boardId, laneId: cards.laneId, title: `n${i}`, position: `a${String(i).padStart(3, '0')}`})),
      select: {id: true},
    });
    await db.cardLink.createMany({data: made.map(m => ({workspaceId: wsA, cardId: Math.min(one, m.id), linkedCardId: Math.max(one, m.id), kind: 'relates'}))});
    const res = await link(ann, one, two);
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('link_limit');
  });

  it('refuses the read-only demo admin on add and remove (D11); reading still works', async () => {
    await link(ann, one, two);
    const id = (await linksOf(ann, one)).links[0].id;
    const demo = await signedIn(app, 'demo@example.test', undefined, '203.0.113.66');
    const demoId = await ids('demo@example.test');
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: demoId, role: 'admin'}});
    const role = await db.role.upsert({
      where: {slug: 'demo-read-only'},
      create: {slug: 'demo-read-only', name: 'Demo (read-only)', description: 'The store preview demo admin.'},
      update: {},
      select: {id: true},
    });
    await db.userRole.create({data: {userId: demoId, roleId: role.id}});
    expect((await demo.get(`/site-api/cards/${one}/links`)).status).toBe(200);
    const add = await link(demo, one, three);
    expect(add.status).toBe(403);
    expect(add.json.error).toBe('forbidden');
    expect((await demo.delete(`/site-api/cards/${one}/links/${id}`)).status).toBe(403);
    expect(await rows()).toHaveLength(1);
  });

  it('never sends an email address', async () => {
    await link(cat, one, two, 'duplicates');
    for (const who of [ann, cat, vic]) expect(JSON.stringify(await linksOf(who, one))).not.toMatch(/@example\.test/);
  });
});
