import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {generateKeyBetween, generateNKeysBetween} from 'fractional-indexing';

// Every platform job the routes send (the job itself still runs, as in local mode).
const sent = vi.hoisted(() => [] as string[]);
vi.mock('../../src/platform/background', async orig => {
  const real = await orig<typeof import('../../src/platform/background')>();
  return {
    ...real,
    sendJob: (...args: Parameters<typeof real.sendJob>) => {
      sent.push(args[1]);
      return real.sendJob(...args);
    },
  };
});

import {app} from '../../src/server/app';
import {runDueReminders} from '../../src/server/jobs/due-reminders';
import {MAX_KEY_LENGTH} from '../../src/lib/position-key';
import {CSV_COLUMNS, csvRow} from '../../src/server/export-format';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

type J = Record<string, any>;
const MIN = 60_000;

/** The board-writes audit fixes (API-4/5/6, DATA-2/6, CODE-3/10, MAP-2/10, SEC-3, OPS-2/3), real Postgres. */
describe.skipIf(!DATABASE_URL)('board writes fixes (integration, real Postgres)', () => {
  let ann: Browser; // owner
  let cat: Browser; // member
  let gus: Browser; // guest: a seat on `board` only
  let ws: number;
  let board: number;
  let laneA: number;
  let laneB: number;
  let card: number;
  let ids: Record<string, number>;

  // The platform's file API (what src/platform/files.ts calls); `storedSize` is what the storage says it holds.
  const harnessFetch = globalThis.fetch;
  let fileSeq = 0;
  let storedSize: number | null = null;
  const deleted: string[] = [];
  beforeAll(() => {
    configureEnv();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const hit = /\/api\/site\/v1\/files(\/.*)?$/.exec(url.split('?')[0]!);
      if (!hit) return harnessFetch(input, init);
      const path = hit[1] ?? '';
      const ok = (data: unknown, status = 200) => new Response(JSON.stringify({data}), {status, headers: {'content-type': 'application/json'}});
      if (path === '/uploads') {
        const body = JSON.parse(String(init?.body)) as {name: string; contentType: string; size: number};
        const id = `file_${String(++fileSeq).padStart(26, '0')}`;
        return ok({file: {id, ...body, visibility: 'private', status: 'pending'}, upload: {method: 'PUT', url: `https://store.example/${id}`, headers: {}, expiresAt: ''}}, 201);
      }
      const done = /^\/(file_[0-9a-z]+)\/complete$/.exec(path);
      if (done) return ok({file: {id: done[1], name: 'a.pdf', contentType: 'application/pdf', size: storedSize, status: 'ready'}});
      const gone = /^\/(file_[0-9a-z]+)\/delete$/.exec(path);
      if (gone) {
        deleted.push(gone[1]!);
        return ok({deleted: true});
      }
      return new Response('{}', {status: 404});
    }) as typeof fetch;
  });
  afterAll(async () => {
    globalThis.fetch = harnessFetch;
    await db.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.71');
    cat = await signedIn(app, 'cat@example.test', undefined, '203.0.113.72');
    gus = await signedIn(app, 'gus@example.test', undefined, '203.0.113.73');
    await signedIn(app, 'dan@example.test', undefined, '203.0.113.74');
    ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    ids = {ann: await userId('ann@example.test'), cat: await userId('cat@example.test'), gus: await userId('gus@example.test'), dan: await userId('dan@example.test')};
    await db.workspaceMember.createMany({data: [{workspaceId: ws, userId: ids.cat!, role: 'member'}, {workspaceId: ws, userId: ids.dan!, role: 'member'}]});
    board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Roadmap', lanes: ['To do', 'Doing']})).json.board.id;
    const lanes = (await ann.get(`/site-api/boards/${board}`)).json.lanes;
    laneA = lanes[0].id;
    laneB = lanes[1].id;
    card = (await ann.post(`/site-api/lanes/${laneA}/cards`, {title: 'Ship it'})).json.items[0].id;
    await db.boardMember.create({data: {boardId: board, userId: ids.gus!, workspaceId: ws, role: 'member'}});
    sent.length = 0;
    storedSize = null;
    deleted.length = 0;
  });

  const rev = async () => (await db.board.findUniqueOrThrow({where: {id: board}, select: {rev: true}})).rev;

  it('API-4: 20 concurrent comments never answer 500; no lost or duplicate rows, counters agree', async () => {
    const before = await rev();
    const answers = await Promise.all(Array.from({length: 20}, (_, i) => (i % 2 ? ann : cat).post(`/site-api/cards/${card}/comments`, {body: `c${i}`, mentions: []})));
    const statuses = answers.map(a => a.status);
    for (const s of statuses) expect([201, 429, 503]).toContain(s);
    const ok = statuses.filter(s => s === 201).length;
    expect(await db.comment.count({where: {cardId: card}})).toBe(ok);
    expect((await db.card.findUniqueOrThrow({where: {id: card}, select: {commentCount: true}})).commentCount).toBe(ok);
    expect(await db.activity.count({where: {cardId: card, kind: 'comment.created'}})).toBe(ok);
    expect(await rev()).toBe(before + BigInt(ok));
    // Every answered comment got its own rev.
    expect(new Set(answers.filter(a => a.status === 201).map(a => a.json.rev)).size).toBe(ok);
  }, 60_000);

  it('DATA-2: 30 parallel card adds on one board never answer 500; numbers distinct, lane counter right', async () => {
    const answers = await Promise.all(Array.from({length: 30}, (_, i) => (i % 2 ? ann : cat).post(`/site-api/lanes/${laneB}/cards`, {title: `n${i}`})));
    for (const a of answers) expect([201, 503]).toContain(a.status);
    const cards = await db.card.findMany({where: {laneId: laneB}, select: {number: true, position: true}});
    expect(cards).toHaveLength(answers.filter(a => a.status === 201).length);
    expect(new Set(cards.map(c => c.number)).size).toBe(cards.length);
    expect(new Set(cards.map(c => c.position)).size).toBe(cards.length);
    expect((await db.lane.findUniqueOrThrow({where: {id: laneB}, select: {cardCount: true}})).cardCount).toBe(cards.length);
    expect(await db.cardWatcher.count({where: {card: {laneId: laneB}}})).toBe(cards.length);
    const laneCards = (await db.card.findMany({where: {laneId: laneB}, select: {id: true}})).map(c => c.id);
    expect(await db.activity.count({where: {kind: 'card.created', cardId: {in: laneCards}}})).toBe(cards.length);
  }, 60_000);

  it('API-5: 5 concurrent stars all answer 200 and leave one row', async () => {
    const answers = await Promise.all(Array.from({length: 5}, () => ann.request('PUT', `/site-api/boards/${board}/star`)));
    expect(answers.map(a => a.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await db.boardStar.count({where: {boardId: board}})).toBe(1);
  });

  it('API-6: a lane or card move with a non-object body is 422 and moves nothing', async () => {
    const before = await db.lane.findUniqueOrThrow({where: {id: laneB}, select: {position: true}});
    const acts = await db.activity.count();
    for (const body of [[], 's', 123, null]) {
      expect((await ann.request('POST', `/site-api/lanes/${laneB}/move`, body)).status).toBe(422);
      expect((await ann.request('POST', `/site-api/cards/${card}/move`, body)).status).toBe(422);
    }
    expect(await db.lane.findUniqueOrThrow({where: {id: laneB}, select: {position: true}})).toEqual(before);
    expect(await db.activity.count()).toBe(acts);
    expect((await ann.post(`/site-api/lanes/${laneB}/move`, {afterId: null})).status).toBe(200);
  });

  it('CODE-3: a comment reaction bumps the rev and stamps the card; a repeat does not', async () => {
    const comment = (await ann.post(`/site-api/cards/${card}/comments`, {body: 'hi', mentions: []})).json.comment.id;
    const r0 = await rev();
    const put = await cat.request('PUT', `/site-api/comments/${comment}/reactions`, {emoji: '👍'});
    expect(put.status).toBe(200);
    expect(await rev()).toBe(r0 + 1n);
    expect((await db.card.findUniqueOrThrow({where: {id: card}, select: {updatedRev: true}})).updatedRev).toBe(r0 + 1n);
    expect((await cat.request('PUT', `/site-api/comments/${comment}/reactions`, {emoji: '👍'})).status).toBe(200);
    expect(await rev()).toBe(r0 + 1n);
    expect((await cat.request('DELETE', `/site-api/comments/${comment}/reactions`, {emoji: '👍'})).status).toBe(200);
    expect(await rev()).toBe(r0 + 2n);
    expect(await db.activity.count({where: {kind: {contains: 'reaction'}}})).toBe(0);
  });

  it('MAP-10: a same-board copy keeps only assignees who can still see the board', async () => {
    await ann.request('PUT', `/site-api/cards/${card}/members/${ids.cat}`);
    await ann.request('PUT', `/site-api/cards/${card}/members/${ids.dan}`);
    await db.workspaceMember.deleteMany({where: {workspaceId: ws, userId: ids.dan!}});
    const copy = await ann.post(`/site-api/cards/${card}/copy`, {});
    expect(copy.status).toBe(201);
    expect((await db.cardMember.findMany({where: {cardId: copy.json.cardId}, select: {userId: true}})).map(m => m.userId)).toEqual([ids.cat]);
  });

  it('MAP-2: a guest seated on the board can be assigned, mentioned and told about replies; a guest of another board cannot', async () => {
    const people = (await ann.get(`/site-api/cards/${card}/people`)).json.items.map((p: J) => p.id);
    expect(people).toContain(ids.gus);
    expect((await ann.request('PUT', `/site-api/cards/${card}/members/${ids.gus}`)).status).toBe(200);
    expect(await db.notification.count({where: {userId: ids.gus!, kind: 'assigned', cardId: card}})).toBe(1);
    await ann.post(`/site-api/cards/${card}/comments`, {body: '@gus look', mentions: [ids.gus]});
    expect(await db.commentMention.count({where: {userId: ids.gus!}})).toBe(1);
    expect(await db.notification.count({where: {userId: ids.gus!, kind: 'mentioned'}})).toBe(1);
    expect((await gus.post(`/site-api/cards/${card}/comments`, {body: 'on it', mentions: []})).status).toBe(201);
    await ann.post(`/site-api/cards/${card}/comments`, {body: 'thanks', mentions: []});
    expect(await db.notification.count({where: {userId: ids.gus!, kind: 'comment'}})).toBe(1);
    // A guest of ANOTHER board of this workspace is never reachable from this card.
    const other = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Other', lanes: ['x']})).json.board.id;
    await db.boardMember.deleteMany({where: {boardId: board, userId: ids.gus!}});
    await db.boardMember.create({data: {boardId: other, userId: ids.gus!, workspaceId: ws, role: 'member'}});
    await ann.request('DELETE', `/site-api/cards/${card}/members/${ids.gus}`);
    expect((await ann.request('PUT', `/site-api/cards/${card}/members/${ids.gus}`)).status).toBe(404);
    expect((await ann.get(`/site-api/cards/${card}/people`)).json.items.map((p: J) => p.id)).not.toContain(ids.gus);
  });

  it('SEC-3: completion uses the stored size; a different size is refused and nothing is counted', async () => {
    const used = async () => Number((await db.workspace.findUniqueOrThrow({where: {id: ws}, select: {storageUsedBytes: true}})).storageUsedBytes);
    const grant = await ann.post(`/site-api/cards/${card}/attachments/upload`, {name: 'a.pdf', contentType: 'application/pdf', size: 1000});
    expect(grant.status).toBe(201);
    storedSize = 900_000; // the browser sent far more than it announced
    const bad = await ann.post(`/site-api/attachments/${grant.json.attachmentId}/complete`, {});
    expect(bad.status).toBe(409);
    expect(await used()).toBe(0);
    expect(await db.attachment.count({where: {cardId: card}})).toBe(0);
    expect(deleted).toHaveLength(1);
    const good = await ann.post(`/site-api/cards/${card}/attachments/upload`, {name: 'a.pdf', contentType: 'application/pdf', size: 1000});
    storedSize = 1000;
    expect((await ann.post(`/site-api/attachments/${good.json.attachmentId}/complete`, {})).status).toBe(200);
    expect(await used()).toBe(1000);
  });

  it('OPS-2/OPS-3: timed items and card times send no job; the sweep reminds each once across overlapping runs, copies too', async () => {
    const list = (await ann.post(`/site-api/cards/${card}/checklists`, {title: 'Steps'})).json.checklist.id;
    const at = new Date(Math.floor((Date.now() + 10 * MIN) / MIN) * MIN);
    const dueDate = at.toISOString().slice(0, 10);
    const add = await ann.post(`/site-api/checklists/${list}/items`, {
      texts: Array.from({length: 20}, (_, i) => `step ${i}`), assigneeId: ids.cat, dueDate, dueAt: at.toISOString(), dueRemindMinutes: 15,
    });
    expect(add.status).toBe(201);
    expect((await ann.request('PATCH', `/site-api/cards/${card}/details`, {dueDate, dueAt: at.toISOString(), dueRemindMinutes: 15})).status).toBe(200);
    expect(sent.filter(l => l === 'due-reminder-at')).toHaveLength(0);
    await ann.request('PUT', `/site-api/cards/${card}/members/${ids.cat}`);
    await db.notification.deleteMany();
    // Two runs at once (a late run overlapping the next): every reminder exactly once.
    const [one, two] = await Promise.all([runDueReminders(db), runDueReminders(db)]);
    expect((one.items?.sent ?? 0) + (two.items?.sent ?? 0)).toBe(20);
    expect(one.sent + two.sent).toBe(2); // the card: cat (assignee) and ann (follower)
    expect(await db.notification.count({where: {userId: ids.cat!, kind: 'item_due'}})).toBe(20);
    expect((await runDueReminders(db)).items?.sent).toBe(0);
    // A duplicated board's timed card is found by the sweep (no job was ever sent for it).
    const dup = await ann.post(`/site-api/boards/${board}/duplicate`, {cards: true});
    expect(dup.status).toBe(201);
    const copied = await db.card.findFirstOrThrow({where: {boardId: dup.json.board.id, title: 'Ship it'}, select: {id: true, dueRemindMinutes: true}});
    expect(copied.dueRemindMinutes).toBe(15);
    expect((await runDueReminders(db)).sent).toBeGreaterThan(0);
    expect(await db.notification.count({where: {cardId: copied.id, kind: 'due_soon'}})).toBeGreaterThan(0);
    expect(sent.filter(l => l === 'due-reminder-at')).toHaveLength(0);
  }, 60_000);

  it('CODE-10: copying a lane between two long neighbour keys stays within the key length (goes to the end)', async () => {
    const a = 'a0';
    let b = 'a1';
    while (generateKeyBetween(a, b).length <= MAX_KEY_LENGTH) b = generateKeyBetween(a, b);
    await db.lane.update({where: {id: laneA}, data: {position: a}});
    await db.lane.update({where: {id: laneB}, data: {position: b}});
    const copy = await ann.post(`/site-api/lanes/${laneA}/copy`, {name: 'Again'});
    expect(copy.status).toBe(201);
    const lane = await db.lane.findUniqueOrThrow({where: {id: copy.json.laneId}, select: {position: true}});
    expect(lane.position.length).toBeLessThanOrEqual(MAX_KEY_LENGTH);
    expect(lane.position > b).toBe(true);
  });

  it('DATA-6: a 2,500-card board exports in bounded pages the browser assembles; one answer is capped', async () => {
    const keys = generateNKeysBetween(null, null, 2500);
    const rows = keys.map((position, i) => ({boardId: board, laneId: i < 1300 ? laneA : laneB, workspaceId: ws, title: `k${i}`, position, number: 100 + i}));
    await db.card.createMany({data: rows});
    const whole = await ann.get(`/site-api/boards/${board}/export.json`);
    expect(whole.status).toBe(200);
    expect(whole.json).toMatchObject({truncated: true, cardCount: 2000});
    const got: J[] = [];
    let cursor: string | null = 'start';
    let pages = 0;
    while (cursor) {
      const page = await ann.get(`/site-api/boards/${board}/export.json?cursor=${encodeURIComponent(cursor)}`);
      expect(page.status).toBe(200);
      expect(page.json.cards.length).toBeLessThanOrEqual(1000);
      if (pages === 0) expect(page.json.lanes.map((l: J) => l.name)).toEqual(['To do', 'Doing']);
      got.push(...page.json.cards);
      cursor = page.json.next;
      pages++;
    }
    expect(pages).toBe(3);
    expect(new Set(got.map(c => c.id)).size).toBe(2501); // + the beforeEach card
    expect(got.filter(c => c.lane === 0)).toHaveLength(1301);
    // CSV pages: the header once, then rows; the next page in a header.
    let csv = '';
    let next: string | null = 'start';
    while (next) {
      const page = await ann.request('GET', `/site-api/boards/${board}/export.csv?cursor=${encodeURIComponent(next)}`);
      csv += page.json.text ?? '';
      next = page.headers.get('x-export-next');
    }
    // (Reading the text drops the BOM itself.) The header once, then one line per card.
    const lines = csv.split(/\r?\n/).filter(Boolean);
    const header = csvRow(CSV_COLUMNS).trim();
    expect(lines.filter(l => l.replace(/^\uFEFF/, '') === header)).toHaveLength(1);
    expect(lines).toHaveLength(2502);
    expect((await ann.get(`/site-api/boards/${board}/export.json?cursor=nope`)).status).toBe(422);
    // REQ-10: paging never widens who may export (board admins only).
    expect((await cat.get(`/site-api/boards/${board}/export.json?cursor=start`)).status).toBe(403);
  }, 120_000);
});
