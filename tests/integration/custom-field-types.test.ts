import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {copyPicks} from '../../src/server/card-copy';
import {runRecurringCards} from '../../src/server/jobs/recurring-cards';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

type J = Record<string, any>;

/** More custom field types (docs/product/features/custom-field-types.md): multi-select, URL, person (real Postgres). */
describe.skipIf(!DATABASE_URL)('custom field types (integration, real Postgres)', () => {
  let ann: Browser; // owner of Alpha
  let cat: Browser; // member of Alpha
  let vic: Browser; // viewer in Alpha
  let bob: Browser; // another workspace
  let wsA: number;
  let board: number;
  let lane: number;
  let card: number;
  let catId: number;
  let deeId: number; // member of Alpha, loses access in some tests
  let bobId: number;
  let multi: J;
  let url: J;
  let person: J;

  const ids = async (email: string) => (await db.user.findUniqueOrThrow({where: {email}, select: {id: true}})).id;
  const put = (who: Browser, fieldId: number, value: unknown, cardId = card) => who.request('PUT', `/site-api/cards/${cardId}/fields/${fieldId}`, {value});
  const values = async (who: Browser = ann, cardId = card) => (await who.get(`/site-api/cards/${cardId}/detail`)).json.fieldValues as J;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.81');
    cat = await signedIn(app, 'cat@example.test', undefined, '203.0.113.82');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.83');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.84');
    await signedIn(app, 'dee@example.test', undefined, '203.0.113.85');
    wsA = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    await bob.post('/site-api/workspaces', {name: 'Beta'});
    catId = await ids('cat@example.test');
    deeId = await ids('dee@example.test');
    bobId = await ids('bob@example.test');
    await db.user.updateMany({where: {id: deeId}, data: {name: 'Dee Dee'}});
    await db.workspaceMember.createMany({
      data: [
        {workspaceId: wsA, userId: catId, role: 'member'},
        {workspaceId: wsA, userId: await ids('vic@example.test'), role: 'viewer'},
        {workspaceId: wsA, userId: deeId, role: 'member'},
      ],
    });
    board = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Roadmap', lanes: ['To do']})).json.board.id;
    lane = (await ann.get(`/site-api/boards/${board}`)).json.lanes[0].id;
    card = (await ann.post(`/site-api/lanes/${lane}/cards`, {title: 'Ship it'})).json.items[0].id;
    const tones = [
      {name: 'Web', colorHex: '#2255aa'},
      {name: 'iOS', colorHex: '#22aa55'},
      {name: 'Android', colorHex: '#aa5522'},
    ];
    multi = (await ann.post(`/site-api/boards/${board}/fields`, {name: 'Platforms', type: 'multi', options: tones})).json.field;
    url = (await ann.post(`/site-api/boards/${board}/fields`, {name: 'Spec', type: 'url'})).json.field;
    person = (await ann.post(`/site-api/boards/${board}/fields`, {name: 'Reviewer', type: 'person'})).json.field;
  });

  it('defines the three new types; only dropdown and multi-select take options', async () => {
    expect(multi.type).toBe('multi');
    expect(multi.options.map((o: J) => o.name)).toEqual(['Web', 'iOS', 'Android']);
    expect(url.type).toBe('url');
    expect(person.type).toBe('person');
    expect((await ann.post(`/site-api/boards/${board}/fields`, {name: 'Bad', type: 'url', options: [{name: 'A', colorHex: '#112233'}]})).status).toBe(422);
    expect((await ann.post(`/site-api/fields/${url.id}/options`, {name: 'A', colorHex: '#112233'})).status).toBe(422);
    const added = await ann.post(`/site-api/fields/${multi.id}/options`, {name: 'Desktop', colorHex: '#112233'});
    expect(added.status).toBe(201);
    const types = await db.customField.findMany({where: {boardId: board}, select: {type: true}, orderBy: {id: 'asc'}});
    expect(types.map(t => t.type)).toEqual(['multi', 'url', 'person']);
  });

  it('multi-select: set, change, clear; validated; stored as join rows, deleting an option removes it from cards', async () => {
    const [web, ios, android] = multi.options.map((o: J) => o.id as number);
    expect((await put(cat, multi.id, [android, web])).status).toBe(200);
    expect((await values())[multi.id]).toEqual([web, android]); // option order
    expect(await db.cardFieldOption.count({where: {cardId: card, fieldId: multi.id, workspaceId: wsA}})).toBe(2);
    expect(await db.cardFieldValue.count({where: {cardId: card, fieldId: multi.id}})).toBe(0); // no value row, no Json

    expect((await put(cat, multi.id, [ios])).status).toBe(200);
    expect((await values())[multi.id]).toEqual([ios]);

    // Not an array, a duplicate, too many, another field's option, an unknown id: refused, nothing changes.
    const other = (await ann.post(`/site-api/boards/${board}/fields`, {name: 'Size', type: 'dropdown', options: [{name: 'S', colorHex: '#22aa55'}]})).json.field;
    expect((await put(cat, multi.id, ios)).status).toBe(422);
    expect((await put(cat, multi.id, [ios, ios])).status).toBe(422);
    expect((await put(cat, multi.id, Array.from({length: 11}, (_, i) => i + 1))).status).toBe(422);
    expect((await put(cat, multi.id, [other.options[0].id])).status).toBe(422);
    expect((await put(cat, multi.id, [99_999_999])).status).toBe(422);
    expect((await values())[multi.id]).toEqual([ios]);

    // Ten is the cap: with enough options, ten fit.
    for (let i = 0; i < 8; i++) await ann.post(`/site-api/fields/${multi.id}/options`, {name: `Extra ${i}`, colorHex: '#334455'});
    const all = (await ann.get(`/site-api/cards/${card}/detail`)).json.fields.find((f: J) => f.id === multi.id).options.map((o: J) => o.id);
    expect(all).toHaveLength(11);
    expect((await put(cat, multi.id, all.slice(0, 10))).status).toBe(200);
    expect((await values())[multi.id]).toHaveLength(10);
    expect((await put(cat, multi.id, all)).status).toBe(422);

    // Deleting an option takes it off the card (FK cascade).
    expect((await ann.request('DELETE', `/site-api/field-options/${all[0]}`)).status).toBe(200);
    expect((await values())[multi.id]).toEqual(all.slice(1, 10));

    // [] and null both clear.
    expect((await put(cat, multi.id, [])).status).toBe(200);
    expect((await values())[multi.id]).toBeUndefined();
    await put(cat, multi.id, [ios]);
    expect((await put(cat, multi.id, null)).status).toBe(200);
    expect(await db.cardFieldOption.count({where: {cardId: card}})).toBe(0);

    // Deleting the field removes its rows too.
    await put(cat, multi.id, [ios, android]);
    expect((await ann.request('DELETE', `/site-api/fields/${multi.id}`)).status).toBe(200);
    expect(await db.cardFieldOption.count()).toBe(0);
  });

  it('URL: http and https only, at most 2048 characters, stored normalised; empty or null clears', async () => {
    expect((await put(cat, url.id, 'https://example.com/spec?v=2')).status).toBe(200);
    expect((await values())[url.id]).toBe('https://example.com/spec?v=2');
    expect((await put(cat, url.id, '  http://Example.com  ')).status).toBe(200);
    expect((await values())[url.id]).toBe('http://example.com/');
    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com/', 'example.com', 'https://u:p@example.com/', 42, true, ['https://example.com/']]) {
      const res = await put(cat, url.id, bad);
      expect(res.status).toBe(422);
      expect(res.json.fields.value).toBeTruthy();
    }
    expect((await put(cat, url.id, `https://example.com/${'a'.repeat(2048)}`)).status).toBe(422);
    expect((await values())[url.id]).toBe('http://example.com/');
    expect((await put(cat, url.id, '')).status).toBe(200);
    expect((await values())[url.id]).toBeUndefined();
    await put(cat, url.id, 'https://example.com/');
    expect((await put(cat, url.id, null)).status).toBe(200);
    expect(await db.cardFieldValue.count({where: {cardId: card}})).toBe(0);
  });

  it('person: someone who can see the board, shown by name (never an email); losing access shows a former member', async () => {
    expect((await put(cat, person.id, deeId)).status).toBe(200);
    const read = await ann.get(`/site-api/cards/${card}/detail`);
    expect(read.json.fieldValues[person.id]).toEqual({id: deeId, name: 'Dee Dee', former: false});
    expect(JSON.stringify(read.json)).not.toMatch(/@example\.test/);

    // Someone in another workspace, an unknown id, a non-id: refused.
    expect((await put(cat, person.id, bobId)).status).toBe(422);
    expect((await put(cat, person.id, 99_999_999)).status).toBe(422);
    expect((await put(cat, person.id, 'dee@example.test')).status).toBe(422);
    expect((await put(cat, person.id, [deeId])).status).toBe(422);
    expect((await values())[person.id].id).toBe(deeId);

    // The board goes private and Dee has no seat: the value stays, shown as a former member; she can't be picked again.
    expect((await ann.request('PATCH', `/site-api/boards/${board}`, {visibility: 'private'})).status).toBe(200);
    expect((await values())[person.id]).toEqual({id: deeId, name: '', former: true});
    expect(await db.cardFieldValue.count({where: {cardId: card, fieldId: person.id, personId: deeId}})).toBe(1);
    const people = (await ann.get(`/site-api/cards/${card}/people?q=`)).json.items.map((p: J) => p.id);
    expect(people).not.toContain(deeId);
    expect((await put(ann, person.id, deeId)).status).toBe(422);

    // Seated again: no longer former.
    await db.boardMember.create({data: {boardId: board, userId: deeId, workspaceId: wsA, role: 'member'}});
    expect((await values())[person.id]).toEqual({id: deeId, name: 'Dee Dee', former: false});

    // Clearing; and an account deleted takes its value away (FK cascade).
    expect((await put(ann, person.id, null)).status).toBe(200);
    expect((await values())[person.id]).toBeUndefined();
    await put(ann, person.id, deeId);
    await db.user.delete({where: {id: deeId}});
    expect((await values())[person.id]).toBeUndefined();
  });

  it('each change writes the activity row like other field edits', async () => {
    await put(cat, url.id, 'https://example.com/');
    await put(cat, multi.id, [multi.options[0].id]);
    await put(cat, person.id, deeId);
    await put(cat, person.id, null);
    const rows = await db.activity.findMany({where: {cardId: card, kind: 'card.field_set'}, orderBy: {id: 'asc'}, select: {meta: true, workspaceId: true}});
    expect(rows.map(r => (r.meta as J).fieldId)).toEqual([url.id, multi.id, person.id, person.id]);
    expect(rows.map(r => (r.meta as J).cleared)).toEqual([false, false, false, true]);
    expect(rows.every(r => r.workspaceId === wsA)).toBe(true);
  });

  it('the Table view reads all three board-wide, names only', async () => {
    const card2 = (await ann.post(`/site-api/lanes/${lane}/cards`, {title: 'Second'})).json.items[0].id;
    const [web, ios] = multi.options.map((o: J) => o.id as number);
    await put(ann, multi.id, [ios, web]);
    await put(ann, url.id, 'https://example.com/a');
    await put(ann, person.id, catId);
    await put(ann, multi.id, [ios], card2);
    await put(ann, person.id, deeId, card2);
    const res = await vic.get(`/site-api/boards/${board}/field-values`);
    expect(res.status).toBe(200);
    expect(res.json.partial).toBe(false);
    expect(res.json.fields.map((f: J) => f.type)).toEqual(['multi', 'url', 'person']);
    expect(res.json.values[card]).toEqual({
      [multi.id]: [web, ios],
      [url.id]: 'https://example.com/a',
      [person.id]: {id: catId, name: expect.any(String), former: false},
    });
    expect(res.json.values[card2]).toEqual({[multi.id]: [ios], [person.id]: {id: deeId, name: 'Dee Dee', former: false}});
    expect(JSON.stringify(res.json)).not.toMatch(/@example\.test/);
    // An archived card is left out, as before.
    await ann.post(`/site-api/cards/${card2}/archive`);
    const after = (await ann.get(`/site-api/boards/${board}/field-values`)).json;
    expect(after.values[card2]).toBeUndefined();
  });

  it('copying a card carries all three; a person who can no longer see the board is dropped', async () => {
    const [web, ios] = multi.options.map((o: J) => o.id as number);
    await put(ann, multi.id, [web, ios]);
    await put(ann, url.id, 'https://example.com/a');
    await put(ann, person.id, catId);
    const copy = await ann.post(`/site-api/cards/${card}/copy`);
    expect(copy.status).toBe(201);
    expect(await values(ann, copy.json.cardId)).toEqual({[multi.id]: [web, ios], [url.id]: 'https://example.com/a', [person.id]: {id: catId, name: expect.any(String), former: false}});
    expect(await db.cardFieldOption.count({where: {cardId: copy.json.cardId, workspaceId: wsA}})).toBe(2);

    // Cat loses access (private board, no seat): the next copy keeps the rest but not her.
    await ann.request('PATCH', `/site-api/boards/${board}`, {visibility: 'private'});
    const again = await ann.post(`/site-api/cards/${card}/copy`);
    expect(again.status).toBe(201);
    expect(await values(ann, again.json.cardId)).toEqual({[multi.id]: [web, ios], [url.id]: 'https://example.com/a'});
    expect((await values(ann))[person.id]).toEqual({id: catId, name: '', former: true}); // the original keeps it
  });

  it('a recurring copy carries them too, and drops a person who lost access', async () => {
    const [web] = multi.options.map((o: J) => o.id as number);
    await put(ann, multi.id, [web]);
    await put(ann, url.id, 'https://example.com/a');
    await put(ann, person.id, deeId);
    await db.workspaceMember.deleteMany({where: {workspaceId: wsA, userId: deeId}});
    const today = new Date().toISOString().slice(0, 10);
    const rule = {frequency: 'daily', interval: 1, startOn: today, endsOn: null};
    expect((await ann.request('PUT', `/site-api/cards/${card}/recurrence`, rule)).status).toBe(200);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await db.cardRecurrence.update({where: {cardId: card}, data: {nextRunOn: new Date(`${yesterday}T00:00:00.000Z`)}});
    expect(await runRecurringCards(db)).toMatchObject({created: 1, failed: 0});
    const made = await db.card.findFirst({where: {boardId: board, importId: 'recurring'}, select: {id: true}});
    expect(made).not.toBeNull();
    expect(await values(ann, made!.id)).toEqual({[multi.id]: [web], [url.id]: 'https://example.com/a'});
  });

  it('copy or move to another board carries no field values (fields belong to a board); a move clears the multi rows', async () => {
    const other = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Other', lanes: ['Inbox']})).json.board.id;
    const otherLane = (await ann.get(`/site-api/boards/${other}`)).json.lanes[0].id;
    await put(ann, multi.id, [multi.options[0].id]);
    await put(ann, url.id, 'https://example.com/a');
    await put(ann, person.id, catId);
    const copy = await ann.post(`/site-api/cards/${card}/copy-to-board`, {boardId: other, laneId: otherLane});
    expect(copy.status).toBe(201);
    expect(await db.cardFieldOption.count({where: {cardId: copy.json.cardId}})).toBe(0);
    expect(await db.cardFieldValue.count({where: {cardId: copy.json.cardId}})).toBe(0);
    const moved = await ann.post(`/site-api/cards/${card}/move-to-board`, {boardId: other, laneId: otherLane});
    expect(moved.status).toBe(200);
    expect(await db.cardFieldOption.count({where: {cardId: card}})).toBe(0);
    expect(await db.cardFieldValue.count({where: {cardId: card}})).toBe(0);
  });

  it('a guest seated on a workspace board copies a card: a workspace member in a person field comes along (board audience)', async () => {
    const gus = await signedIn(app, 'gus@example.test', undefined, '203.0.113.86');
    await db.boardMember.create({data: {boardId: board, userId: await ids('gus@example.test'), workspaceId: wsA, role: 'member'}});
    await put(ann, person.id, deeId);
    const copy = await gus.post(`/site-api/cards/${card}/copy`);
    expect(copy.status).toBe(201);
    expect((await values(ann, copy.json.cardId))[person.id]).toEqual({id: deeId, name: 'Dee Dee', former: false});
  });

  it('copied picks skip an option deleted since the source was read (no foreign-key error)', async () => {
    const [web, ios] = multi.options.map((o: J) => o.id as number);
    const target = (await ann.post(`/site-api/lanes/${lane}/cards`, {title: 'Target'})).json.items[0].id;
    await db.customFieldOption.delete({where: {id: ios}});
    await copyPicks(db, wsA, target, [
      {fieldId: multi.id, optionId: web},
      {fieldId: multi.id, optionId: ios},
      {fieldId: url.id, optionId: web}, // wrong field: skipped too
    ]);
    const rows = await db.cardFieldOption.findMany({where: {cardId: target}, select: {fieldId: true, optionId: true, workspaceId: true}});
    expect(rows).toEqual([{fieldId: multi.id, optionId: web, workspaceId: wsA}]);
  });

  it('the migration validated what it added NOT VALID', async () => {
    const rows = await db.$queryRaw<{conname: string; convalidated: boolean}[]>`
      SELECT conname, convalidated FROM pg_constraint
      WHERE conname IN ('custom_fields_type_check', 'card_field_values_person_id_fkey') ORDER BY conname`;
    expect(rows).toEqual([
      {conname: 'card_field_values_person_id_fkey', convalidated: true},
      {conname: 'custom_fields_type_check', convalidated: true},
    ]);
  });

  it('AUTHORIZATION: a member writes; a viewer gets 403; another workspace 404; signed out 401', async () => {
    const [web] = multi.options.map((o: J) => o.id as number);
    expect((await put(cat, multi.id, [web])).status).toBe(200);
    for (const [fieldId, value] of [
      [multi.id, [web]],
      [url.id, 'https://example.com/'],
      [person.id, catId],
    ] as const) {
      expect((await put(vic, fieldId, value)).status).toBe(403);
      expect((await put(bob, fieldId, value)).status).toBe(404);
      expect((await put(new Browser(app, '203.0.113.89'), fieldId, value)).status).toBe(401);
    }
    expect((await vic.post(`/site-api/fields/${multi.id}/options`, {name: 'X', colorHex: '#112233'})).status).toBe(403);
    expect((await bob.post(`/site-api/fields/${multi.id}/options`, {name: 'X', colorHex: '#112233'})).status).toBe(404);
    expect((await bob.get(`/site-api/boards/${board}/field-values`)).status).toBe(404);
    expect((await new Browser(app, '203.0.113.89').get(`/site-api/boards/${board}/field-values`)).status).toBe(401);
    // Bob's own board: Alpha's option ids or field ids get nowhere.
    const wsB = (await bob.get('/site-api/workspaces')).json.items?.[0]?.id ?? (await db.workspaceMember.findFirstOrThrow({where: {userId: bobId}, select: {workspaceId: true}})).workspaceId;
    const boardB = (await bob.post(`/site-api/workspaces/${wsB}/boards`, {name: 'Mine', lanes: ['A']})).json.board.id;
    const laneB = (await bob.get(`/site-api/boards/${boardB}`)).json.lanes[0].id;
    const cardB = (await bob.post(`/site-api/lanes/${laneB}/cards`, {title: 'Mine'})).json.items[0].id;
    const multiB = (await bob.post(`/site-api/boards/${boardB}/fields`, {name: 'Tags', type: 'multi', options: [{name: 'A', colorHex: '#112233'}]})).json.field;
    expect((await put(bob, multi.id, [web], cardB)).status).toBe(404); // Alpha's field on Bob's card
    expect((await put(bob, multiB.id, [web], cardB)).status).toBe(422); // Alpha's option on Bob's field
    expect((await put(bob, (await bob.post(`/site-api/boards/${boardB}/fields`, {name: 'Who', type: 'person'})).json.field.id, catId, cardB)).status).toBe(422); // someone of Alpha
    // The values stayed as Cat set them.
    expect((await values())[multi.id]).toEqual([web]);
  });
});
