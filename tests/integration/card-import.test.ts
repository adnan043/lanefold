import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {setCacheModeForTests} from '../../src/platform/cache';
import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

type J = Record<string, any>;

const card = (ext: string, extra: J = {}) => ({ext, lane: 'l1', title: `Card ${ext}`, desc: '', due: null, done: false, priority: 'none', labels: [], people: [], parent: null, comments: [], ...extra});
const counts = {cards: 2, lanes: 1, labels: 1, maxLaneCards: 2, comments: 0, subCards: 0};

/** CSV and Jira import (roadmap item 18): access, people by name, sub-cards, idempotency, existing boards (real Postgres). */
describe.skipIf(!DATABASE_URL)('CSV and Jira import (integration, real Postgres)', () => {
  let ann: Browser; // owner of A
  let meg: Browser; // member of A
  let vic: Browser; // viewer of A
  let bob: Browser; // owner of B, nothing in A
  let annId: number;
  let megId: number;
  let vicId: number;
  let zoeId: number; // member of A, named "Ana Lopez"
  let wsA: number;
  let wsB: number;
  let n = 0;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    setCacheModeForTests('memory');
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.61');
    meg = await signedIn(app, 'meg@example.test', undefined, '203.0.113.62');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.63');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.64');
    await signedIn(app, 'zoe@example.test', undefined, '203.0.113.65');
    await signedIn(app, 'twin1@example.test', undefined, '203.0.113.66');
    await signedIn(app, 'twin2@example.test', undefined, '203.0.113.67');
    [annId, megId, vicId, zoeId] = await Promise.all(['ann', 'meg', 'vic', 'zoe'].map(u => userId(`${u}@example.test`)));
    const [t1, t2, bobId] = await Promise.all(['twin1', 'twin2', 'bob'].map(u => userId(`${u}@example.test`)));
    await db.user.update({where: {id: zoeId}, data: {name: 'Ana Lopez'}});
    await db.user.updateMany({where: {id: {in: [t1, t2]}}, data: {name: 'Sam Twin'}});
    wsA = (
      await db.workspace.create({
        data: {
          name: 'Alpha', slug: 'alpha', plan: 'free', createdBy: annId, memberCount: 6,
          members: {create: [{userId: annId, role: 'owner'}, {userId: megId, role: 'member'}, {userId: vicId, role: 'viewer'}, {userId: zoeId, role: 'member'}, {userId: t1, role: 'member'}, {userId: t2, role: 'member'}]},
        },
        select: {id: true},
      })
    ).id;
    wsB = (await db.workspace.create({data: {name: 'Beta', slug: 'beta', plan: 'free', createdBy: bobId, memberCount: 1, members: {create: [{userId: bobId, role: 'owner'}]}}, select: {id: true}})).id;
    n = 0;
  });

  const key = () => `import-csv-${String(++n).padStart(4, '0')}`;
  const startNew = (b: Browser, importId: string, extra: J = {}) =>
    b.post(`/site-api/workspaces/${wsA}/import/cards/start`, {
      importId, source: 'csv', name: 'From CSV', lanes: [{ext: 'l1', name: 'Todo'}], labels: [{ext: 'b1', name: 'Bug', color: '#8B8F97'}], people: [], totalCards: 3, ...extra,
    });

  async function makeDemo() {
    const demo = await signedIn(app, 'demo@example.test', undefined, '203.0.113.69');
    const demoId = await userId('demo@example.test');
    const role = await db.role.upsert({where: {slug: 'demo-read-only'}, create: {slug: 'demo-read-only', name: 'Demo (read-only)', description: 'Store demo.'}, update: {}, select: {id: true}});
    await db.userRole.create({data: {userId: demoId, roleId: role.id}});
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: demoId, role: 'admin'}});
    return demo;
  }

  it('signed out 401, another workspace 404, a viewer 403, the demo admin 403 on writes', async () => {
    const anon = new Browser(app);
    const dry = {source: 'csv', counts, laneCards: [{name: 'Todo', cards: 2}], people: []};
    expect((await anon.post(`/site-api/workspaces/${wsA}/import/cards/dry-run`, dry)).status).toBe(401);
    expect((await bob.post(`/site-api/workspaces/${wsA}/import/cards/dry-run`, dry)).status).toBe(404);
    expect((await startNew(bob, key())).status).toBe(404);
    expect((await vic.post(`/site-api/workspaces/${wsA}/import/cards/dry-run`, dry)).status).toBe(403);
    expect((await startNew(vic, key())).status).toBe(403);
    const demo = await makeDemo();
    expect((await demo.post(`/site-api/workspaces/${wsA}/import/cards/dry-run`, dry)).status).toBe(200);
    expect((await startNew(demo, key())).status).toBe(403);
    // A board of the demo's own workspace made by ann: the chunk is refused to the demo admin too.
    const k = key();
    const board = (await startNew(ann, k)).json.board.id as number;
    expect((await demo.post(`/site-api/boards/${board}/import/cards`, {importId: k, cards: [card('r1')]})).status).toBe(403);
    expect((await bob.post(`/site-api/boards/${board}/import/cards`, {importId: k, cards: [card('r1')]})).status).toBe(404);
    expect((await anon.post(`/site-api/boards/${board}/import/cards`, {importId: k, cards: [card('r1')]})).status).toBe(401);
    // Bob's own workspace cannot take ann's board as the target of an import.
    expect((await bob.post(`/site-api/workspaces/${wsB}/import/cards/start`, {importId: key(), source: 'csv', boardId: board, lanes: [], labels: [], people: [], totalCards: 1})).status).toBe(404);
    expect(await db.card.count({where: {boardId: board}})).toBe(0);
  });

  it('dry run counts people matched by name (never who), writes nothing, refuses emails', async () => {
    const before = await db.board.count();
    const res = await meg.post(`/site-api/workspaces/${wsA}/import/cards/dry-run`, {source: 'csv', counts, laneCards: [{name: 'Todo', cards: 2}], people: ['ana lopez', 'Sam Twin', 'Nobody Here']});
    expect(res.status).toBe(200);
    expect(res.json.canImport).toBe(true);
    expect(res.json.people).toEqual({total: 3, matched: 1, ambiguous: 1, unmatched: 2});
    expect(JSON.stringify(res.json)).not.toMatch(/@|Ana Lopez/);
    expect((await meg.post(`/site-api/workspaces/${wsA}/import/cards/dry-run`, {source: 'csv', counts, laneCards: [], people: ['zoe@example.test']})).status).toBe(422);
    const big = await meg.post(`/site-api/workspaces/${wsA}/import/cards/dry-run`, {source: 'jira', counts: {...counts, cards: 2001, maxLaneCards: 501}, laneCards: [], people: []});
    expect((big.json.problems as J[]).map(p => p.code)).toEqual(expect.arrayContaining(['too_many_cards', 'lane_full']));
    expect(await db.board.count()).toBe(before);
  });

  it('imports into a new private board: seats and assigns matched people, links Jira sub-tasks, retries duplicate nothing', async () => {
    const k = key();
    const start = await startNew(meg, k, {source: 'jira', people: ['Ana Lopez', 'Sam Twin'], totalCards: 4});
    expect(start.status).toBe(201);
    const boardId = start.json.board.id as number;
    expect(await db.board.findUniqueOrThrow({where: {id: boardId}, select: {visibility: true}})).toEqual({visibility: 'private'});
    // The matched member got a seat; the ambiguous name seated nobody.
    const seats = await db.boardMember.findMany({where: {boardId}, select: {userId: true, role: true}, orderBy: {userId: 'asc'}});
    expect(seats).toEqual([{userId: megId, role: 'admin'}, {userId: zoeId, role: 'member'}].sort((a, b) => a.userId - b.userId));
    const again = await startNew(meg, k, {source: 'jira', people: ['Ana Lopez'], totalCards: 4});
    expect([again.status, again.json.resumed, again.json.board.id]).toEqual([200, true, boardId]);
    // The same key as a CSV import, or on the Trello routes: refused.
    expect((await startNew(meg, k, {source: 'csv'})).status).toBe(409);

    const first = await meg.post(`/site-api/boards/${boardId}/import/cards`, {
      importId: k,
      cards: [
        card('PRJ-1', {title: 'Epic', priority: 'urgent', due: '2026-03-04', labels: ['b1'], people: ['ana lopez', 'Sam Twin', 'Ghost'], comments: [{by: 'Carla Diaz', at: '2026-02-01T00:00:00.000Z', text: 'First'}]}),
        card('PRJ-2', {title: 'Story', parent: 'PRJ-1', done: true}),
      ],
    });
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({created: 2, skipped: 0, unlinked: 0});
    // A sub-task in a LATER chunk finds its parent from the first one.
    const second = await meg.post(`/site-api/boards/${boardId}/import/cards`, {importId: k, cards: [card('PRJ-3', {parent: 'PRJ-1'}), card('PRJ-4', {parent: 'PRJ-2'})]});
    expect(second.json).toMatchObject({created: 2, unlinked: 1});
    const rows = await db.card.findMany({where: {boardId}, orderBy: {id: 'asc'}, select: {id: true, externalId: true, parentCardId: true, priority: true, completedAt: true, dueDate: true, commentCount: true}});
    const byExt = Object.fromEntries(rows.map(r => [r.externalId, r]));
    expect(byExt['PRJ-1']).toMatchObject({priority: 'urgent', parentCardId: null, commentCount: 1});
    expect(byExt['PRJ-2']!.parentCardId).toBe(byExt['PRJ-1']!.id);
    expect(byExt['PRJ-2']!.completedAt).not.toBeNull();
    expect(byExt['PRJ-3']!.parentCardId).toBe(byExt['PRJ-1']!.id);
    // Two levels down stays a plain card (one level only).
    expect(byExt['PRJ-4']!.parentCardId).toBeNull();
    expect(await db.cardMember.findMany({where: {cardId: byExt['PRJ-1']!.id}, select: {userId: true}})).toEqual([{userId: zoeId}]);
    expect(await db.cardWatcher.count({where: {cardId: byExt['PRJ-1']!.id, userId: zoeId}})).toBe(1);
    expect(await db.cardLabel.count({where: {cardId: byExt['PRJ-1']!.id}})).toBe(1);
    const comment = await db.comment.findFirstOrThrow({where: {cardId: byExt['PRJ-1']!.id}, select: {authorId: true, bodyMd: true}});
    expect(comment).toEqual({authorId: megId, bodyMd: 'Originally by Carla Diaz on 2026-02-01:\n\nFirst'});

    // A retried chunk is skipped whole; more cards than announced are refused.
    const retry = await meg.post(`/site-api/boards/${boardId}/import/cards`, {importId: k, cards: [card('PRJ-3', {parent: 'PRJ-1'})]});
    expect(retry.json).toMatchObject({created: 0, skipped: 1});
    expect((await meg.post(`/site-api/boards/${boardId}/import/cards`, {importId: k, cards: [card('PRJ-9')]})).status).toBe(409);
    expect(await db.card.count({where: {boardId}})).toBe(4);
    // The Trello chunk route does not take a CSV/Jira key.
    expect((await meg.post(`/site-api/boards/${boardId}/import/trello/cards`, {importId: k, cards: [{ext: 'x1', lane: 'l1', title: 'T', desc: '', due: null, done: false, labels: [], checklists: [], comments: [], links: []}]})).status).toBe(404);
  });

  it('re-checks every chunk: a bad card, an unknown list, an email as a person, another person\'s key', async () => {
    const k = key();
    const boardId = (await startNew(meg, k)).json.board.id as number;
    const post = (who: Browser, cards: J[], importId = k) => who.post(`/site-api/boards/${boardId}/import/cards`, {importId, cards});
    expect((await post(meg, [card('r1', {priority: 'critical'})])).status).toBe(422);
    expect((await post(meg, [card('r1', {people: ['zoe@example.test']})])).status).toBe(422);
    expect((await post(meg, [card('r1', {lane: 'l9'})])).status).toBe(422);
    expect((await post(meg, [card('r1'), card('r1')])).status).toBe(422);
    expect((await post(meg, Array.from({length: 41}, (_, i) => card(`r${i}`)))).status).toBe(422);
    // ann (the owner, board admin) cannot use meg's import key: it is meg's alone.
    expect((await post(ann, [card('r1')])).status).toBe(404);
    expect(await db.card.count({where: {boardId}})).toBe(0);
  });

  it('imports into an existing board: lists and labels matched by name, a board viewer refused', async () => {
    const board = await db.board.create({data: {workspaceId: wsA, name: 'Existing', visibility: 'workspace', createdBy: annId}, select: {id: true}});
    const todo = await db.lane.create({data: {boardId: board.id, workspaceId: wsA, name: 'To Do', position: 'a0'}, select: {id: true}});
    const bug = await db.label.create({data: {boardId: board.id, workspaceId: wsA, name: 'bug', colorHex: '#FF0000'}, select: {id: true}});
    const k = key();
    const body = {importId: k, source: 'csv', boardId: board.id, lanes: [{ext: 'l1', name: 'to do'}, {ext: 'l2', name: 'Doing'}], labels: [{ext: 'b1', name: 'Bug', color: '#8B8F97'}, {ext: 'b2', name: 'Docs', color: '#8B8F97'}], people: [], totalCards: 2};
    expect((await vic.post(`/site-api/workspaces/${wsA}/import/cards/start`, {...body, importId: key()})).status).toBe(403);
    const res = await meg.post(`/site-api/workspaces/${wsA}/import/cards/start`, body);
    expect(res.status).toBe(201);
    expect(res.json.board.id).toBe(board.id);
    expect(res.json.lanes.l1).toBe(todo.id);
    expect(res.json.labels.b1).toBe(bug.id);
    expect(await db.lane.count({where: {boardId: board.id}})).toBe(2);
    expect(await db.label.count({where: {boardId: board.id}})).toBe(2);
    const chunk = await meg.post(`/site-api/boards/${board.id}/import/cards`, {importId: k, cards: [card('r2', {labels: ['b1'], people: ['Ana Lopez']}), card('r3', {lane: 'l2'})]});
    expect(chunk.json).toMatchObject({created: 2});
    // On a workspace-visible board every member can be named: zoe is assigned without a new seat.
    expect(await db.boardMember.count({where: {boardId: board.id}})).toBe(0);
    const r2 = await db.card.findFirstOrThrow({where: {boardId: board.id, externalId: 'r2'}, select: {id: true, laneId: true}});
    expect(r2.laneId).toBe(todo.id);
    expect(await db.cardMember.count({where: {cardId: r2.id, userId: zoeId}})).toBe(1);
    // A board viewer (seat) of a workspace member cannot send chunks.
    await db.boardMember.create({data: {boardId: board.id, workspaceId: wsA, userId: megId, role: 'viewer'}});
    expect((await meg.post(`/site-api/boards/${board.id}/import/cards`, {importId: k, cards: [card('r4')]})).status).toBe(403);
  });

  it('a name two members share stays ambiguous on a new board, even when only one of them can see it', async () => {
    const twin = await userId('twin1@example.test');
    // An admin sees the private board without a seat; the other Sam does not.
    await db.workspaceMember.update({where: {workspaceId_userId: {workspaceId: wsA, userId: twin}}, data: {role: 'admin'}});
    const k = key();
    const boardId = (await startNew(meg, k, {people: ['Sam Twin', 'Ana Lopez']})).json.board.id as number;
    expect((await meg.post(`/site-api/boards/${boardId}/import/cards`, {importId: k, cards: [card('r1', {people: ['Sam Twin', 'Ana Lopez']})]})).status).toBe(200);
    expect(await db.cardMember.findMany({where: {card: {boardId}}, select: {userId: true}})).toEqual([{userId: zoeId}]);
  });

  it('parallel starts cannot pass the hourly board cap together (CSV and Trello)', async () => {
    await db.workspace.update({where: {id: wsA}, data: {plan: 'pro'}});
    const csv = await Promise.all(Array.from({length: 12}, () => startNew(meg, key())));
    const trello = await Promise.all(
      Array.from({length: 12}, () => meg.post(`/site-api/workspaces/${wsA}/import/trello/start`, {importId: key(), name: 'T', lanes: [{ext: 'l1', name: 'Todo'}], labels: [], totalCards: 1}))
    );
    expect(csv.map(r => r.status)).toEqual(Array(12).fill(201));
    expect(trello.map(r => r.status).sort()).toEqual([...Array(8).fill(201), ...Array(4).fill(429)]);
    expect(await db.board.count({where: {createdBy: megId}})).toBe(20);
  });

  it('an existing board: a refused start changes nothing, the dry run says so first, new lists and labels leave activity', async () => {
    const board = await db.board.create({data: {workspaceId: wsA, name: 'Full', visibility: 'workspace', createdBy: annId}, select: {id: true, rev: true}});
    await db.label.createMany({data: Array.from({length: 45}, (_, i) => ({boardId: board.id, workspaceId: wsA, name: `L${i}`, colorHex: '#FF0000'}))});
    const names = (n: number) => [...Array.from({length: n}, (_, i) => `New ${i}`), 'l1'];
    const dry = (n: number) => meg.post(`/site-api/workspaces/${wsA}/import/cards/dry-run`, {source: 'csv', boardId: board.id, counts: {...counts, labels: n + 1}, laneCards: [{name: 'Todo', cards: 2}], labelNames: names(n), people: []});
    const start = (n: number) => startNew(meg, key(), {boardId: board.id, labels: names(n).map((name, i) => ({ext: `b${i}`, name, color: '#8B8F97'}))});
    const rev = async () => (await db.board.findUniqueOrThrow({where: {id: board.id}, select: {rev: true}})).rev;
    expect((await dry(6)).json).toMatchObject({canImport: false, problems: [{code: 'too_many_labels', limit: 50, value: 51}]});
    expect((await start(6)).status).toBe(409);
    expect(await rev()).toBe(board.rev);
    expect(await db.activity.count({where: {boardId: board.id}})).toBe(0);
    expect((await dry(5)).json.canImport).toBe(true);
    expect((await start(5)).status).toBe(201);
    expect(await rev()).toBe(board.rev + 1n);
    const kinds = (await db.activity.findMany({where: {boardId: board.id}, select: {kind: true}})).map(a => a.kind).sort();
    expect(kinds).toEqual([...Array(5).fill('label.created'), 'lane.created']);
    // Nothing new to make: the board does not change.
    expect((await start(5)).status).toBe(201);
    expect(await rev()).toBe(board.rev + 1n);
  });
});
