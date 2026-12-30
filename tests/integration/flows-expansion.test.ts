import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

import {app} from '../../src/server/app';
// The job handlers (flow-events sweeps and emails run locally when sent, as in the Preview).
import '../../src/server/background';
import {invalidateAppSettings} from '../../src/server/entitlements';
import {epochHour} from '../../src/server/flows/email';
import {runFlowEmail} from '../../src/server/flows/mailer';
import {sweepFlowData} from '../../src/server/flows/cleanup';
import {dayInZone} from '../../src/server/flows/conditions';
import {latestSlot} from '../../src/server/flows/schedule';
import {runDailyFlows, runSweepPage} from '../../src/server/jobs/flows';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

type J = Record<string, any>;

/** Roadmap item 11 (docs/product/features/flows-expansion.md): buttons, new triggers and actions, schedules, email, run log. */
describe.skipIf(!DATABASE_URL)('flows expansion (integration, real Postgres)', () => {
  let ann: Browser; // owner of workspace A (board admin)
  let bob: Browser; // owner of workspace B: no seat in A
  let mia: Browser; // member of A: can write, not a board admin
  let vic: Browser; // viewer of A
  let ws: number;
  let board: number;
  let other: number; // a second board of A
  let lanes: number[];
  let otherLanes: number[];
  let label: number;
  let annId: number;
  let miaId: number;

  beforeAll(async () => {
    configureEnv();
    await db.appSettings.update({where: {id: 1}, data: {billingMode: 'FREE_FOR_ALL'}});
    await invalidateAppSettings();
  });
  afterAll(async () => {
    await db.appSettings.update({where: {id: 1}, data: {billingMode: 'PAID'}});
    await invalidateAppSettings();
    await db.$disconnect();
  });
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.81');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.82');
    mia = await signedIn(app, 'mia@example.test', undefined, '203.0.113.83');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.84');
    annId = await userId('ann@example.test');
    miaId = await userId('mia@example.test');
    ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    await bob.post('/site-api/workspaces', {name: 'Beta'});
    await db.workspaceMember.create({data: {workspaceId: ws, userId: miaId, role: 'member'}});
    await db.workspaceMember.create({data: {workspaceId: ws, userId: await userId('vic@example.test'), role: 'viewer'}});
    board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Roadmap', lanes: ['To do', 'Doing', 'Done']})).json.board.id;
    other = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Archive', lanes: ['Inbox', 'Later']})).json.board.id;
    lanes = (await ann.get(`/site-api/boards/${board}`)).json.lanes.map((l: J) => l.id);
    otherLanes = (await ann.get(`/site-api/boards/${other}`)).json.lanes.map((l: J) => l.id);
    label = (await ann.post(`/site-api/boards/${board}/labels`, {name: 'Auto', colorHex: '#ff0000'})).json.label.id;
  });

  const flow = async (body: J, who = ann) => {
    const res = await who.post(`/site-api/boards/${board}/flows`, {name: 'F', ...body});
    return res;
  };
  const made = async (body: J) => {
    const res = await flow(body);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.flow.id as number;
  };
  const addCard = async (lane = lanes[0]!, title = 'Card') => (await ann.post(`/site-api/lanes/${lane}/cards`, {title})).json.items[0].id as number;
  const press = (id: number, cardId?: number, who = ann) => who.post(`/site-api/flows/${id}/run`, cardId ? {cardId} : {});
  const runs = async () => (await db.flowRunCount.findMany({where: {workspaceId: ws}, select: {runs: true}, take: 2})).reduce((n, r) => n + r.runs, 0);
  const log = (flowId: number) => db.flowRun.findMany({where: {flowId}, orderBy: {id: 'asc'}, take: 500});

  async function makeDemo(): Promise<Browser> {
    const demo = await signedIn(app, 'demo@example.test', undefined, '203.0.113.96');
    const demoId = await userId('demo@example.test');
    const role = await db.role.upsert({
      where: {slug: 'demo-read-only'},
      create: {slug: 'demo-read-only', name: 'Demo (read-only)', description: 'The store preview demo admin.'},
      update: {},
      select: {id: true},
    });
    await db.userRole.create({data: {userId: demoId, roleId: role.id}});
    await db.workspaceMember.create({data: {workspaceId: ws, userId: demoId, role: 'admin'}});
    return demo;
  }

  it('buttons and run log: other workspace 404, viewer 403, signed out 401, demo admin refused on every write', async () => {
    const button = await made({trigger: {kind: 'card_button'}, actions: [{type: 'comment', body: 'Pressed'}]});
    const card = await addCard();
    const out = new Browser(app, '203.0.113.99');
    const demo = await makeDemo();

    expect((await ann.get(`/site-api/boards/${board}/buttons`)).json).toEqual({card: [{id: button, name: 'F'}], board: []});
    expect((await mia.get(`/site-api/boards/${board}/buttons`)).status).toBe(200);
    expect((await bob.get(`/site-api/boards/${board}/buttons`)).status).toBe(404);
    expect((await vic.get(`/site-api/boards/${board}/buttons`)).status).toBe(403);
    expect((await out.get(`/site-api/boards/${board}/buttons`)).status).toBe(401);

    expect((await press(button, card, bob)).status).toBe(404);
    expect((await press(button, card, vic)).status).toBe(403);
    expect((await press(button, card, out)).status).toBe(401);
    expect((await press(button, card, demo)).status).toBe(403);
    expect(await db.comment.count({where: {cardId: card}})).toBe(0);
    // A member who can write presses it.
    expect((await press(button, card, mia)).json).toMatchObject({status: 'ok', actionsDone: 1});

    expect((await bob.get(`/site-api/flows/${button}/runs`)).status).toBe(404);
    expect((await mia.get(`/site-api/flows/${button}/runs`)).status).toBe(403);
    expect((await out.get(`/site-api/flows/${button}/runs`)).status).toBe(401);
    const runLog = await ann.get(`/site-api/flows/${button}/runs`);
    expect(runLog.status).toBe(200);
    expect(runLog.json.items).toEqual([expect.objectContaining({status: 'ok', actionsDone: 1, card: expect.objectContaining({id: card, title: 'Card'})})]);

    // The demo admin may not create, change or delete flows either.
    expect((await flow({trigger: {kind: 'card_button'}, actions: [{type: 'archive'}]}, demo)).status).toBe(403);
    expect((await demo.request('PATCH', `/site-api/flows/${button}`, {name: 'x'})).status).toBe(403);
    expect((await demo.request('DELETE', `/site-api/flows/${button}`)).status).toBe(403);
    expect(await db.flow.count({where: {boardId: board}})).toBe(1);
  });

  it('a card button runs its actions now, counts one run and logs it; a card that does not match is skipped and spends none', async () => {
    const field = (await ann.post(`/site-api/boards/${board}/fields`, {name: 'Team', type: 'text'})).json.field?.id as number;
    expect(field).toBeTruthy();
    // The editor's pick lists come with the flows list: the board's labels and the fields a flow can set.
    const list = (await ann.get(`/site-api/boards/${board}/flows`)).json;
    expect(list.fields).toEqual(expect.arrayContaining([expect.objectContaining({id: field, name: 'Team', type: 'text'})]));
    expect(Array.isArray(list.labels)).toBe(true);
    const button = await made({
      trigger: {kind: 'card_button'},
      conditions: [{type: 'priority', priority: 'high', is: false}],
      actions: [
        {type: 'set_priority', priority: 'high'},
        {type: 'complete', done: true},
        {type: 'add_checklist', title: 'Launch', items: ['Write', 'Ship']},
        {type: 'set_due', days: 2, hour: 9},
        {type: 'set_field', fieldId: field, value: 'Web'},
      ],
    });
    const card = await addCard();
    const before = await runs();
    const res = await press(button, card);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({status: 'ok', reason: null, actionsDone: 5});
    const row = await db.card.findUniqueOrThrow({where: {id: card}, select: {priority: true, completedAt: true, checklistTotal: true, dueDate: true, dueAt: true}});
    expect(row.priority).toBe('high');
    expect(row.completedAt).not.toBeNull();
    expect(row.checklistTotal).toBe(2);
    const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect(row.dueDate?.toISOString().slice(0, 10)).toBe(day);
    expect(row.dueAt?.toISOString()).toBe(`${day}T09:00:00.000Z`);
    expect((await db.cardFieldValue.findFirstOrThrow({where: {cardId: card, fieldId: field}})).textValue).toBe('Web');
    const acts = await db.activity.findMany({where: {cardId: card, actorId: null}, take: 20});
    expect(acts.length).toBeGreaterThanOrEqual(5);
    expect(acts.every(a => (a.meta as J).flowId === button)).toBe(true);
    expect(await runs()).toBe(before + 1);

    // Now priority is high: the condition fails, nothing runs, no run is spent.
    expect((await press(button, card)).json).toEqual({status: 'skipped', reason: 'conditions', actionsDone: 0});
    expect(await runs()).toBe(before + 1);
    expect((await log(button)).map(r => [r.status, r.reason])).toEqual([['ok', null], ['skipped', 'conditions']]);

    // A card of another board, an archived card, a missing card id, a switched-off button.
    const elsewhere = await addCard(otherLanes[0]);
    expect((await press(button, elsewhere)).status).toBe(404);
    expect((await press(button)).status).toBe(422);
    await ann.post(`/site-api/cards/${card}/archive`);
    expect((await press(button, card)).status).toBe(404);
    const fresh = await addCard();
    await ann.request('PATCH', `/site-api/flows/${button}`, {enabled: false});
    expect((await press(button, fresh)).status).toBe(404);
  });

  it('new event triggers run their flows, chain through actions, and never notify the person who caused them', async () => {
    const labelFlow = await made({name: 'On label', trigger: {kind: 'label_added', labelId: label}, actions: [{type: 'set_priority', priority: 'urgent'}]});
    await made({name: 'On member', trigger: {kind: 'member_added', userId: miaId}, actions: [{type: 'comment', body: 'Welcome'}]});
    await made({name: 'On done', trigger: {kind: 'card_completed'}, actions: [{type: 'move', laneId: lanes[2]}]});
    await made({name: 'On due', trigger: {kind: 'due_set'}, actions: [{type: 'add_label', labelId: label}]});
    await made({name: 'On checklist', trigger: {kind: 'checklist_done'}, actions: [{type: 'complete', done: true}]});
    await made({name: 'On archive', trigger: {kind: 'card_archived'}, actions: [{type: 'notify', target: 'assignees'}]});
    expect((await flow({name: 'Bad', trigger: {kind: 'card_archived'}, actions: [{type: 'comment', body: 'x'}]})).status).toBe(422);

    const a = await addCard();
    await ann.request('PUT', `/site-api/cards/${a}/labels/${label}`);
    expect((await db.card.findUniqueOrThrow({where: {id: a}})).priority).toBe('urgent');
    // Putting the same label on again fires nothing new.
    expect((await log(labelFlow)).length).toBe(1);

    await ann.request('PUT', `/site-api/cards/${a}/members/${miaId}`);
    await ann.request('PUT', `/site-api/cards/${a}/members/${annId}`);
    expect(await db.comment.count({where: {cardId: a, authorId: null}})).toBe(1); // only for Mia

    // Due date set -> label added (already there) ; completing -> moved to Done.
    const b = await addCard();
    await ann.request('PATCH', `/site-api/cards/${b}/details`, {dueDate: '2027-02-01'});
    expect(await db.cardLabel.count({where: {cardId: b, labelId: label}})).toBe(1);
    // ...and that label chained into "On label" (priority urgent).
    expect((await db.card.findUniqueOrThrow({where: {id: b}})).priority).toBe('urgent');

    // The last open checklist item ticked -> complete -> (chain) moved to Done.
    const c = await addCard();
    const list = (await ann.post(`/site-api/cards/${c}/checklists`, {title: 'Steps'})).json.checklist.id;
    const items = (await ann.post(`/site-api/checklists/${list}/items`, {texts: ['one', 'two']})).json.items.map((i: J) => i.id);
    await ann.request('PATCH', `/site-api/checklist-items/${items[0]}`, {done: true});
    expect((await db.card.findUniqueOrThrow({where: {id: c}})).completedAt).toBeNull();
    await ann.request('PATCH', `/site-api/checklist-items/${items[1]}`, {done: true});
    const done = await db.card.findUniqueOrThrow({where: {id: c}, select: {completedAt: true, laneId: true}});
    expect(done.completedAt).not.toBeNull();
    expect(done.laneId).toBe(lanes[2]);

    // Archived: the assignees hear about it, but not Ann, who archived it.
    await db.notification.deleteMany({});
    await ann.post(`/site-api/cards/${a}/archive`);
    const notes = await db.notification.findMany({where: {cardId: a}, select: {userId: true}, take: 10});
    expect(notes.map(n => n.userId)).toEqual([miaId]);
  });

  it('a board button runs over many cards in pages from the flow-events job, one run per card, and frees its sweep', async () => {
    const button = await made({trigger: {kind: 'board_button', laneId: lanes[0]}, actions: [{type: 'comment', body: 'Swept'}]});
    const ids: number[] = [];
    for (let i = 0; i < 6; i++) {
      ids.push(...((await ann.post(`/site-api/lanes/${lanes[0]}/cards`, {titles: Array.from({length: 20}, (_, j) => `c${i}-${j}`)})).json.items as J[]).map(c => c.id as number));
    }
    const elsewhere = await addCard(lanes[1]);
    expect(ids).toHaveLength(120);
    expect((await ann.get(`/site-api/boards/${board}/buttons`)).json.board).toEqual([{id: button, name: 'F', laneId: lanes[0]}]);
    const res = await press(button);
    expect(res.status).toBe(202);
    expect(res.json).toEqual({queued: 120});
    const counts = await db.card.findMany({where: {id: {in: ids}}, select: {commentCount: true}, take: 200});
    expect(counts.every(c => c.commentCount === 1)).toBe(true);
    expect((await db.card.findUniqueOrThrow({where: {id: elsewhere}})).commentCount).toBe(0);
    expect(await runs()).toBe(120);
    const row = await db.flow.findUniqueOrThrow({where: {id: button}, select: {resumeAfter: true, sweepAt: true}});
    expect(row).toEqual({resumeAfter: null, sweepAt: null});
    // The log keeps the newest 50 (plus at most one page written after the trim).
    const kept = await log(button);
    expect(kept.length).toBeLessThanOrEqual(100);
    expect(kept.at(-1)!.cardId).toBe(ids.at(-1));
    // A running sweep refuses a second press; a dead one (no heartbeat for 10 minutes) may be restarted.
    await db.flow.update({where: {id: button}, data: {resumeAfter: 0, sweepAt: new Date()}});
    expect((await press(button)).status).toBe(409);
    await db.flow.update({where: {id: button}, data: {sweepAt: new Date(Date.now() - 11 * 60_000)}});
    expect((await press(button)).status).toBe(202);
    // Board buttons and card buttons: 10 of each per board.
    for (let i = 0; i < 9; i++) await made({name: `B${i}`, trigger: {kind: 'board_button'}, actions: [{type: 'archive'}]});
    const eleventh = await flow({name: 'B10', trigger: {kind: 'board_button'}, actions: [{type: 'archive'}]});
    expect(eleventh.status).toBe(409);
    expect(eleventh.json.error).toBe('button_limit');
  });

  it('a weekly schedule runs once per period from the hourly job, over its list', async () => {
    const trigger = {kind: 'schedule', every: 'week', day: 1, hour: 9, laneId: lanes[1]} as const;
    const id = await made({trigger, actions: [{type: 'add_label', labelId: label}]});
    // Saved now: the first run is the NEXT slot, never one already past.
    const last = latestSlot(trigger, new Date());
    expect((await db.flow.findUniqueOrThrow({where: {id}})).lastRunOn?.toISOString().slice(0, 10)).toBe(last.toISOString().slice(0, 10));
    const next = new Date(last.getTime() + 7 * 86_400_000);
    const card = await addCard(lanes[1]);
    const skip = await addCard(lanes[0]);
    expect((await runDailyFlows(db, new Date(next.getTime() - 3_600_000))).schedules).toBe(0);
    expect((await runDailyFlows(db, new Date(next.getTime() + 600_000))).schedules).toBe(1);
    expect((await runDailyFlows(db, new Date(next.getTime() + 4_200_000))).schedules).toBe(0);
    expect(await db.cardLabel.count({where: {cardId: card, labelId: label}})).toBe(1);
    expect(await db.cardLabel.count({where: {cardId: skip}})).toBe(0);
    expect((await db.flow.findUniqueOrThrow({where: {id}})).lastRunOn?.toISOString().slice(0, 10)).toBe(next.toISOString().slice(0, 10));
  });

  it('moves a card to a list of another board of the workspace, checked on save and through the shared move', async () => {
    const beta = (await db.workspace.findFirstOrThrow({where: {name: 'Beta'}})).id;
    const bobBoard = (await bob.post(`/site-api/workspaces/${beta}/boards`, {name: 'B', lanes: ['X']})).json.board.id;
    const bobLane = (await bob.get(`/site-api/boards/${bobBoard}`)).json.lanes[0].id;
    expect((await flow({trigger: {kind: 'card_button'}, actions: [{type: 'move_board', boardId: bobBoard, laneId: bobLane}]})).status).toBe(422);
    expect((await flow({trigger: {kind: 'card_button'}, actions: [{type: 'move_board', boardId: other, laneId: lanes[0]}]})).status).toBe(422);
    expect((await flow({trigger: {kind: 'card_button'}, actions: [{type: 'move_board', boardId: board, laneId: lanes[1]}]})).status).toBe(422);
    await ann.post(`/site-api/boards/${other}/labels`, {name: 'auto', colorHex: '#00ff00'});
    const button = await made({trigger: {kind: 'card_button'}, actions: [{type: 'move_board', boardId: other, laneId: otherLanes[1]}, {type: 'comment', body: 'too late'}]});
    const card = await addCard();
    await ann.request('PUT', `/site-api/cards/${card}/labels/${label}`);
    expect((await press(button, card)).json).toMatchObject({status: 'ok', actionsDone: 1});
    const row = await db.card.findUniqueOrThrow({where: {id: card}, select: {boardId: true, laneId: true, commentCount: true}});
    expect(row).toEqual({boardId: other, laneId: otherLanes[1], commentCount: 0});
    expect(await db.cardBoardExit.count({where: {cardId: card, boardId: board}})).toBe(1);
    const moved = await db.activity.findMany({where: {cardId: card, kind: 'card.moved'}, select: {boardId: true, actorId: true}, take: 5});
    expect(moved.map(m => m.boardId).sort()).toEqual([board, other].sort());
    expect(moved.every(m => m.actorId === null)).toBe(true);
    // The label followed by name.
    const labels = await db.cardLabel.findMany({where: {cardId: card}, select: {label: {select: {boardId: true}}}, take: 5});
    expect(labels.map(l => l.label.boardId)).toEqual([other]);
    // In the run log the card is still shown to Ann (she can open the other board).
    expect((await ann.get(`/site-api/flows/${button}/runs`)).json.items[0].card).toMatchObject({id: card, boardId: other});
  });

  it('the email action: only consenting people who can read the board, never the presser, one per hour, a daily cap, our own keys', async () => {
    const card = await addCard();
    await ann.request('PUT', `/site-api/cards/${card}/members/${annId}`);
    await ann.request('PUT', `/site-api/cards/${card}/members/${miaId}`);
    const vicId = await userId('vic@example.test');
    await db.cardMember.create({data: {cardId: card, userId: vicId, workspaceId: ws}});
    // Ann and Vic turned notification emails on; Mia did not.
    for (const id of [annId, vicId]) await db.userProfile.upsert({where: {userId: id}, create: {userId: id, emailNotifyMode: 'immediate'}, update: {emailNotifyMode: 'immediate'}});
    await db.userProfile.upsert({where: {userId: miaId}, create: {userId: miaId, emailNotifyMode: 'off'}, update: {emailNotifyMode: 'off'}});
    const button = await made({trigger: {kind: 'card_button'}, actions: [{type: 'email', to: 'assignees', subject: 'About {card}', body: 'Card {card} in {list} on {board}.'}]});
    const send = vi.fn(async (_url: unknown, mail: {to: string; subject: string; text: string; idempotencyKey: string}) => ({ok: true as const, test: true, mail}));
    const hour = epochHour() + 1000; // a fresh hour (a press below may already have used this one)
    const job = (by: number | null, h = hour) => ({email: {flowId: button, workspaceId: ws, boardId: board, cardId: card, index: 0, hour: h, by}});

    expect(await runFlowEmail(db, job(null), {send: send as never})).toEqual({sent: 2});
    expect(send.mock.calls.map(c => c[1].to).sort()).toEqual(['ann@example.test', 'vic@example.test']);
    expect(send.mock.calls.map(c => c[1].idempotencyKey).sort()).toEqual([`flowmail-${button}-${card}-${annId}-${hour}`, `flowmail-${button}-${card}-${vicId}-${hour}`].sort());
    expect(send.mock.calls[0]![1].subject).toBe('About Card');
    expect(send.mock.calls[0]![1].text).toContain(`/app/b/${board}/c/${card}`);
    expect(send.mock.calls[0]![1].text).not.toContain('mia@example.test');

    // The same hour again: nobody twice.
    expect(await runFlowEmail(db, job(null), {send: send as never})).toEqual({sent: 0});
    // Another hour, pressed by Ann: only Vic.
    send.mockClear();
    expect(await runFlowEmail(db, job(annId, hour + 1), {send: send as never})).toEqual({sent: 1});
    expect(send.mock.calls[0]![1].to).toBe('vic@example.test');
    // Vic loses the board (a private board without a seat): no email.
    await db.board.update({where: {id: board}, data: {visibility: 'private'}});
    send.mockClear();
    expect(await runFlowEmail(db, job(annId, hour + 2), {send: send as never})).toEqual({sent: 0});
    await db.board.update({where: {id: board}, data: {visibility: 'workspace'}});

    // The workspace's daily cap: spent, nothing goes and the claims are given back.
    const today = new Date().toISOString().slice(0, 10);
    await db.flowEmailDay.upsert({where: {workspaceId_day: {workspaceId: ws, day: new Date(`${today}T00:00:00Z`)}}, create: {workspaceId: ws, day: new Date(`${today}T00:00:00Z`), sent: 200}, update: {sent: 200}});
    send.mockClear();
    expect(await runFlowEmail(db, job(null, hour + 3), {send: send as never})).toEqual({sent: 0});
    expect(send).not.toHaveBeenCalled();
    expect(await db.flowEmailSend.count({where: {hour: hour + 3}})).toBe(0);
    await db.flowEmailDay.deleteMany({});

    // "Try later": the claims go back and the job throws (retried with the same keys).
    const busy = vi.fn(async () => ({ok: false as const, problem: 'try_later', code: 'E', status: 503, message: 'x'}));
    await expect(runFlowEmail(db, job(null, hour + 4), {send: busy as never})).rejects.toThrow(/later/);
    expect(await db.flowEmailSend.count({where: {hour: hour + 4}})).toBe(0);
    expect(await runFlowEmail(db, job(null, hour + 4), {send: send as never})).toEqual({sent: 2});

    // Pressing the button queues the email from the job, keyed by our ids (here the fake platform refuses it).
    expect((await press(button, card)).json).toMatchObject({status: 'ok', actionsDone: 1});
  });

  it('runs out of the month\'s runs: a board button stops and the run log says so', async () => {
    await db.appSettings.update({where: {id: 1}, data: {billingMode: 'PAID'}});
    await db.$executeRaw`UPDATE plan_limits SET flow_runs_per_month = 30 WHERE plan = 'free'`;
    await invalidateAppSettings();
    try {
      const button = await made({trigger: {kind: 'board_button'}, actions: [{type: 'comment', body: 'x'}]});
      const ids: number[] = [];
      for (let i = 0; i < 3; i++) ids.push(...((await ann.post(`/site-api/lanes/${lanes[0]}/cards`, {titles: Array.from({length: 20}, (_, j) => `r${i}-${j}`)})).json.items as J[]).map(c => c.id as number));
      expect((await press(button)).status).toBe(202);
      const done = await db.card.count({where: {id: {in: ids}, commentCount: 1}});
      expect(done).toBe(30);
      expect(await runs()).toBe(30);
      const rows = await log(button);
      expect(rows.at(-1)).toMatchObject({status: 'limit', reason: 'runs_spent'});
      expect(await db.flow.findUniqueOrThrow({where: {id: button}, select: {resumeAfter: true}})).toEqual({resumeAfter: null});
      // A card button now answers "limit" and spends nothing.
      const cardButton = await made({name: 'C', trigger: {kind: 'card_button'}, actions: [{type: 'comment', body: 'y'}]});
      expect((await press(cardButton, ids[0])).json).toEqual({status: 'limit', reason: 'runs_spent', actionsDone: 0});
    } finally {
      await db.$executeRaw`UPDATE plan_limits SET flow_runs_per_month = 250 WHERE plan = 'free'`;
      await db.appSettings.update({where: {id: 1}, data: {billingMode: 'FREE_FOR_ALL'}});
      await invalidateAppSettings();
    }
  });

  it('cleans the run log after 30 days and keeps the newest', async () => {
    const button = await made({trigger: {kind: 'card_button'}, actions: [{type: 'comment', body: 'x'}]});
    await db.flowRun.createMany({data: [
      {workspaceId: ws, boardId: board, flowId: button, status: 'ok', createdAt: new Date(Date.now() - 31 * 86_400_000)},
      {workspaceId: ws, boardId: board, flowId: button, status: 'ok'},
    ]});
    const out = await sweepFlowData(db);
    expect(out.runs).toBe(1);
    expect(await db.flowRun.count({where: {flowId: button}})).toBe(1);
  });
  /* ---------------------------------------------------------------- review fixes */

  it('a move to another board stops when the person it acts for loses the SOURCE board; whoever saves the settings takes over', async () => {
    // A private board where Mia holds a board-admin seat (not a workspace admin).
    await db.board.update({where: {id: board}, data: {visibility: 'private'}});
    await db.boardMember.create({data: {boardId: board, userId: miaId, workspaceId: ws, role: 'admin'}});
    const res = await mia.post(`/site-api/boards/${board}/flows`, {name: 'Out', trigger: {kind: 'card_button'}, actions: [{type: 'move_board', boardId: other, laneId: otherLanes[0]}]});
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const button = res.json.flow.id as number;
    const card = await addCard();
    // Mia's seat goes: the flow no longer moves cards out of a board she cannot write on.
    await db.boardMember.deleteMany({where: {boardId: board, userId: miaId}});
    expect((await press(button, card)).json).toMatchObject({status: 'ok', actionsDone: 0});
    expect((await db.card.findUniqueOrThrow({where: {id: card}})).boardId).toBe(board);
    // Made a viewer instead: same answer.
    await db.boardMember.create({data: {boardId: board, userId: miaId, workspaceId: ws, role: 'viewer'}});
    expect((await press(button, card)).json).toMatchObject({actionsDone: 0});
    // Ann saves its settings: from now on it acts for Ann (who can write on both boards), and it moves.
    expect((await ann.request('PATCH', `/site-api/flows/${button}`, {actions: [{type: 'move_board', boardId: other, laneId: otherLanes[0]}]})).status).toBe(200);
    expect((await db.flow.findUniqueOrThrow({where: {id: button}})).createdBy).toBe(annId);
    expect((await press(button, card)).json).toMatchObject({status: 'ok', actionsDone: 1});
    const moved = await db.activity.findMany({where: {cardId: card, kind: 'card.moved'}, select: {boardId: true, meta: true}, take: 5});
    // The target board's row never carries the source flow's name.
    expect(moved.find(m => m.boardId === other)!.meta).not.toHaveProperty('flowName');
    expect(moved.find(m => m.boardId === board)!.meta).toMatchObject({flowId: button});
  });

  it('"card completed" and "due date set" fire from PATCH /cards/:id too (board tick, My Day, Table, Calendar)', async () => {
    await made({name: 'Done', trigger: {kind: 'card_completed'}, actions: [{type: 'comment', body: 'done!'}]});
    await made({name: 'Due', trigger: {kind: 'due_set'}, actions: [{type: 'set_priority', priority: 'high'}]});
    const card = await addCard();
    expect((await ann.request('PATCH', `/site-api/cards/${card}`, {completed: true})).status).toBe(200);
    expect(await db.comment.count({where: {cardId: card, authorId: null}})).toBe(1);
    expect((await ann.request('PATCH', `/site-api/cards/${card}`, {dueDate: '2027-03-01'})).status).toBe(200);
    expect((await db.card.findUniqueOrThrow({where: {id: card}})).priority).toBe('high');
  });

  it('runs every due schedule, page after page, and only re-reads a schedule when its next slot comes', async () => {
    const trigger = {kind: 'schedule', every: 'week', day: 1, hour: 9, laneId: lanes[1]} as const;
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) ids.push(await made({name: `S${i}`, trigger, actions: [{type: 'comment', body: `s${i}`}]}));
    const next = new Date(latestSlot(trigger, new Date()).getTime() + 7 * 86_400_000);
    const saved = await db.flow.findMany({where: {id: {in: ids}}, select: {nextRunAt: true}, take: 5});
    expect(saved.every(f => f.nextRunAt?.getTime() === next.getTime())).toBe(true);
    // Pages of 2: all five are started in one hourly run.
    expect((await runDailyFlows(db, new Date(next.getTime() + 600_000), {schedulePage: 2})).schedules).toBe(5);
    const after = await db.flow.findMany({where: {id: {in: ids}}, select: {nextRunAt: true, resumeAfter: true}, take: 5});
    expect(after.every(f => f.nextRunAt?.getTime() === next.getTime() + 7 * 86_400_000 && f.resumeAfter === null)).toBe(true);
    // An editor save with the same trigger keeps the period (no skipped run); a changed trigger starts again.
    const lastRun = (await db.flow.findUniqueOrThrow({where: {id: ids[0]}})).lastRunOn;
    await ann.request('PATCH', `/site-api/flows/${ids[0]}`, {name: 'S0b', enabled: true, trigger});
    expect((await db.flow.findUniqueOrThrow({where: {id: ids[0]}})).lastRunOn).toEqual(lastRun);
  });

  it('a sweep page that runs out of time gives the rest to the next page; a flow turned off ends its sweep', async () => {
    const button = await made({trigger: {kind: 'board_button', laneId: lanes[0]}, actions: [{type: 'comment', body: 'Swept'}]});
    const ids = ((await ann.post(`/site-api/lanes/${lanes[0]}/cards`, {titles: Array.from({length: 8}, (_, j) => `t${j}`)})).json.items as J[]).map(c => c.id as number);
    // A page with no time at all: it stops before its first card, sets the cursor back and the next page (sent here,
    // run locally) does every card.
    await db.flow.update({where: {id: button}, data: {resumeAfter: 0, sweepAt: new Date()}});
    await runSweepPage(db, {flowId: button, workspaceId: ws, after: 0, left: 200, scanned: 0, page: 0, by: annId, token: 'tst'}, {budgetMs: 0});
    expect(await db.card.count({where: {id: {in: ids}, commentCount: 1}})).toBe(8);
    expect(await db.flow.findUniqueOrThrow({where: {id: button}, select: {resumeAfter: true, sweepAt: true}})).toEqual({resumeAfter: null, sweepAt: null});
    // Turned off while a sweep runs: its next page ends it; switching on again starts clean.
    await db.flow.update({where: {id: button}, data: {resumeAfter: ids[3], sweepAt: new Date()}});
    await db.flow.update({where: {id: button}, data: {enabled: false}});
    await runSweepPage(db, {flowId: button, workspaceId: ws, after: ids[3]!, left: 200, scanned: 4, page: 1, by: annId, token: 'tst'});
    expect(await db.flow.findUniqueOrThrow({where: {id: button}, select: {resumeAfter: true}})).toEqual({resumeAfter: null});
    await db.flow.update({where: {id: button}, data: {enabled: true, resumeAfter: 5, sweepAt: new Date()}});
    await ann.request('PATCH', `/site-api/flows/${button}`, {enabled: false});
    await ann.request('PATCH', `/site-api/flows/${button}`, {enabled: true});
    expect(await db.flow.findUniqueOrThrow({where: {id: button}, select: {resumeAfter: true, sweepAt: true}})).toEqual({resumeAfter: null, sweepAt: null});
  });

  it('a sweep that ends exactly at its cap, with no card left, logs no cap', async () => {
    const button = await made({trigger: {kind: 'board_button', laneId: lanes[0]}, actions: [{type: 'comment', body: 'Swept'}]});
    for (let i = 0; i < 3; i++) await ann.post(`/site-api/lanes/${lanes[0]}/cards`, {titles: Array.from({length: i < 2 ? 20 : 10}, (_, j) => `x${i}-${j}`)});
    const sweep = async (left: number) => {
      await db.flow.update({where: {id: button}, data: {resumeAfter: 0, sweepAt: new Date()}});
      return runSweepPage(db, {flowId: button, workspaceId: ws, after: 0, left, scanned: 0, page: 0, by: annId, token: `x${left}`});
    };
    const caps = () => db.flowRun.count({where: {flowId: button, reason: {in: ['cap', 'scan_cap']}}});
    expect(await sweep(50)).toEqual({acted: 50, next: false});
    expect(await caps()).toBe(0);
    await sweep(49);
    expect(await caps()).toBe(1);
  });

  it('a board button counts its matching cards in one statement and logs no condition skips', async () => {
    const button = await made({trigger: {kind: 'board_button', laneId: lanes[0]}, conditions: [{type: 'priority', priority: 'high', is: true}], actions: [{type: 'comment', body: 'Hi'}]});
    const ids = ((await ann.post(`/site-api/lanes/${lanes[0]}/cards`, {titles: Array.from({length: 6}, (_, j) => `p${j}`)})).json.items as J[]).map(c => c.id as number);
    await db.card.updateMany({where: {id: {in: ids.slice(0, 2)}}, data: {priority: 'high'}});
    const res = await press(button);
    expect(res.json).toEqual({queued: 2});
    expect(await db.card.count({where: {id: {in: ids}, commentCount: 1}})).toBe(2);
    expect((await log(button)).map(r => r.status)).toEqual(['ok', 'ok']);
  });

  it('a card button counts "in N days" from the presser\'s own day, and setting a field to what it holds does nothing', async () => {
    const tz = 'Pacific/Kiritimati'; // UTC+14: most of the UTC day it is already tomorrow there
    await db.userProfile.upsert({where: {userId: annId}, create: {userId: annId, timezone: tz}, update: {timezone: tz}});
    const field = (await ann.post(`/site-api/boards/${board}/fields`, {name: 'Team', type: 'text'})).json.field.id as number;
    const button = await made({trigger: {kind: 'card_button'}, actions: [{type: 'set_due', days: 0, hour: null}, {type: 'set_field', fieldId: field, value: 'Web'}]});
    const card = await addCard();
    expect((await press(button, card)).json).toMatchObject({status: 'ok', actionsDone: 2});
    expect((await db.card.findUniqueOrThrow({where: {id: card}})).dueDate?.toISOString().slice(0, 10)).toBe(dayInZone(new Date(), tz));
    const rev = (await db.board.findUniqueOrThrow({where: {id: board}})).rev;
    // Again: the due day and the field already hold these values; nothing is written or counted.
    expect((await press(button, card)).json).toMatchObject({status: 'ok', actionsDone: 0});
    expect((await db.board.findUniqueOrThrow({where: {id: board}})).rev).toBe(rev);
  });

  it('a move target the saver cannot see answers like one that is gone (same field, code and words)', async () => {
    const hidden = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Hidden', lanes: ['H']})).json.board.id as number;
    const hiddenLane = (await ann.get(`/site-api/boards/${hidden}`)).json.lanes[0].id as number;
    await db.board.update({where: {id: hidden}, data: {visibility: 'private'}});
    await db.boardMember.deleteMany({where: {boardId: hidden}});
    await db.boardMember.create({data: {boardId: board, userId: miaId, workspaceId: ws, role: 'admin'}});
    const send = (boardId: number, laneId: number) => mia.post(`/site-api/boards/${board}/flows`, {name: 'X', trigger: {kind: 'card_button'}, actions: [{type: 'move_board', boardId, laneId}]});
    const unseen = await send(hidden, hiddenLane);
    const gone = await send(999_999, 999_999);
    const wrongLane = await send(other, hiddenLane);
    for (const r of [unseen, gone, wrongLane]) expect(r.status).toBe(422);
    expect(unseen.json.fieldCodes).toEqual(gone.json.fieldCodes);
    expect(unseen.json.fields).toEqual(gone.json.fields);
    expect(wrongLane.json.fields).toEqual(gone.json.fields);
  });
});
