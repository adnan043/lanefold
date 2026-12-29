import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

type J = Record<string, any>;

/**
 * Advanced search (docs/product/features/advanced-search.md), real Postgres: words in comments, checklist items and
 * attachment names with where they matched, every operator and its negation, archived cards, both orders with keyset
 * paging, and AUTHORIZATION (private boards, another workspace, signed out, a viewer, no email anywhere).
 */
describe.skipIf(!DATABASE_URL)('advanced search (integration, real Postgres)', () => {
  let ann: Browser; // owns workspace A
  let bob: Browser; // owns workspace B, no seat in A
  let mia: Browser; // member of A, no seat on A's private board
  let vic: Browser; // viewer in A
  let ws: number;
  let annId: number;
  let miaId: number;
  let roadmap: number; // workspace-visible board
  let ops: number; // second workspace-visible board
  let secret: number; // private board, only Ann
  let todo: number; // Roadmap: "To do"
  let doing: number; // Roadmap: "In progress"
  let opsLane: number;
  let secretLane: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.41');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.42');
    mia = await signedIn(app, 'mia@example.test', undefined, '203.0.113.43');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.44');
    annId = await userId('ann@example.test');
    miaId = await userId('mia@example.test');
    ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    await bob.post('/site-api/workspaces', {name: 'Beta'});
    await db.workspaceMember.create({data: {workspaceId: ws, userId: miaId, role: 'member'}});
    await db.workspaceMember.create({data: {workspaceId: ws, userId: await userId('vic@example.test'), role: 'viewer'}});
    roadmap = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Roadmap', lanes: ['To do', 'In progress']})).json.board.id;
    ops = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Ops desk', lanes: ['Queue']})).json.board.id;
    secret = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Secret plans', visibility: 'private', lanes: ['To do']})).json.board.id;
    const lanes = (await ann.get(`/site-api/boards/${roadmap}`)).json.lanes as J[];
    todo = lanes[0]!.id;
    doing = lanes[1]!.id;
    opsLane = (await ann.get(`/site-api/boards/${ops}`)).json.lanes[0].id;
    secretLane = (await ann.get(`/site-api/boards/${secret}`)).json.lanes[0].id;
  });

  const card = async (lane: number, title: string): Promise<number> => (await ann.post(`/site-api/lanes/${lane}/cards`, {title})).json.items[0].id;
  const search = (who: Browser, q: string, extra = '', wsId = ws) => who.get(`/site-api/workspaces/${wsId}/search?q=${encodeURIComponent(q)}${extra}`);
  const titles = async (who: Browser, q: string, extra = '') => {
    const res = await search(who, q, extra);
    expect(res.status, q).toBe(200);
    return ((res.json.cards ?? []) as J[]).map(c => c.title).sort();
  };
  const comment = (cardId: number, body: string, authorId = annId) => db.comment.create({data: {cardId, workspaceId: ws, authorId, bodyMd: body}});
  const checklistItem = async (cardId: number, text: string) => {
    const list = await db.checklist.create({data: {cardId, workspaceId: ws, title: 'Steps', position: 'a0'}});
    await db.checklistItem.create({data: {checklistId: list.id, workspaceId: ws, text, position: 'a0'}});
    await db.card.update({where: {id: cardId}, data: {checklistTotal: {increment: 1}}});
  };
  const attachment = async (cardId: number, name: string, ready = true) => {
    await db.attachment.create({data: {workspaceId: ws, cardId, name, url: 'https://example.test/file', ready, uploadedBy: annId}});
    if (ready) await db.card.update({where: {id: cardId}, data: {attachmentCount: {increment: 1}}});
  };
  const label = async (boardId: number, cardId: number, name: string) => {
    const made = await db.label.upsert({
      where: {id: (await db.label.findFirst({where: {boardId, name}, select: {id: true}}))?.id ?? 0},
      create: {boardId, workspaceId: ws, name, colorHex: '#22C55E'},
      update: {},
    });
    await db.cardLabel.create({data: {cardId, labelId: made.id}});
  };

  it('finds words in comments, checklist items and attachment names, and says where with a plain snippet', async () => {
    const a = await card(todo, 'Kickoff');
    const b = await card(todo, 'Groceries');
    const c = await card(opsLane, 'Invoices');
    const d = await card(todo, 'Zebra crossing');
    await comment(a, 'We should **rehearse** the [demo](https://example.test/x) before Friday.');
    await checklistItem(b, 'Buy pineapple juice');
    await attachment(c, 'quarterly-ledger.pdf');
    await attachment(d, 'unfinished-ledger.pdf', false); // an upload still in progress: never found
    await db.card.update({where: {id: d}, data: {descriptionMd: '# Notes\nThe zebra herd moves at dawn.'}});

    const hit = async (q: string) => ((await search(ann, q)).json.cards as J[])[0];
    expect(await hit('rehearse')).toMatchObject({id: a, matchedIn: 'comment', snippet: 'We should rehearse the demo before Friday.'});
    expect(await hit('pineapple')).toMatchObject({id: b, matchedIn: 'checklist', snippet: 'Buy pineapple juice'});
    expect(await hit('ledger')).toMatchObject({id: c, matchedIn: 'attachment', snippet: 'quarterly-ledger.pdf', boardName: 'Ops desk', laneName: 'Queue'});
    expect(((await search(ann, 'ledger')).json.cards as J[]).map(x => x.id)).toEqual([c]);
    expect(await hit('herd')).toMatchObject({id: d, matchedIn: 'description', snippet: 'Notes The zebra herd moves at dawn.'});
    expect(await hit('zebra')).toMatchObject({id: d, matchedIn: 'title', snippet: null});
    // A 2-letter word matches titles only (descriptions, comments... need 3+ characters).
    expect(await titles(ann, 'pi')).toEqual([]);
    expect(await titles(ann, 'Ki')).toEqual(['Kickoff']);
    // A long comment: the snippet is a window around the word, cut with an ellipsis.
    await comment(b, `${'filler '.repeat(40)}the marmalade line ${'tail '.repeat(60)}`);
    const long = await hit('marmalade');
    expect(long.matchedIn).toBe('comment');
    expect(long.snippet.startsWith('…')).toBe(true);
    expect(long.snippet.endsWith('…')).toBe(true);
    expect(long.snippet).toContain('the marmalade line');
    expect(long.snippet.length).toBeLessThanOrEqual(202);
  });

  it('every word must be found; a minus excludes words and phrases; "phrases" keep words together', async () => {
    const a = await card(todo, 'Launch plan');
    await card(todo, 'Launch party');
    await card(todo, 'Party budget');
    await db.card.update({where: {id: a}, data: {descriptionMd: 'final draft for review'}});
    expect(await titles(ann, 'launch')).toEqual(['Launch party', 'Launch plan']);
    expect(await titles(ann, 'launch party')).toEqual(['Launch party']);
    expect(await titles(ann, 'launch -party')).toEqual(['Launch plan']);
    expect(await titles(ann, 'launch -draft')).toEqual(['Launch party']); // excluded words read the description too
    expect(await titles(ann, '"party budget"')).toEqual(['Party budget']);
    expect(await titles(ann, '"budget party"')).toEqual([]);
    expect(await titles(ann, 'party -"party budget"')).toEqual(['Launch party']);
    expect(await titles(ann, '100%')).toEqual([]); // wildcards are text
  });

  it('board:, list:, label:, member: match names inside the workspace, and the minus excludes them', async () => {
    const a = await card(todo, 'Alpha task');
    const b = await card(doing, 'Beta task');
    const c = await card(opsLane, 'Gamma task');
    await label(roadmap, a, 'needs review');
    await label(roadmap, b, 'bug');
    await label(ops, c, 'bug');
    await db.cardMember.create({data: {cardId: a, userId: annId, workspaceId: ws}});
    await db.cardMember.create({data: {cardId: b, userId: miaId, workspaceId: ws}});

    expect(await titles(ann, 'board:roadmap')).toEqual(['Alpha task', 'Beta task']);
    expect(await titles(ann, 'board:"ops desk"')).toEqual(['Gamma task']);
    expect(await titles(ann, '-board:roadmap task')).toEqual(['Gamma task']);
    expect(await titles(ann, 'list:"in progress"')).toEqual(['Beta task']);
    expect(await titles(ann, 'list:queue')).toEqual(['Gamma task']);
    expect(await titles(ann, 'label:bug')).toEqual(['Beta task', 'Gamma task']);
    expect(await titles(ann, 'label:"needs review"')).toEqual(['Alpha task']);
    expect(await titles(ann, 'task -label:bug')).toEqual(['Alpha task']);
    expect(await titles(ann, 'label:bug board:roadmap')).toEqual(['Beta task']);
    expect(await titles(ann, 'member:me')).toEqual(['Alpha task']);
    expect(await titles(mia, 'member:me')).toEqual(['Beta task']);
    expect(await titles(ann, 'member:mia')).toEqual(['Beta task']);
    expect(await titles(ann, 'task -member:me')).toEqual(['Beta task', 'Gamma task']);
    // People by name only: an email address never matches.
    expect(await titles(ann, 'member:mia@example.test')).toEqual([]);
    expect(await titles(ann, 'member:example.test')).toEqual([]);
    // A name from another workspace finds nothing here.
    expect(await titles(ann, 'board:beta')).toEqual([]);
  });

  it('priority:, due:, is:, has: and their negations', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const late = await card(todo, 'Late one');
    const now = await card(todo, 'Today one');
    const soon = await card(todo, 'Soon one');
    const later = await card(todo, 'Later one');
    const none = await card(todo, 'Undated one');
    const done = await card(todo, 'Done late one');
    await db.card.update({where: {id: late}, data: {dueDate: new Date(day(-3)), priority: 'urgent'}});
    await db.card.update({where: {id: now}, data: {dueDate: new Date(today), priority: 'high'}});
    await db.card.update({where: {id: soon}, data: {dueDate: new Date(day(5)), coverColor: 'green'}});
    await db.card.update({where: {id: later}, data: {dueDate: new Date(day(20)), descriptionMd: 'some words'}});
    await db.card.update({where: {id: done}, data: {dueDate: new Date(day(-2)), completedAt: new Date()}});
    await checklistItem(none, 'step one');
    await attachment(late, 'scan.png');

    expect(await titles(ann, 'priority:urgent')).toEqual(['Late one']);
    expect(await titles(ann, 'priority:HIGH')).toEqual(['Today one']);
    expect(await titles(ann, 'priority:none')).toEqual(['Done late one', 'Later one', 'Soon one', 'Undated one']);
    expect(await titles(ann, 'one -priority:none')).toEqual(['Late one', 'Today one']);
    expect(await titles(ann, 'due:overdue')).toEqual(['Late one']); // a done card is not overdue
    expect(await titles(ann, 'due:today', `&today=${today}`)).toEqual(['Today one']);
    expect(await titles(ann, 'due:week')).toEqual(['Soon one', 'Today one']);
    expect(await titles(ann, 'due:month')).toEqual(['Later one', 'Soon one', 'Today one']);
    expect(await titles(ann, 'due:none')).toEqual(['Undated one']);
    expect(await titles(ann, 'one -due:none')).toEqual(['Done late one', 'Late one', 'Later one', 'Soon one', 'Today one']);
    expect(await titles(ann, 'is:done')).toEqual(['Done late one']);
    expect(await titles(ann, 'is:open board:roadmap')).toEqual(['Late one', 'Later one', 'Soon one', 'Today one', 'Undated one']);
    expect(await titles(ann, 'one -is:done')).toEqual(['Late one', 'Later one', 'Soon one', 'Today one', 'Undated one']);
    expect(await titles(ann, 'has:attachments')).toEqual(['Late one']);
    expect(await titles(ann, 'has:checklist')).toEqual(['Undated one']);
    expect(await titles(ann, 'has:cover')).toEqual(['Soon one']);
    expect(await titles(ann, 'has:description')).toEqual(['Later one']);
    expect(await titles(ann, 'has:due -is:done')).toEqual(['Late one', 'Later one', 'Soon one', 'Today one']);
    expect(await titles(ann, 'one -has:due')).toEqual(['Undated one']);
    // A wrong value is a 422 that says what is allowed; an unknown key is plain words.
    const bad = await search(ann, 'priority:hot');
    expect(bad.status).toBe(422);
    expect(bad.json.fieldCodes).toEqual({q: 'bad_value'});
    expect(bad.json.message).toContain('urgent, high, medium, low, none');
    expect(await titles(ann, 'color:red')).toEqual([]);
    // Limits.
    expect((await search(ann, 'x'.repeat(201))).status).toBe(422);
    expect((await search(ann, Array(11).fill('is:open').join(' '))).json.fieldCodes).toEqual({q: 'too_many_operators'});
    expect((await search(ann, 'due:today', '&today=1999-01-01')).status).toBe(422);
  });

  it('archived cards (and cards of an archived list) only with is:archived', async () => {
    const gone = await card(todo, 'Old report');
    await card(todo, 'New report');
    const inArchivedList = await card(doing, 'Parked report');
    await ann.post(`/site-api/cards/${gone}/archive`, {});
    await db.lane.update({where: {id: doing}, data: {archivedAt: new Date()}});
    expect(await titles(ann, 'report')).toEqual(['New report']);
    expect(await titles(ann, 'report is:archived')).toEqual(['Old report', 'Parked report']);
    const res = await search(ann, 'is:archived');
    expect((res.json.cards as J[]).every(c => c.archived === true)).toBe(true);
    expect(await titles(ann, 'report -is:archived')).toEqual(['New report']);
    expect(inArchivedList).toBeGreaterThan(0);
  });

  it('orders by recently updated (default) or by due date, each keyset-paged without gaps or repeats', async () => {
    const ids: number[] = [];
    for (let i = 0; i < 25; i++) ids.push(await card(todo, `Paged card ${String(i).padStart(2, '0')}`));
    // Updated times in a known order; two share a time (ties go by id).
    for (let i = 0; i < ids.length; i++) {
      const at = new Date(Date.UTC(2026, 10, 1, 12, 0, i === 7 ? 6 : i));
      await db.$executeRaw`UPDATE cards SET updated_at = ${at} WHERE id = ${ids[i]}`;
    }
    // Due dates: some cards none (they come last), several share a day.
    for (let i = 0; i < ids.length; i++) {
      const due = i % 4 === 0 ? null : new Date(Date.UTC(2027, 0, 1 + (i % 5)));
      await db.card.update({where: {id: ids[i]}, data: {dueDate: due}});
    }

    const all = async (order: string) => {
      const seen: J[] = [];
      let before = '';
      for (let page = 0; page < 5; page++) {
        const res = await search(ann, 'paged', `&order=${order}${before ? `&before=${encodeURIComponent(before)}` : ''}`);
        expect(res.status).toBe(200);
        seen.push(...(res.json.cards as J[]));
        if (!res.json.nextBefore) break;
        expect((res.json.cards as J[]).length).toBe(20);
        before = res.json.nextBefore;
      }
      return seen;
    };

    const byUpdated = await all('updated');
    expect(byUpdated.map(c => c.id)).toHaveLength(25);
    expect(new Set(byUpdated.map(c => c.id)).size).toBe(25);
    const updatedRows = await db.card.findMany({where: {id: {in: ids}}, select: {id: true, updatedAt: true}});
    const expectedUpdated = [...updatedRows].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id - a.id).map(r => r.id);
    expect(byUpdated.map(c => c.id)).toEqual(expectedUpdated);
    // The default order is "updated".
    expect(((await search(ann, 'paged')).json.cards as J[]).map(c => c.id)).toEqual(expectedUpdated.slice(0, 20));

    const byDue = await all('due');
    expect(new Set(byDue.map(c => c.id)).size).toBe(25);
    const dueRows = await db.card.findMany({where: {id: {in: ids}}, select: {id: true, dueDate: true}});
    const t = (d: Date | null) => (d ? d.getTime() : Infinity);
    const expectedDue = [...dueRows].sort((a, b) => t(a.dueDate) - t(b.dueDate) || a.id - b.id).map(r => r.id);
    expect(byDue.map(c => c.id)).toEqual(expectedDue);
    expect(byDue.at(-1)!.dueDate).toBeNull();

    // A cursor of the other order, or a made-up one, is refused (never a 500, never another workspace's rows).
    const first = await search(ann, 'paged', '&order=updated');
    expect((await search(ann, 'paged', `&order=due&before=${encodeURIComponent(first.json.nextBefore)}`)).status).toBe(422);
    expect((await search(ann, 'paged', '&before=123')).status).toBe(422);
    // Hand-made cursors past what Postgres takes are a 422, never a 500.
    expect((await search(ann, 'paged', '&before=u999999999999999.1')).status).toBe(422);
    expect((await search(ann, 'paged', '&order=due&before=d0000-01-01.1')).status).toBe(422);
    expect((await search(ann, 'paged', '&before=u253402300799999.1')).status).toBe(200);
    expect((await search(ann, 'paged', '&order=due&before=d9999-12-31.1')).status).toBe(200);
    expect((await search(ann, 'paged', '&order=sideways')).status).toBe(422);
  });

  it('a card found by its number is listed once, on page 1, even when its title also matches on a later page', async () => {
    const ids: number[] = [];
    for (let i = 1; i <= 25; i++) ids.push(await card(todo, `Item 12 copy ${i}`));
    const twelve = await db.card.findFirstOrThrow({where: {boardId: roadmap, number: 12}, select: {id: true}});
    // Oldest of all: by "recently updated" its title match falls on page 2.
    await db.$executeRaw`UPDATE cards SET updated_at = '2020-01-01T00:00:00Z' WHERE id = ${twelve.id}`;
    const seen: number[] = [];
    let before = '';
    for (let page = 0; page < 4; page++) {
      const res = await search(ann, '12', before ? `&before=${encodeURIComponent(before)}` : '');
      expect(res.status).toBe(200);
      seen.push(...(res.json.cards as J[]).map(c => c.id));
      if (page === 0) expect(res.json.cards[0].id).toBe(twelve.id);
      if (!res.json.nextBefore) break;
      before = res.json.nextBefore;
    }
    expect(seen.filter(id => id === twelve.id)).toHaveLength(1);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.sort((a, b) => a - b)).toEqual([...ids].sort((a, b) => a - b));
  });

  it('a query with only operators works; a blank query finds nothing and counts nothing', async () => {
    await card(todo, 'Anything');
    expect(await titles(ann, 'board:roadmap')).toEqual(['Anything']);
    const blank = await search(ann, '  a ');
    expect(blank.json).toEqual({cards: [], boards: [], people: [], nextBefore: null});
  });

  it('AUTHORIZATION: a private board and its comments never reach a member without a seat; a viewer can search', async () => {
    const hidden = await card(secretLane, 'Salary bands');
    await comment(hidden, 'confidential figures zqxpriv');
    await checklistItem(hidden, 'zqxpriv step');
    await attachment(hidden, 'zqxpriv.xlsx');
    const open = await card(todo, 'Open card');
    await comment(open, 'public words zqxpub', miaId);

    // Ann (owner) finds it everywhere it is.
    expect(((await search(ann, 'zqxpriv')).json.cards as J[]).map(c => c.id)).toEqual([hidden]);
    for (const who of [mia, vic]) {
      for (const q of ['zqxpriv', 'salary', 'confidential', 'board:secret', 'label:x', 'is:open', 'is:archived zqxpriv', 'has:attachments', 'has:checklist']) {
        const res = await search(who, q);
        expect(res.status, q).toBe(200);
        const text = JSON.stringify(res.json);
        expect(text, q).not.toContain('zqxpriv');
        expect(text, q).not.toContain('Salary');
        expect(text, q).not.toContain('Secret plans');
      }
    }
    // The viewer can search what they may read.
    const asViewer = await search(vic, 'zqxpub');
    expect(asViewer.status).toBe(200);
    expect(asViewer.json.cards).toHaveLength(1);
    expect(asViewer.json.cards[0]).toMatchObject({id: open, matchedIn: 'comment', snippet: 'public words zqxpub'});
    // A seat on the board lets Mia find it.
    await db.boardMember.create({data: {boardId: secret, userId: miaId, workspaceId: ws, role: 'member'}});
    expect(((await search(mia, 'zqxpriv')).json.cards as J[]).map(c => c.id)).toEqual([hidden]);
  });

  it("AUTHORIZATION: another user's Inbox board never appears; a member of an archived workspace gets 404", async () => {
    const inbox = await db.board.create({data: {workspaceId: ws, name: 'Inbox', inboxOf: miaId}, select: {id: true}});
    const lane = await db.lane.create({data: {boardId: inbox.id, workspaceId: ws, name: 'Inbox', position: 'a0'}, select: {id: true}});
    const hidden = await db.card.create({data: {boardId: inbox.id, laneId: lane.id, workspaceId: ws, title: 'zqxinbox private note', position: 'a0'}, select: {id: true}});
    await comment(hidden.id, 'zqxinboxcomment words', miaId);
    for (const who of [ann, vic]) {
      for (const q of ['zqxinbox', 'zqxinboxcomment', 'board:inbox', 'is:open', 'list:inbox']) {
        const res = await search(who, q);
        expect(res.status, q).toBe(200);
        expect(JSON.stringify(res.json), q).not.toContain('zqxinbox');
      }
    }
    await card(todo, 'Still here');
    await db.workspace.update({where: {id: ws}, data: {archivedAt: new Date()}});
    for (const who of [ann, mia, vic]) {
      expect((await search(who, 'still')).status).toBe(404);
      expect((await search(who, 'is:open')).status).toBe(404);
    }
  });

  it('AUTHORIZATION: another workspace answers 404, signed out answers 401, and no email is ever in an answer', async () => {
    const a = await card(todo, 'Mail check');
    await comment(a, 'ping mia about the mail check', miaId);
    await db.cardMember.create({data: {cardId: a, userId: miaId, workspaceId: ws}});
    expect((await search(bob, 'mail')).status).toBe(404);
    expect((await search(bob, 'is:open')).status).toBe(404);
    expect((await search(bob, 'priority:hot')).status).toBe(404); // membership before the input rules
    expect((await search(new Browser(app), 'mail')).status).toBe(401);
    // Bob's own workspace has none of A's cards.
    const bobWs = (await db.workspace.findFirstOrThrow({where: {name: 'Beta'}, select: {id: true}})).id;
    expect(((await search(bob, 'mail', '', bobWs)).json.cards as J[])).toEqual([]);
    for (const q of ['mail', 'mia', 'member:mia', 'member:me', 'check is:open', 'ping']) {
      const res = await search(ann, q);
      expect(res.status, q).toBe(200);
      expect(JSON.stringify(res.json), q).not.toContain('@example.test');
    }
    const people = (await search(ann, 'mia')).json.people as J[];
    expect(Object.keys(people[0]!).sort()).toEqual(['id', 'name', 'role']);
  });

  it('the quick palette results stay: boards and people by the words, #number first', async () => {
    const a = await card(todo, 'Roadmap review');
    const n = (await db.card.findUniqueOrThrow({where: {id: a}, select: {number: true}})).number!;
    const res = await search(ann, 'roadmap');
    expect((res.json.boards as J[]).map(b => b.name)).toEqual(['Roadmap']);
    expect((res.json.cards as J[]).map(c => c.title)).toEqual(['Roadmap review']);
    expect((await search(ann, 'roadmap is:open')).json.boards).toEqual([]); // operators: cards only
    const byNumber = await search(ann, `#${n}`);
    expect((byNumber.json.cards as J[])[0]).toMatchObject({id: a, number: n});
  });
});
