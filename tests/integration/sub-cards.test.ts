import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {SUB_CARDS_PER_PARENT} from '../../src/server/sub-cards';
import {runRecurringCards} from '../../src/server/jobs/recurring-cards';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

type J = Record<string, any>;

/** Sub-cards (docs/product/features/sub-cards.md): add, remove, convert, rules, progress, who may (real Postgres). */
describe.skipIf(!DATABASE_URL)('sub-cards (integration, real Postgres)', () => {
  let ann: Browser; // owner of Alpha
  let cat: Browser; // member of Alpha
  let vic: Browser; // viewer in Alpha
  let bob: Browser; // another workspace
  let wsA: number;
  let boardA: number;
  let boardB: number;
  let laneA: number;
  let laneA2: number;
  let laneB: number;
  let parent: number;
  let one: number;
  let two: number;
  let other: number; // on board B
  let bobCard: number;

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
    wsA = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    const wsB = (await bob.post('/site-api/workspaces', {name: 'Beta'})).json.workspace.id;
    await db.workspaceMember.createMany({
      data: [
        {workspaceId: wsA, userId: await ids('cat@example.test'), role: 'member'},
        {workspaceId: wsA, userId: await ids('vic@example.test'), role: 'viewer'},
      ],
    });
    boardA = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Roadmap', lanes: ['To do', 'Doing']})).json.board.id;
    boardB = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Other', lanes: ['Ideas']})).json.board.id;
    const lanes = (await ann.get(`/site-api/boards/${boardA}`)).json.lanes;
    laneA = lanes[0].id;
    laneA2 = lanes[1].id;
    laneB = (await ann.get(`/site-api/boards/${boardB}`)).json.lanes[0].id;
    parent = await newCard(ann, laneA, 'Launch');
    one = await newCard(ann, laneA2, 'Write copy');
    two = await newCard(ann, laneA2, 'Pick photo');
    other = await newCard(ann, laneB, 'Elsewhere');
    const bobBoard = (await bob.post(`/site-api/workspaces/${wsB}/boards`, {name: 'Bobs', lanes: ['Q']})).json.board.id;
    bobCard = await newCard(bob, (await bob.get(`/site-api/boards/${bobBoard}`)).json.lanes[0].id, 'Bob card');
  });

  const add = (who: Browser, to: number, payload: J) => who.post(`/site-api/cards/${to}/sub-cards`, payload);
  const panel = async (who: Browser, id: number) => (await who.get(`/site-api/cards/${id}/sub-cards`)).json as J;
  const parentOf = async (id: number) => (await db.card.findUniqueOrThrow({where: {id}, select: {parentCardId: true}})).parentCardId;
  const faceOf = (board: J, id: number) => board.lanes.flatMap((l: J) => l.cards).find((c: J) => c.id === id);

  it('makes a new sub-card at the bottom of the parent list, and links an existing card of the board', async () => {
    const made = await add(cat, parent, {title: '  Draft the FAQ '});
    expect(made.status).toBe(201);
    expect(made.json.subCard).toMatchObject({title: 'Draft the FAQ', laneId: laneA, laneName: 'To do', completed: false, archived: false});
    const newId = made.json.subCard.id;
    expect(await parentOf(newId)).toBe(parent);
    // A real card: numbered, in the list's count, followed by its maker, with its card.created row.
    const row = await db.card.findUniqueOrThrow({where: {id: newId}, select: {number: true, boardId: true, laneId: true, createdBy: true}});
    expect(row).toMatchObject({boardId: boardA, laneId: laneA, createdBy: await ids('cat@example.test')});
    expect(row.number).toBeGreaterThan(0);
    expect(await db.cardWatcher.count({where: {cardId: newId}})).toBe(1);
    expect((await db.lane.findUniqueOrThrow({where: {id: laneA}, select: {cardCount: true}})).cardCount).toBe(2);

    const linked = await add(cat, parent, {cardId: one});
    expect(linked.status).toBe(201);
    expect(linked.json.subCard).toMatchObject({id: one, title: 'Write copy', laneName: 'Doing'});
    const p = await panel(ann, parent);
    expect(p.parent).toBeNull();
    expect(p.subCards.map((s: J) => s.id)).toEqual([newId, one]);
    expect([p.done, p.total, p.max, p.canWrite]).toEqual([0, 2, SUB_CARDS_PER_PARENT, true]);
    const child = await panel(vic, one);
    expect(child.parent).toMatchObject({id: parent, title: 'Launch', completed: false, archived: false});
    expect(child.canWrite).toBe(false);
    // Activity on both cards, ids only.
    const acts = await db.activity.findMany({where: {kind: {startsWith: 'card.subcard'}}, orderBy: {id: 'asc'}, select: {cardId: true, kind: true, meta: true}});
    expect(acts).toContainEqual({cardId: parent, kind: 'card.subcard_added', meta: {subCardId: one}});
    expect(acts).toContainEqual({cardId: one, kind: 'card.subcard_parent_set', meta: {parentId: parent}});
  });

  it('shows progress on the parent face and a parent mark on the sub-card, in the board read and the delta', async () => {
    await add(ann, parent, {cardId: one});
    await add(ann, parent, {cardId: two});
    let board = (await ann.get(`/site-api/boards/${boardA}`)).json;
    expect(faceOf(board, parent)).toMatchObject({subTotal: 2, subDone: 0, parentId: null});
    expect(faceOf(board, one)).toMatchObject({parentId: parent, subTotal: 0});
    const rev = board.board.rev;
    // A sub-card completed by the plain card route: the parent comes back in the delta with its new progress.
    expect((await cat.request('PATCH', `/site-api/cards/${one}`, {completed: true})).status).toBe(200);
    let delta = (await ann.get(`/site-api/boards/${boardA}/changes?since=${rev}`)).json;
    expect(delta.cards.map((c: J) => c.id).sort()).toEqual([parent, one].sort());
    expect(delta.cards.find((c: J) => c.id === parent)).toMatchObject({subTotal: 2, subDone: 1});
    // Archived: not counted (the link stays), in the delta too.
    const rev2 = delta.rev;
    expect((await cat.post(`/site-api/cards/${two}/archive`)).status).toBe(200);
    delta = (await ann.get(`/site-api/boards/${boardA}/changes?since=${rev2}`)).json;
    expect(delta.cards.find((c: J) => c.id === parent)).toMatchObject({subTotal: 1, subDone: 1});
    expect(await parentOf(two)).toBe(parent);
    board = (await ann.get(`/site-api/boards/${boardA}`)).json;
    expect(faceOf(board, parent)).toMatchObject({subTotal: 1, subDone: 1});
    const p = await panel(ann, parent);
    expect([p.done, p.total, p.subCards.length]).toEqual([1, 1, 2]);
  });

  it('keeps one level, one board and the card itself out', async () => {
    expect((await add(ann, parent, {cardId: one})).status).toBe(201);
    // A sub-card can't have sub-cards.
    const deeper = await add(ann, one, {cardId: two});
    expect([deeper.status, deeper.json.error]).toEqual([409, 'is_sub_card']);
    expect((await add(ann, one, {title: 'Nested'})).json.error).toBe('is_sub_card');
    // A card with sub-cards can't become one.
    const up = await add(ann, two, {cardId: parent});
    expect([up.status, up.json.error]).toEqual([409, 'has_sub_cards']);
    // Already a sub-card (of this parent or another).
    expect((await add(ann, parent, {cardId: one})).json.error).toBe('has_parent');
    expect((await add(ann, two, {cardId: one})).json.error).toBe('has_parent');
    // Itself, another board, another workspace, a missing card: the same 422 on cardId.
    for (const cardId of [two, other, bobCard, 2_147_483_000]) {
      const res = await add(ann, two, {cardId});
      expect(res.status, String(cardId)).toBe(422);
      expect(res.json.fields).toHaveProperty('cardId');
    }
    expect(await parentOf(other)).toBeNull();
    // Bad bodies.
    for (const payload of [{}, {title: ''}, {title: 'x'.repeat(201)}, {title: 'a', cardId: one}, {cardId: '3'}]) expect((await add(ann, parent, payload)).status).toBe(422);
  });

  it(`caps a parent at ${SUB_CARDS_PER_PARENT} sub-cards, also under parallel adds`, async () => {
    const rows = Array.from({length: SUB_CARDS_PER_PARENT - 2}, (_, i) => ({
      workspaceId: wsA, boardId: boardA, laneId: laneA2, title: `Sub ${i}`, position: `b${String(i).padStart(3, '0')}`, parentCardId: parent,
    }));
    await db.card.createMany({data: rows});
    // Two left: five at once, two win.
    const results = await Promise.all(Array.from({length: 5}, (_, i) => add(ann, parent, {title: `Race ${i}`})));
    expect(results.filter(r => r.status === 201)).toHaveLength(2);
    expect(results.filter(r => r.status === 409).every(r => r.json.error === 'sub_card_limit')).toBe(true);
    expect(await db.card.count({where: {parentCardId: parent}})).toBe(SUB_CARDS_PER_PARENT);
    expect((await add(ann, parent, {cardId: one})).json.error).toBe('sub_card_limit');
  });

  it('two parents racing for one card: one wins, the other gets has_parent', async () => {
    const results = await Promise.all([add(ann, parent, {cardId: two}), add(cat, one, {cardId: two})]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    expect([parent, one]).toContain(await parentOf(two));
  });

  it('removes a sub-card (it stays where it is) and puts it back (Undo)', async () => {
    await add(ann, parent, {cardId: one});
    const rev = (await ann.get(`/site-api/boards/${boardA}`)).json.board.rev;
    const res = await cat.delete(`/site-api/cards/${parent}/sub-cards/${one}`);
    expect(res.status).toBe(200);
    expect(await parentOf(one)).toBeNull();
    expect((await db.card.findUniqueOrThrow({where: {id: one}, select: {laneId: true, archivedAt: true}}))).toEqual({laneId: laneA2, archivedAt: null});
    // The delta carries both: the parent (stamped) with no progress, the card without its mark.
    const delta = (await ann.get(`/site-api/boards/${boardA}/changes?since=${rev}`)).json;
    expect(delta.cards.find((c: J) => c.id === parent)).toMatchObject({subTotal: 0});
    expect(delta.cards.find((c: J) => c.id === one)).toMatchObject({parentId: null});
    // Not its sub-card (any more), another parent's, unknown: 404.
    expect((await cat.delete(`/site-api/cards/${parent}/sub-cards/${one}`)).status).toBe(404);
    expect((await cat.delete(`/site-api/cards/${two}/sub-cards/${one}`)).status).toBe(404);
    expect((await add(cat, parent, {cardId: one})).status).toBe(201);
    expect(await parentOf(one)).toBe(parent);
    const kinds = (await db.activity.findMany({where: {cardId: parent, kind: {startsWith: 'card.subcard'}}, orderBy: {id: 'asc'}, select: {kind: true}})).map(a => a.kind);
    expect(kinds).toEqual(['card.subcard_added', 'card.subcard_removed', 'card.subcard_added']);
  });

  it('converts a checklist item into a sub-card in one transaction (counters follow)', async () => {
    const list = (await ann.post(`/site-api/cards/${parent}/checklists`, {title: 'Steps'})).json;
    const listId = list.checklist?.id ?? list.id;
    const items = (await ann.post(`/site-api/checklists/${listId}/items`, {texts: ['Book the venue', 'Send invites']})).json.items;
    await ann.request('PATCH', `/site-api/checklist-items/${items[0].id}`, {done: true});
    const res = await cat.post(`/site-api/checklist-items/${items[0].id}/to-sub-card`, {});
    expect(res.status).toBe(201);
    expect(res.json.subCard).toMatchObject({title: 'Book the venue', laneId: laneA, completed: true});
    expect(await parentOf(res.json.subCard.id)).toBe(parent);
    expect(await db.checklistItem.count({where: {id: items[0].id}})).toBe(0);
    expect(await db.card.findUniqueOrThrow({where: {id: parent}, select: {checklistTotal: true, checklistDone: true}})).toEqual({checklistTotal: 1, checklistDone: 0});
    // Once only: the item is gone.
    expect((await cat.post(`/site-api/checklist-items/${items[0].id}/to-sub-card`, {})).status).toBe(404);
    // A sub-card's item can't become a sub-sub-card: refused, and the item stays.
    const subList = (await ann.post(`/site-api/cards/${res.json.subCard.id}/checklists`, {title: 'Inner'})).json;
    const inner = (await ann.post(`/site-api/checklists/${subList.checklist?.id ?? subList.id}/items`, {texts: ['Deep']})).json.items[0];
    const refused = await ann.post(`/site-api/checklist-items/${inner.id}/to-sub-card`, {});
    expect([refused.status, refused.json.error]).toEqual([409, 'is_sub_card']);
    expect(await db.checklistItem.count({where: {id: inner.id}})).toBe(1);
    // A viewer, another workspace.
    expect((await vic.post(`/site-api/checklist-items/${items[1].id}/to-sub-card`, {})).status).toBe(403);
    // Another workspace: the same 404 as an item that does not exist (no oracle on item ids).
    const outsider = await bob.post(`/site-api/checklist-items/${items[1].id}/to-sub-card`, {});
    const missing = await bob.post(`/site-api/checklist-items/2147483000/to-sub-card`, {});
    expect([outsider.status, outsider.json]).toEqual([missing.status, missing.json]);
    expect(outsider.status).toBe(404);
  });

  it('a move to another board unlinks the card from its parent and frees its own sub-cards, with the parent stamped', async () => {
    await add(ann, parent, {cardId: one});
    await add(ann, parent, {cardId: two});
    const rev = (await ann.get(`/site-api/boards/${boardA}`)).json.board.rev;
    expect((await ann.post(`/site-api/cards/${one}/move-to-board`, {boardId: boardB, laneId: laneB})).status).toBe(200);
    expect(await parentOf(one)).toBeNull();
    expect(await parentOf(two)).toBe(parent);
    let delta = (await ann.get(`/site-api/boards/${boardA}/changes?since=${rev}`)).json;
    expect(delta.removed).toContain(one);
    expect(delta.cards.find((c: J) => c.id === parent)).toMatchObject({subTotal: 1});
    // The parent itself moves: its remaining sub-card stays here, freed.
    const rev2 = delta.rev;
    expect((await ann.post(`/site-api/cards/${parent}/move-to-board`, {boardId: boardB, laneId: laneB})).status).toBe(200);
    expect(await parentOf(two)).toBeNull();
    delta = (await ann.get(`/site-api/boards/${boardA}/changes?since=${rev2}`)).json;
    expect(delta.cards.find((c: J) => c.id === two)).toMatchObject({parentId: null});
    const acts = await db.activity.findMany({where: {kind: {startsWith: 'card.subcard'}, meta: {path: ['reason'], equals: 'moved_board'}}, select: {cardId: true, kind: true}});
    expect(acts).toEqual(
      expect.arrayContaining([
        {cardId: parent, kind: 'card.subcard_removed'},
        {cardId: one, kind: 'card.subcard_parent_unset'},
        {cardId: two, kind: 'card.subcard_parent_unset'},
        {cardId: parent, kind: 'card.subcard_removed'},
      ])
    );
  });

  it('a copied card copies no parent and no sub-cards', async () => {
    await add(ann, parent, {cardId: one});
    const copyChild = await ann.post(`/site-api/cards/${one}/copy-to-board`, {boardId: boardA, laneId: laneA});
    expect(copyChild.status).toBe(201);
    expect(await parentOf(copyChild.json.cardId)).toBeNull();
    const copyParent = await ann.post(`/site-api/cards/${parent}/copy-to-board`, {boardId: boardA, laneId: laneA});
    expect(await db.card.count({where: {parentCardId: copyParent.json.cardId}})).toBe(0);
  });

  it('authorization: a viewer 403, another workspace 404, signed out 401, an archived parent 404', async () => {
    await add(ann, parent, {cardId: one});
    const anon = new Browser(app, '203.0.113.79');
    expect((await anon.get(`/site-api/cards/${parent}/sub-cards`)).status).toBe(401);
    expect((await add(anon, parent, {title: 'x'})).status).toBe(401);
    expect((await anon.delete(`/site-api/cards/${parent}/sub-cards/${one}`)).status).toBe(401);
    expect((await panel(vic, parent)).canWrite).toBe(false);
    expect((await add(vic, parent, {title: 'x'})).status).toBe(403);
    expect((await add(vic, parent, {cardId: two})).status).toBe(403);
    expect((await vic.delete(`/site-api/cards/${parent}/sub-cards/${one}`)).status).toBe(403);
    expect((await bob.get(`/site-api/cards/${parent}/sub-cards`)).status).toBe(404);
    expect((await add(bob, parent, {title: 'x'})).status).toBe(404);
    expect((await bob.delete(`/site-api/cards/${parent}/sub-cards/${one}`)).status).toBe(404);
    // Bob can't pull Alpha's card under his own either.
    expect((await add(bob, bobCard, {cardId: two})).status).toBe(422);
    expect(await parentOf(two)).toBeNull();
    await ann.post(`/site-api/cards/${parent}/archive`);
    expect((await add(ann, parent, {title: 'x'})).status).toBe(404);
    expect((await panel(ann, one)).parent).toMatchObject({id: parent, archived: true});
  });

  it('refuses the read-only demo admin on every write (D11); reading still works', async () => {
    await add(ann, parent, {cardId: one});
    const list = (await ann.post(`/site-api/cards/${parent}/checklists`, {title: 'Steps'})).json;
    const item = (await ann.post(`/site-api/checklists/${list.checklist?.id ?? list.id}/items`, {texts: ['A']})).json.items[0];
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
    expect((await demo.get(`/site-api/cards/${parent}/sub-cards`)).status).toBe(200);
    for (const res of [
      await add(demo, parent, {title: 'x'}),
      await add(demo, parent, {cardId: two}),
      await demo.delete(`/site-api/cards/${parent}/sub-cards/${one}`),
      await demo.post(`/site-api/checklist-items/${item.id}/to-sub-card`, {}),
    ]) {
      expect(res.status).toBe(403);
      expect(res.json.error).toBe('forbidden');
    }
    expect(await db.card.count({where: {parentCardId: parent}})).toBe(1);
    expect(await db.checklistItem.count({where: {id: item.id}})).toBe(1);
  });

  it('never sends an email address', async () => {
    await add(cat, parent, {cardId: one});
    for (const who of [ann, cat, vic]) expect(JSON.stringify(await panel(who, parent)) + JSON.stringify(await panel(who, one))).not.toMatch(/@example\.test/);
  });
  it('Undo after removing an ARCHIVED sub-card puts it back (an archived card of the board may be linked, not counted)', async () => {
    await add(ann, parent, {cardId: one});
    expect((await ann.post(`/site-api/cards/${one}/archive`)).status).toBe(200);
    expect((await ann.delete(`/site-api/cards/${parent}/sub-cards/${one}`)).status).toBe(200);
    const undo = await add(ann, parent, {cardId: one});
    expect(undo.status).toBe(201);
    expect(undo.json.subCard).toMatchObject({id: one, archived: true});
    expect(await parentOf(one)).toBe(parent);
    const p = await panel(ann, parent);
    expect([p.total, p.subCards.length]).toEqual([0, 1]);
  });

  it('a restored sub-card counts again, on the face and in the delta', async () => {
    await add(ann, parent, {cardId: one});
    await add(ann, parent, {cardId: two});
    await ann.post(`/site-api/cards/${one}/archive`);
    const rev = (await ann.get(`/site-api/boards/${boardA}`)).json.board.rev;
    expect(faceOf((await ann.get(`/site-api/boards/${boardA}`)).json, parent)).toMatchObject({subTotal: 1});
    expect((await ann.post(`/site-api/cards/${one}/restore`)).status).toBe(200);
    const delta = (await ann.get(`/site-api/boards/${boardA}/changes?since=${rev}`)).json;
    expect(delta.cards.find((c: J) => c.id === parent)).toMatchObject({subTotal: 2, subDone: 0});
    expect(faceOf((await ann.get(`/site-api/boards/${boardA}`)).json, parent)).toMatchObject({subTotal: 2});
  });

  it('lane pages carry the sub-card face', async () => {
    await add(ann, parent, {cardId: one});
    const page = (await ann.get(`/site-api/lanes/${laneA2}/cards`)).json;
    expect(page.items.find((c: J) => c.id === one)).toMatchObject({parentId: parent, subTotal: 0, subDone: 0});
    const first = (await ann.get(`/site-api/lanes/${laneA}/cards`)).json;
    expect(first.items.find((c: J) => c.id === parent)).toMatchObject({parentId: null, subTotal: 1, subDone: 0});
  });

  it('refuses a new or converted sub-card while the parent list is archived (the item stays)', async () => {
    const list = (await ann.post(`/site-api/cards/${parent}/checklists`, {title: 'Steps'})).json;
    const item = (await ann.post(`/site-api/checklists/${list.checklist?.id ?? list.id}/items`, {texts: ['Keep me']})).json.items[0];
    expect((await ann.post(`/site-api/lanes/${laneA}/archive`)).status).toBe(200);
    const made = await add(ann, parent, {title: 'Nope'});
    expect([made.status, made.json.error]).toEqual([409, 'lane_archived']);
    const conv = await ann.post(`/site-api/checklist-items/${item.id}/to-sub-card`, {});
    expect([conv.status, conv.json.error]).toEqual([409, 'lane_archived']);
    expect(await db.checklistItem.count({where: {id: item.id}})).toBe(1);
    expect(await db.card.count({where: {parentCardId: parent}})).toBe(0);
  });

  it('a board duplicate, a list copy and a recurring copy have no parent and no sub-cards', async () => {
    await add(ann, parent, {cardId: one});
    await add(ann, parent, {cardId: two});
    const dup = await ann.post(`/site-api/boards/${boardA}/duplicate`, {name: 'Copy', cards: true});
    expect(dup.status).toBe(201);
    const dupId = dup.json.board?.id ?? dup.json.id;
    expect(await db.card.count({where: {boardId: dupId}})).toBeGreaterThan(0);
    expect(await db.card.count({where: {boardId: dupId, parentCardId: {not: null}}})).toBe(0);
    const copy = await ann.post(`/site-api/lanes/${laneA2}/copy`, {name: 'Doing copy'});
    expect(copy.status).toBe(201);
    expect(await db.card.count({where: {boardId: boardA, title: {in: ['Write copy', 'Pick photo']}}})).toBe(4);
    expect(await db.card.count({where: {boardId: boardA, parentCardId: {not: null}}})).toBe(2);
    const plusDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    expect((await ann.request('PUT', `/site-api/cards/${one}/recurrence`, {frequency: 'daily', interval: 1, startOn: plusDays(0), endsOn: null})).status).toBe(200);
    await db.cardRecurrence.update({where: {cardId: one}, data: {nextRunOn: new Date(`${plusDays(-1)}T00:00:00.000Z`)}});
    expect(await runRecurringCards(db)).toMatchObject({created: 1});
    const repeat = await db.card.findFirstOrThrow({where: {boardId: boardA, importId: 'recurring'}, select: {parentCardId: true}});
    expect(repeat.parentCardId).toBeNull();
  });

  it('a mirror of a parent gets its new progress when a sub-card changes (its board is bumped); no "Sub-card" mark on a mirror', async () => {
    await add(ann, parent, {cardId: one});
    await ann.post(`/site-api/cards/${parent}/mirrors`, {boardId: boardB, laneId: laneB});
    await ann.post(`/site-api/cards/${one}/mirrors`, {boardId: boardB, laneId: laneB});
    const rev = BigInt((await ann.get(`/site-api/boards/${boardB}`)).json.board.rev);
    expect((await ann.request('PATCH', `/site-api/cards/${one}`, {completed: true})).status).toBe(200);
    const after = (await ann.get(`/site-api/boards/${boardB}`)).json;
    expect(BigInt(after.board.rev)).toBeGreaterThan(rev);
    const delta = (await ann.get(`/site-api/boards/${boardB}/changes?since=${rev}`)).json;
    const ofParent = delta.mirrors.find((m: J) => m.source?.cardId === parent);
    expect(ofParent.source.card).toMatchObject({subTotal: 1, subDone: 1});
    const ofChild = delta.mirrors.find((m: J) => m.source?.cardId === one);
    expect(ofChild.source.card.parentId).toBeNull();
  });

  it('deleting a board with linked cards takes them all (the self foreign key never blocks it)', async () => {
    await add(ann, parent, {cardId: one});
    await add(ann, parent, {title: 'Made'});
    await db.board.delete({where: {id: boardA}});
    expect(await db.card.count({where: {boardId: boardA}})).toBe(0);
  });

  it('a delta at the cap with parents: only changed cards count toward it, the parent still rides along', async () => {
    const board = await db.board.findUniqueOrThrow({where: {id: boardA}, select: {rev: true}});
    const next = board.rev + 1n;
    await db.card.updateMany({where: {id: parent}, data: {updatedRev: 0n}});
    await db.card.createMany({
      data: Array.from({length: 300}, (_, i) => ({
        workspaceId: wsA, boardId: boardA, laneId: laneA2, title: `Bulk ${i}`, position: `z${String(i).padStart(3, '0')}`, updatedRev: next, parentCardId: i < 3 ? parent : null,
      })),
    });
    await db.card.updateMany({where: {id: {in: [one, two]}}, data: {updatedRev: 0n}});
    await db.board.update({where: {id: boardA}, data: {rev: next}});
    const delta = (await ann.get(`/site-api/boards/${boardA}/changes?since=${board.rev}`)).json;
    expect(delta.truncated).toBe(false);
    expect(delta.cards).toHaveLength(301);
    expect(delta.cards.find((c: J) => c.id === parent)).toMatchObject({subTotal: 3});
  });
});
