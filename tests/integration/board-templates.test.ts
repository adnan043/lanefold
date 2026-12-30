import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {MAX_BOARD_TEMPLATES} from '../../src/server/board-template';
import {invalidateAppSettings} from '../../src/server/entitlements';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

type J = Record<string, any>;

/** Board templates with content (docs/product/features/board-templates.md), real Postgres. */
describe.skipIf(!DATABASE_URL)('board templates (integration, real Postgres)', () => {
  let ann: Browser; // owner of A
  let mia: Browser; // member of A
  let vic: Browser; // viewer of A
  let bob: Browser; // owner of B
  let wsA: number;
  let wsB: number;
  let board: number;
  let lanes: number[];
  let ids: {ann: number; mia: number};
  let n = 0;
  const key = () => `tplkey-${Date.now().toString(36)}-${(n++).toString().padStart(6, '0')}`;

  const resetPlans = async () => {
    await db.$executeRaw`UPDATE plan_limits SET max_members = 10, max_boards = 10, max_file_bytes = 10485760, flow_runs_per_month = 250, audit_log = false WHERE plan = 'free'`;
    await db.appSettings.update({where: {id: 1}, data: {billingMode: 'PAID', graceDays: 14}});
    await invalidateAppSettings();
  };

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await resetPlans();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.61');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.62');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.63');
    mia = await signedIn(app, 'mia@example.test', undefined, '203.0.113.64');
    wsA = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    wsB = (await bob.post('/site-api/workspaces', {name: 'Beta'})).json.workspace.id;
    ids = {ann: await userId('ann@example.test'), mia: await userId('mia@example.test')};
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: await userId('vic@example.test'), role: 'viewer'}});
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: ids.mia, role: 'member'}});
    board = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Roadmap', lanes: ['To do', 'Doing', 'Done']})).json.board.id;
    lanes = (await db.lane.findMany({where: {boardId: board}, orderBy: {position: 'asc'}, select: {id: true}})).map(l => l.id);
  });

  /** A board with content, people and things that must never travel, straight in the database. */
  async function richBoard() {
    const label = await db.label.create({data: {boardId: board, workspaceId: wsA, name: 'Bug', colorHex: '#E5484D'}});
    const field = await db.customField.create({data: {boardId: board, workspaceId: wsA, name: 'Size', type: 'dropdown', position: 0}});
    const [small, large] = await Promise.all([
      db.customFieldOption.create({data: {fieldId: field.id, workspaceId: wsA, name: 'S', colorHex: '#0090FF'}}),
      db.customFieldOption.create({data: {fieldId: field.id, workspaceId: wsA, name: 'L', colorHex: '#E5484D'}}),
    ]);
    const person = await db.customField.create({data: {boardId: board, workspaceId: wsA, name: 'Owner', type: 'person', position: 1}});
    const today = new Date();
    const due = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 5));
    const parent = await db.card.create({
      data: {boardId: board, laneId: lanes[0]!, workspaceId: wsA, title: 'Parent card', descriptionMd: 'Body', position: 'a0', number: 1, priority: 'high', coverColor: 'red', dueDate: due, createdBy: ids.ann},
    });
    const child = await db.card.create({data: {boardId: board, laneId: lanes[1]!, workspaceId: wsA, title: 'Child card', position: 'a0', number: 2, parentCardId: parent.id, completedAt: new Date(), createdBy: ids.ann}});
    await db.card.create({data: {boardId: board, laneId: lanes[0]!, workspaceId: wsA, title: 'Archived card', position: 'a1', number: 3, archivedAt: new Date(), createdBy: ids.ann}});
    await db.cardLabel.create({data: {cardId: parent.id, labelId: label.id}});
    await db.cardMember.create({data: {cardId: parent.id, userId: ids.mia, workspaceId: wsA}});
    await db.cardWatcher.create({data: {cardId: parent.id, userId: ids.mia, workspaceId: wsA}}).catch(() => undefined);
    await db.cardFieldValue.create({data: {cardId: parent.id, fieldId: field.id, workspaceId: wsA, optionId: large.id}});
    await db.cardFieldValue.create({data: {cardId: parent.id, fieldId: person.id, workspaceId: wsA, personId: ids.mia}});
    const list = await db.checklist.create({data: {cardId: parent.id, workspaceId: wsA, title: 'Steps', position: 'a0'}});
    await db.checklistItem.create({data: {checklistId: list.id, workspaceId: wsA, text: 'Write it', position: 'a0', assigneeId: ids.mia, doneAt: new Date()}});
    await db.checklistItem.create({data: {checklistId: list.id, workspaceId: wsA, text: 'Ship it', position: 'a1'}});
    await db.card.update({where: {id: parent.id}, data: {checklistTotal: 2, checklistDone: 1}});
    await db.comment.create({data: {cardId: parent.id, workspaceId: wsA, authorId: ids.ann, bodyMd: 'ZQX secret comment mia@example.test'}});
    const flow = (name: string, config: object) =>
      db.flow.create({data: {boardId: board, workspaceId: wsA, name, triggerKind: (config as J).trigger.kind, config, createdBy: ids.ann}});
    await flow('Done means complete', {trigger: {kind: 'card_moved', laneId: lanes[2]}, conditions: [], actions: [{type: 'complete', done: true}, {type: 'assign', userId: ids.mia}]});
    await flow('Size it', {trigger: {kind: 'card_created', laneId: lanes[0]}, conditions: [], actions: [{type: 'set_field', fieldId: field.id, value: small.id}, {type: 'add_label', labelId: label.id}]});
    await flow('Only Mia', {trigger: {kind: 'card_created', laneId: null}, conditions: [{type: 'member', userId: ids.mia, has: true}], actions: [{type: 'complete', done: true}]});
    await flow('Elsewhere', {trigger: {kind: 'card_button'}, conditions: [], actions: [{type: 'email', to: 'user', userId: ids.mia, subject: 'Hi', body: 'There'}]});
    return {parent, child, label, field, small, large};
  }

  const save = (who: Browser, body: object = {name: 'Roadmap template'}) => who.post(`/site-api/boards/${board}/save-template`, body);
  const fromTemplate = (who: Browser, body: object, ws = wsA) => who.post(`/site-api/workspaces/${ws}/boards/from-template`, {name: 'New board', key: key(), ...body});

  it('signed out: 401 on every route', async () => {
    const anon = new Browser(app);
    expect((await anon.get(`/site-api/workspaces/${wsA}/board-templates`)).status).toBe(401);
    expect((await anon.get('/site-api/board-templates/1')).status).toBe(401);
    expect((await anon.post(`/site-api/boards/${board}/save-template`, {name: 'x'})).status).toBe(401);
    expect((await anon.request('DELETE', '/site-api/board-templates/1')).status).toBe(401);
    expect((await anon.post(`/site-api/workspaces/${wsA}/boards/from-template`, {name: 'x', key: key(), builtin: 'sprint'})).status).toBe(401);
  });

  it('saves a board as a template: keeps content, drops people, emails, comments, archived cards and flows that name people', async () => {
    const {large} = await richBoard();
    const res = await save(ann, {name: 'Roadmap template', description: 'Our way of working'});
    expect(res.status).toBe(201);
    expect(res.json.item).toMatchObject({name: 'Roadmap template', description: 'Our way of working', lists: 3, cards: 2, mine: true});
    // Only Mia (member condition) and Elsewhere (only an email to a person) are dropped; the assign action is dropped.
    expect(res.json.dropped).toEqual({flows: 2, actions: 1});
    const row = await db.cardTemplate.findFirstOrThrow({where: {workspaceId: wsA, kind: 'board'}});
    const text = JSON.stringify(row.payload);
    expect(text).not.toMatch(/@example|secret|Archived card/);
    expect(text).not.toContain(`"userId":${ids.mia}`);
    // No id of the board travels (the exact shapes below name everything by position), and no key for a person.
    expect(text).not.toMatch(/assignee|members|watchers|comments|attachments|personId|email/);
    const p = row.payload as J;
    expect(p).toMatchObject({kind: 'board', version: 2});
    expect(p.cards.map((c: J) => c.title)).toEqual(['Parent card', 'Child card']);
    expect(p.cards[0]).toMatchObject({labels: [0], priority: 'high', cover: 'red', dueInDays: 5, fields: [{field: 0, value: 1}]});
    expect(p.cards[0].checklists).toEqual([{title: 'Steps', items: [{text: 'Write it', done: true}, {text: 'Ship it', done: false}]}]);
    expect(p.cards[1]).toMatchObject({parent: 0, done: true});
    expect(p.fields.map((f: J) => f.type)).toEqual(['dropdown', 'person']);
    expect(p.flows.map((f: J) => f.name)).toEqual(['Done means complete', 'Size it']);
    expect(p.flows[0].config.trigger).toEqual({kind: 'card_moved', laneId: 3});
    expect(p.flows[1].config.actions).toEqual([{type: 'set_field', fieldId: 1, value: 1}, {type: 'add_label', labelId: 1}]);
    // The list never loads whole payloads, but says what is in each.
    const list = await vic.get(`/site-api/workspaces/${wsA}/board-templates`);
    expect(list.status).toBe(200);
    expect(list.json.items).toEqual([expect.objectContaining({name: 'Roadmap template', lists: 3, cards: 2, mine: false})]);
    expect(list.json.canCreate).toBe(false);
    const preview = await vic.get(`/site-api/board-templates/${row.id}`);
    expect(preview.json.preview).toMatchObject({lists: [{name: 'To do', cards: 1}, {name: 'Doing', cards: 1}, {name: 'Done', cards: 0}], labels: 1, fields: 2, flows: 2});
  });

  it('saves without cards when asked', async () => {
    await richBoard();
    const res = await save(ann, {name: 'Lists only', cards: false});
    expect(res.status).toBe(201);
    expect(res.json.item.cards).toBe(0);
  });

  it('creates a board from a workspace template: ids remapped, sub-cards, relative dates, flows that work', async () => {
    await richBoard();
    const templateId = (await save(ann)).json.item.id as number;
    const res = await fromTemplate(mia, {name: 'From template', templateId});
    expect(res.status).toBe(201);
    expect(res.json.skipped).toEqual({flows: 0});
    const id = res.json.board.id as number;
    const made = await db.board.findUniqueOrThrow({
      where: {id},
      select: {
        workspaceId: true,
        nextCardNumber: true,
        lanes: {orderBy: {position: 'asc'}, select: {id: true, name: true, cardCount: true}},
        labels: {select: {id: true, name: true}},
        customFields: {select: {id: true, name: true, options: {orderBy: {id: 'asc'}, select: {id: true, name: true}}}},
        boardMembers: {select: {userId: true, role: true}},
        cards: {orderBy: {number: 'asc'}, select: {id: true, number: true, title: true, laneId: true, parentCardId: true, dueDate: true, completedAt: true, coverColor: true, checklistTotal: true, labels: {select: {labelId: true}}, members: {select: {userId: true}}, fieldValues: {select: {fieldId: true, optionId: true, personId: true}}}},
        flows: {orderBy: {id: 'asc'}, select: {name: true, config: true, createdBy: true}},
      },
    });
    expect(made.workspaceId).toBe(wsA);
    expect(made.lanes.map(l => [l.name, l.cardCount])).toEqual([['To do', 1], ['Doing', 1], ['Done', 0]]);
    expect(made.boardMembers).toEqual([{userId: ids.mia, role: 'admin'}]);
    const [parent, child] = made.cards;
    expect(parent).toMatchObject({number: 1, title: 'Parent card', laneId: made.lanes[0]!.id, coverColor: 'red', checklistTotal: 2, completedAt: null});
    expect(child).toMatchObject({number: 2, parentCardId: parent!.id, laneId: made.lanes[1]!.id});
    expect(child!.completedAt).not.toBeNull();
    expect(made.nextCardNumber).toBe(3);
    // Five days after today (the board's creation day), whatever day the template was saved.
    const t = new Date();
    expect(parent!.dueDate!.toISOString().slice(0, 10)).toBe(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 5)).toISOString().slice(0, 10));
    // New ids: the new board's own label, field and option; no person value, no assignee.
    expect(parent!.labels).toEqual([{labelId: made.labels[0]!.id}]);
    expect(parent!.members).toEqual([]);
    expect(parent!.fieldValues).toEqual([{fieldId: made.customFields.find(f => f.name === 'Size')!.id, optionId: made.customFields.find(f => f.name === 'Size')!.options[1]!.id, personId: null}]);
    expect(await db.comment.count({where: {card: {boardId: id}}})).toBe(0);
    expect(await db.checklistItem.count({where: {checklist: {card: {boardId: id}}, assigneeId: {not: null}}})).toBe(0);
    expect(made.flows.map(f => f.name)).toEqual(['Done means complete', 'Size it']);
    expect((made.flows[0]!.config as J).trigger).toEqual({kind: 'card_moved', laneId: made.lanes[2]!.id});
    expect(made.flows.every(f => f.createdBy === ids.mia)).toBe(true);
    // The flow works on the new board: moving a card into Done completes it.
    expect((await mia.post(`/site-api/cards/${parent!.id}/move`, {laneId: made.lanes[2]!.id, afterId: null})).status).toBe(200);
    expect((await db.card.findUniqueOrThrow({where: {id: parent!.id}})).completedAt).not.toBeNull();
    // Activity says where it came from.
    const act = await db.activity.findFirstOrThrow({where: {boardId: id, kind: 'board.from_template'}});
    expect(act.meta).toMatchObject({name: 'Roadmap template'});
    // Keep cards off: lists, labels and flows, no cards.
    const bare = await fromTemplate(mia, {name: 'Bare', templateId, cards: false});
    expect(bare.status).toBe(201);
    expect(await db.card.count({where: {boardId: bare.json.board.id}})).toBe(0);
    expect(await db.lane.count({where: {boardId: bare.json.board.id}})).toBe(3);
  });

  it('creates a board from a built-in starter, list names in the person\u2019s language, with its sample content', async () => {
    const res = await fromTemplate(ann, {builtin: 'sprint', listNames: ['Rückstand', 'In Arbeit', 'Prüfung', 'Erledigt']});
    expect(res.status).toBe(201);
    const id = res.json.board.id as number;
    expect((await db.lane.findMany({where: {boardId: id}, orderBy: {position: 'asc'}})).map(l => l.name)).toEqual(['Rückstand', 'In Arbeit', 'Prüfung', 'Erledigt']);
    expect(await db.card.count({where: {boardId: id}})).toBeGreaterThan(3);
    expect(await db.card.count({where: {boardId: id, parentCardId: {not: null}}})).toBe(1);
    expect(await db.flow.count({where: {boardId: id}})).toBe(1);
    expect((await fromTemplate(ann, {builtin: 'sprint', listNames: ['Only one']})).status).toBe(422);
    expect((await fromTemplate(ann, {builtin: 'nope'})).status).toBe(422);
    expect((await fromTemplate(ann, {})).status).toBe(422);
    expect((await fromTemplate(ann, {builtin: 'blank'})).status).toBe(201);
  });

  it('is idempotent: a retry with the same key answers the same board', async () => {
    const k = key();
    const body = {name: 'Once', key: k, builtin: 'personal'};
    const [a, b] = await Promise.all([ann.post(`/site-api/workspaces/${wsA}/boards/from-template`, body), ann.post(`/site-api/workspaces/${wsA}/boards/from-template`, body)]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.json.board.id).toBe(a.json.board.id);
    const c = await ann.post(`/site-api/workspaces/${wsA}/boards/from-template`, body);
    expect(c.json.board.id).toBe(a.json.board.id);
    expect(await db.board.count({where: {workspaceId: wsA, name: 'Once'}})).toBe(1);
    // The same key with another request is refused.
    expect((await ann.post(`/site-api/workspaces/${wsA}/boards/from-template`, {...body, name: 'Other'})).status).toBe(409);
  });

  it('counts against the board limit like any new board', async () => {
    await db.board.createMany({data: Array.from({length: 9}, (_, i) => ({workspaceId: wsA, name: `Seed ${i}`}))});
    const res = await fromTemplate(ann, {builtin: 'sprint'});
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('board_limit_reached');
    expect(await db.board.count({where: {workspaceId: wsA}})).toBe(10);
  });

  it('is rate limited by the hourly board cap (20 a person), and a replay of a made board still answers it', async () => {
    const k = key();
    const first = await ann.post(`/site-api/workspaces/${wsA}/boards/from-template`, {name: 'First', key: k, builtin: 'blank'});
    expect(first.status).toBe(201);
    await db.workspace.update({where: {id: wsA}, data: {plan: 'pro'}});
    await db.board.createMany({data: Array.from({length: 20}, (_, i) => ({workspaceId: wsA, name: `Recent ${i}`, createdBy: ids.ann}))});
    const res = await fromTemplate(ann, {builtin: 'sprint'});
    expect(res.status).toBe(429);
    expect(res.json.error).toBe('board_rate_limited');
    const replay = await ann.post(`/site-api/workspaces/${wsA}/boards/from-template`, {name: 'First', key: k, builtin: 'blank'});
    expect(replay.status).toBe(201);
    expect(replay.json.board.id).toBe(first.json.board.id);
  });

  it('skips flows where the plan has no Flows', async () => {
    await db.$executeRaw`UPDATE plan_limits SET flow_runs_per_month = 0 WHERE plan = 'free'`;
    await invalidateAppSettings();
    const res = await fromTemplate(ann, {builtin: 'content'});
    expect(res.status).toBe(201);
    expect(res.json.skipped).toEqual({flows: 1});
    expect(await db.flow.count({where: {boardId: res.json.board.id}})).toBe(0);
  });

  it('another workspace gets 404; a viewer gets 403; deleting is for the author or an admin', async () => {
    await richBoard();
    const templateId = (await save(ann)).json.item.id as number;
    expect((await bob.get(`/site-api/workspaces/${wsA}/board-templates`)).status).toBe(404);
    expect((await bob.get(`/site-api/board-templates/${templateId}`)).status).toBe(404);
    expect((await save(bob)).status).toBe(404);
    expect((await bob.request('DELETE', `/site-api/board-templates/${templateId}`)).status).toBe(404);
    expect((await fromTemplate(bob, {templateId})).status).toBe(404);
    // bob's own workspace cannot use A's template either.
    expect((await fromTemplate(bob, {templateId}, wsB)).status).toBe(404);
    expect(await db.board.count({where: {workspaceId: wsB}})).toBe(0);

    expect((await save(vic)).status).toBe(403);
    expect((await fromTemplate(vic, {builtin: 'sprint'})).status).toBe(403);
    expect((await vic.request('DELETE', `/site-api/board-templates/${templateId}`)).status).toBe(403);
    // A member who is not a board admin cannot save it.
    expect((await save(mia)).status).toBe(403);
    expect((await mia.request('DELETE', `/site-api/board-templates/${templateId}`)).status).toBe(403);
    expect((await ann.request('DELETE', `/site-api/board-templates/${templateId}`)).status).toBe(200);
    expect((await ann.request('DELETE', `/site-api/board-templates/${templateId}`)).status).toBe(404);
  });

  it('a private board needs the confirmation; the workspace keeps at most 30', async () => {
    await db.board.update({where: {id: board}, data: {visibility: 'private'}});
    const res = await save(ann);
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('template_private_board');
    expect((await save(ann, {name: 'Private', sharePrivate: true})).status).toBe(201);
    await db.cardTemplate.createMany({data: Array.from({length: MAX_BOARD_TEMPLATES - 1}, (_, i) => ({workspaceId: wsA, kind: 'board', name: `T${i}`, payload: {lanes: ['A']}}))});
    const full = await save(ann, {name: 'One too many', sharePrivate: true});
    expect(full.status).toBe(409);
    expect(full.json.error).toBe('limit_reached');
  });

  it('reads a version 1 row; never uses a stored row that does not parse', async () => {
    const v1 = await db.cardTemplate.create({data: {workspaceId: wsA, kind: 'board', name: 'Old', payload: {lanes: ['Now', 'Later']}}});
    const bad = await db.cardTemplate.create({data: {workspaceId: wsA, kind: 'board', name: 'Bad', payload: {kind: 'board', version: 2, cards: [{list: 0, title: 'x', assignees: [ids.mia]}]}}});
    const made = await fromTemplate(ann, {templateId: v1.id});
    expect(made.status).toBe(201);
    expect((await db.lane.findMany({where: {boardId: made.json.board.id}, orderBy: {position: 'asc'}})).map(l => l.name)).toEqual(['Now', 'Later']);
    expect((await fromTemplate(ann, {templateId: bad.id})).status).toBe(404);
    expect((await ann.get(`/site-api/board-templates/${bad.id}`)).status).toBe(404);
    // Neither is a row of an unknown version or shape listed; a version 1 row is.
    const {id: old} = v1;
    await db.cardTemplate.createMany({
      data: [
        {payload: {kind: 'board', version: 3, lists: []}},
        {payload: {kind: 'board', version: 2, lists: [], people: []}},
        {payload: {kind: 'board', version: 2, lists: {}}},
        {payload: {lanes: 'A'}},
        {payload: ['A']},
      ].map((r, i) => ({...r, workspaceId: wsA, kind: 'board', name: `Bad ${i}`})),
    });
    expect(((await ann.get(`/site-api/workspaces/${wsA}/board-templates`)).json.items as J[]).map(i => i.id)).toEqual([old]);
  });

  it('refuses the read-only demo admin on every write (D11)', async () => {
    const demo = await signedIn(app, 'demo@example.test', undefined, '203.0.113.69');
    const demoId = await userId('demo@example.test');
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: demoId, role: 'admin'}});
    const role = await db.role.upsert({
      where: {slug: 'demo-read-only'},
      create: {slug: 'demo-read-only', name: 'Demo (read-only)', description: 'The store preview demo admin.'},
      update: {},
    });
    await db.userRole.create({data: {userId: demoId, roleId: role.id}});
    const templateId = (await save(ann)).json.item.id as number;
    expect((await demo.get(`/site-api/workspaces/${wsA}/board-templates`)).status).toBe(200); // reading still works
    expect((await demo.post(`/site-api/boards/${board}/save-template`, {name: 'x'})).status).toBe(403);
    expect((await demo.request('DELETE', `/site-api/board-templates/${templateId}`)).status).toBe(403);
    expect((await fromTemplate(demo, {builtin: 'sprint'})).status).toBe(403);
    expect(await db.cardTemplate.count({where: {workspaceId: wsA}})).toBe(1);
  });

  it('audits saving and deleting a template (ids and counts only)', async () => {
    const id = (await save(ann)).json.item.id as number;
    expect((await ann.request('DELETE', `/site-api/board-templates/${id}`)).status).toBe(200);
    const events = await db.auditEvent.findMany({where: {targetType: 'board_template', targetId: String(id)}, orderBy: {id: 'asc'}, select: {action: true, meta: true}});
    expect(events.map(e => e.action)).toEqual(['board_template.created', 'board_template.deleted']);
    expect(events[1]!.meta).toEqual({workspaceId: wsA, own: true});
  });
});
