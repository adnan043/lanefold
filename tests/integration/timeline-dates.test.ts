import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

/**
 * What the Timeline view relies on in `PATCH /cards/:id/details` (docs/product/features/timeline-view.md): start and
 * due change together in one request, a start after the due day is refused, a due time survives its day moving only
 * when the request moves it too (so the screen sends it), a viewer and another workspace cannot change dates (real
 * Postgres).
 */
describe.skipIf(!DATABASE_URL)('timeline date edits (integration, real Postgres)', () => {
  let ann: Browser;
  let vic: Browser;
  let eve: Browser;
  let card: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.81');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.82');
    eve = await signedIn(app, 'eve@example.test', undefined, '203.0.113.83');
    const ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    await eve.post('/site-api/workspaces', {name: 'Eve'});
    const vicId = (await db.user.findUniqueOrThrow({where: {email: 'vic@example.test'}, select: {id: true}})).id;
    await db.workspaceMember.create({data: {workspaceId: ws, userId: vicId, role: 'viewer'}});
    const board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Roadmap', lanes: ['To do']})).json.board.id;
    const lane = (await ann.get(`/site-api/boards/${board}`)).json.lanes[0].id;
    card = (await ann.post(`/site-api/lanes/${lane}/cards`, {titles: ['Launch']})).json.items[0].id;
  });

  const dates = (who: Browser, body: Record<string, unknown>) => who.request('PATCH', `/site-api/cards/${card}/details`, body);
  const stored = () => db.card.findUniqueOrThrow({where: {id: card}, select: {startDate: true, dueDate: true, dueAt: true, dueRemindMinutes: true}});
  const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

  it('moves a bar: start and due in one request, answered with both', async () => {
    const res = await dates(ann, {startDate: '2027-01-04', dueDate: '2027-01-08'});
    expect(res.status).toBe(200);
    expect(res.json.card).toMatchObject({startDate: '2027-01-04', dueDate: '2027-01-08'});
    const moved = await dates(ann, {startDate: '2027-01-06', dueDate: '2027-01-10'});
    expect(moved.json.card).toMatchObject({startDate: '2027-01-06', dueDate: '2027-01-10'});
  });

  it('refuses a start after the due day, counting the date it keeps', async () => {
    await dates(ann, {startDate: '2027-01-04', dueDate: '2027-01-08'});
    const res = await dates(ann, {startDate: '2027-01-09'});
    expect(res.status).toBe(422);
    expect(Object.keys(res.json.errors ?? res.json.fields ?? {})).toContain('startDate');
    const now = await stored();
    expect([day(now.startDate), day(now.dueDate)]).toEqual(['2027-01-04', '2027-01-08']);
  });

  it('keeps a due time and its reminder when the day and the time move together; drops them when only the day moves', async () => {
    await dates(ann, {dueDate: '2027-01-08'});
    const at = '2027-01-08T15:30:00.000Z';
    expect((await dates(ann, {dueAt: at, dueRemindMinutes: 60})).status).toBe(200);

    expect((await dates(ann, {dueDate: '2027-01-11', dueAt: '2027-01-11T15:30:00.000Z'})).status).toBe(200);
    let now = await stored();
    expect([day(now.dueDate), now.dueAt?.toISOString(), now.dueRemindMinutes]).toEqual(['2027-01-11', '2027-01-11T15:30:00.000Z', 60]);

    expect((await dates(ann, {dueDate: '2027-01-12'})).status).toBe(200);
    now = await stored();
    expect([day(now.dueDate), now.dueAt, now.dueRemindMinutes]).toEqual(['2027-01-12', null, null]);
  });

  it('a viewer cannot change dates, and another workspace does not find the card', async () => {
    expect((await dates(vic, {dueDate: '2027-01-08'})).status).toBe(403);
    expect((await dates(eve, {dueDate: '2027-01-08'})).status).toBe(404);
    expect(day((await stored()).dueDate)).toBeNull();
  });
});
