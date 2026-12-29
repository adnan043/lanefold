import {createHash} from 'node:crypto';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {setCacheModeForTests} from '../../src/platform/cache';
import {app} from '../../src/server/app';
import {FEED_MAX_EVENTS, FEED_MISS_LIMIT, FEED_READS_PER_MINUTE, FEED_WRITES_PER_HOUR} from '../../src/server/routes/calendar-feed';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

type J = Record<string, any>;

/**
 * Roadmap item 13, the calendar feed (docs/product/features/ical-feed.md), against a real Postgres: turning it on,
 * reset and off; what the feed lists (my assigned, dated cards I can still read, nothing else); its headers, limits
 * and misses; the demo admin; the account export and deletion.
 */
const DAY = 86_400_000;
const PASSWORD = 'a long test passphrase';
const dayOf = (n: number) => new Date(`${new Date(Date.now() + n * DAY).toISOString().slice(0, 10)}T00:00:00.000Z`);
const ymd = (n: number) => dayOf(n).toISOString().slice(0, 10).replace(/-/g, '');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe.skipIf(!DATABASE_URL)('calendar feed (integration, real Postgres)', () => {
  let ann: Browser; // owner of Alpha
  let cat: Browser; // member of Alpha: the feed's owner in most tests
  let bob: Browser; // another workspace
  let annId: number;
  let catId: number;
  let bobId: number;
  let wsA: number;
  let boardA: number;
  let laneA: number;
  let n = 0;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    setCacheModeForTests('memory'); // empties the in-memory Site Cache: each test starts with fresh limit counters
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.81');
    cat = await signedIn(app, 'cat@example.test', undefined, '203.0.113.82');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.83');
    annId = await userId('ann@example.test');
    catId = await userId('cat@example.test');
    bobId = await userId('bob@example.test');
    ({ws: wsA, board: boardA, lane: laneA} = await workspace('alpha', [
      {userId: annId, role: 'owner'},
      {userId: catId, role: 'member'},
    ]));
    n = 0;
  });

  async function workspace(slug: string, members: {userId: number; role: string}[]) {
    const ws = await db.workspace.create({
      data: {name: slug, slug, createdBy: members[0]!.userId, memberCount: members.length, members: {create: members}},
      select: {id: true},
    });
    const board = await db.board.create({data: {workspaceId: ws.id, name: `${slug} board`, createdBy: members[0]!.userId}, select: {id: true}});
    const lane = await db.lane.create({data: {boardId: board.id, workspaceId: ws.id, name: `${slug} list`, position: 'a0'}, select: {id: true}});
    return {ws: ws.id, board: board.id, lane: lane.id};
  }

  async function board(ws: number, name: string, visibility = 'workspace') {
    const b = await db.board.create({data: {workspaceId: ws, name, visibility, createdBy: annId}, select: {id: true}});
    const l = await db.lane.create({data: {boardId: b.id, workspaceId: ws, name: `${name} list`, position: 'a0'}, select: {id: true}});
    return {board: b.id, lane: l.id};
  }

  /** A card on (ws, board, lane), assigned to `assignees`, with the given due day (days from today) and extras. */
  async function card(
    title: string,
    due: number | null,
    opts: {ws?: number; board?: number; lane?: number; assignees?: number[]; dueAt?: Date; completed?: boolean; description?: string} = {},
  ) {
    const ws = opts.ws ?? wsA;
    const row = await db.card.create({
      data: {
        workspaceId: ws,
        boardId: opts.board ?? boardA,
        laneId: opts.lane ?? laneA,
        title,
        descriptionMd: opts.description ?? '',
        position: `a${String(n++).padStart(4, '0')}`,
        dueDate: due === null ? null : dayOf(due),
        dueAt: opts.dueAt ?? null,
        completedAt: opts.completed ? new Date() : null,
      },
      select: {id: true},
    });
    for (const u of opts.assignees ?? [catId]) await db.cardMember.create({data: {cardId: row.id, userId: u, workspaceId: ws}});
    return row.id;
  }

  /** Turns the feed on (or resets it): the link's path on this site. */
  async function turnOn(who: Browser): Promise<string> {
    const res = await who.post('/site-api/calendar-feed');
    expect([200, 201]).toContain(res.status);
    return new URL(res.json.url).pathname;
  }

  /** The feed as a calendar app reads it: no cookies, no origin, its own address. */
  async function read(path: string, ip = '198.51.100.20') {
    const res = await new Browser(app, ip).request('GET', path, undefined, {origin: '', 'sec-fetch-site': ''});
    const raw = typeof res.json.text === 'string' ? (res.json.text as string) : '';
    // `body`: the content lines with folding undone (RFC 5545 §3.1); `raw`: the bytes as sent.
    return {status: res.status, raw, body: raw.replace(/\r\n /g, ''), json: res.json as J, headers: res.headers};
  }
  /** Each event's title, unescaped. */
  const summaries = (ics: string) =>
    ics
      .split('\r\n')
      .filter(l => l.startsWith('SUMMARY:'))
      .map(l => l.slice(8).replace(/\\([\\;,])/g, '$1'));

  it('off by default; on returns the link once; reset ends the old link at once; off ends it', async () => {
    expect((await cat.get('/site-api/calendar-feed')).json).toEqual({on: false, createdAt: null, lastUsedAt: null});

    const first = await cat.post('/site-api/calendar-feed');
    expect(first.status).toBe(201);
    expect(first.json.on).toBe(true);
    expect(first.json.reset).toBe(false);
    const url = new URL(first.json.url);
    expect(url.pathname).toMatch(/^\/site-api\/calendar\/[A-Za-z0-9_-]{43}\.ics$/);
    const token = url.pathname.slice('/site-api/calendar/'.length, -4);
    // Only the hash is stored, and the state route never returns the link, the token or the hash.
    const row = await db.calendarFeed.findUniqueOrThrow({where: {userId: catId}});
    expect(row.tokenHash).toBe(sha(token));
    const state = await cat.get('/site-api/calendar-feed');
    expect(state.json.on).toBe(true);
    expect(state.json.createdAt).toEqual(expect.any(String));
    expect(JSON.stringify(state.json)).not.toContain(token);
    expect(JSON.stringify(state.json)).not.toContain(row.tokenHash);
    expect(state.headers.get('cache-control')).toBe('private, no-store');

    const old = url.pathname;
    expect((await read(old)).status).toBe(200);
    const reset = await cat.post('/site-api/calendar-feed');
    expect(reset.status).toBe(200);
    expect(reset.json.reset).toBe(true);
    const fresh = new URL(reset.json.url).pathname;
    expect(fresh).not.toBe(old);
    expect((await read(old)).status).toBe(404);
    expect((await read(fresh)).status).toBe(200);
    expect(await db.calendarFeed.count()).toBe(1);

    const off = await cat.delete('/site-api/calendar-feed');
    expect(off.status).toBe(200);
    expect(off.json).toEqual({on: false, createdAt: null, lastUsedAt: null});
    expect((await read(fresh)).status).toBe(404);
    expect((await cat.delete('/site-api/calendar-feed')).status).toBe(200); // idempotent
    expect(await db.auditEvent.count({where: {actorUserId: catId, action: {startsWith: 'calendar_feed.'}}})).toBe(3);
  });

  it('lists only my assigned, dated cards on boards I can still read', async () => {
    const mine = await card('Mine, dated', 3);
    await card('Mine, timed', 4, {dueAt: new Date(Date.now() + 4 * DAY)});
    await card('Mine, no date', null);
    await card("Ann's card", 3, {assignees: [annId]});
    const archivedCard = await card('Archived card', 3);
    await db.card.update({where: {id: archivedCard}, data: {archivedAt: new Date()}});
    const lost = await board(wsA, 'Archived list board');
    await card('On an archived list', 3, {board: lost.board, lane: lost.lane});
    await db.lane.update({where: {id: lost.lane}, data: {archivedAt: new Date()}});
    const gone = await board(wsA, 'Archived board');
    await card('On an archived board', 3, {board: gone.board, lane: gone.lane});
    await db.board.update({where: {id: gone.board}, data: {archivedAt: new Date()}});
    const priv = await board(wsA, 'Private no seat', 'private');
    await card('Private, no seat', 3, {board: priv.board, lane: priv.lane});
    const seat = await board(wsA, 'Private with seat', 'private');
    await db.boardMember.create({data: {boardId: seat.board, userId: catId, workspaceId: wsA, role: 'member'}});
    await card('Private, with a seat', 3, {board: seat.board, lane: seat.lane});
    const left = await workspace('left', [
      {userId: annId, role: 'owner'},
      {userId: catId, role: 'member'},
    ]);
    await card('In a workspace I left', 3, {ws: left.ws, board: left.board, lane: left.lane});
    await db.workspaceMember.delete({where: {workspaceId_userId: {workspaceId: left.ws, userId: catId}}});
    const shut = await workspace('shut', [
      {userId: annId, role: 'owner'},
      {userId: catId, role: 'member'},
    ]);
    await card('In an archived workspace', 3, {ws: shut.ws, board: shut.board, lane: shut.lane});
    await db.workspace.update({where: {id: shut.ws}, data: {archivedAt: new Date(), archivedBy: annId}});
    const beta = await workspace('beta', [{userId: bobId, role: 'owner'}]);
    await card("Bob's card", 3, {ws: beta.ws, board: beta.board, lane: beta.lane, assignees: [bobId]});

    const feed = await read(await turnOn(cat));
    expect(feed.status).toBe(200);
    expect(summaries(feed.body).sort()).toEqual(['Mine, dated', 'Mine, timed', 'Private, with a seat']);
    expect(feed.body).toContain(`UID:card-${mine}@platform.example.test`);
    expect(feed.body).toContain(`URL:https://platform.example.test/app/b/${boardA}/c/${mine}`);
    expect(feed.body).toContain(`DTSTART;VALUE=DATE:${ymd(3)}`);
    expect(feed.body).toMatch(/DTSTART:\d{8}T\d{6}Z/);

    // Losing the private board's seat drops its card on the next read (the rule is applied on every fetch).
    await db.boardMember.deleteMany({where: {boardId: seat.board, userId: catId}});
    expect(summaries((await read(await turnOn(cat))).body).sort()).toEqual(['Mine, dated', 'Mine, timed']);
  });

  it('never carries a description, a comment, a label, a person or an email', async () => {
    const id = await card('Visible title', 2, {description: 'SECRET-DESCRIPTION', assignees: [catId, annId]});
    await db.comment.create({data: {cardId: id, workspaceId: wsA, authorId: annId, bodyMd: 'SECRET-COMMENT'}});
    const label = await db.label.create({data: {boardId: boardA, workspaceId: wsA, name: 'SECRET-LABEL', colorHex: '#123456'}, select: {id: true}});
    await db.cardLabel.create({data: {cardId: id, labelId: label.id}});
    const feed = await read(await turnOn(cat));
    expect(summaries(feed.body)).toEqual(['Visible title']);
    for (const hidden of ['SECRET-DESCRIPTION', 'SECRET-COMMENT', 'SECRET-LABEL', '@example.test', 'ann', 'cat@']) {
      expect(feed.body).not.toContain(hidden);
    }
    expect(feed.body).toContain('DESCRIPTION:alpha board › alpha list\\nhttps://platform.example.test/app/b/');
  });

  it('the window (30 days back, 365 ahead) and the done rule (14 days after the due date)', async () => {
    await card('Too old', -31);
    await card('Old but in', -29);
    await card('Open, 20 days late', -20);
    await card('Done 10 days ago', -10, {completed: true});
    await card('Done 20 days ago', -20, {completed: true});
    await card('Far but in', 364);
    await card('Too far', 367);
    const feed = await read(await turnOn(cat));
    expect(summaries(feed.body)).toEqual(['Old but in', 'Open, 20 days late', '✓ Done 10 days ago', 'Far but in']);
  });

  it(`at most ${FEED_MAX_EVENTS} events, the soonest first`, async () => {
    const rows = Array.from({length: FEED_MAX_EVENTS + 5}, (_, i) => ({
      workspaceId: wsA,
      boardId: boardA,
      laneId: laneA,
      title: `Bulk ${String(i).padStart(3, '0')}`,
      position: `b${String(i).padStart(4, '0')}`,
      dueDate: dayOf(Math.floor(i / 2)),
    }));
    await db.card.createMany({data: rows});
    const ids = await db.card.findMany({where: {boardId: boardA}, select: {id: true}, take: 1000});
    await db.cardMember.createMany({data: ids.map(c => ({cardId: c.id, userId: catId, workspaceId: wsA}))});
    const list = summaries((await read(await turnOn(cat))).body);
    expect(list.length).toBe(FEED_MAX_EVENTS);
    expect(list).not.toContain(`Bulk ${FEED_MAX_EVENTS + 4}`);
    expect(list[0]).toBe('Bulk 000');
  });

  it('answers text/calendar, privately cached, not indexed, without a cookie; CRLF lines', async () => {
    await card('Mine', 1);
    const feed = await read(await turnOn(cat));
    expect(feed.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    expect(feed.headers.get('cache-control')).toBe('private, max-age=300');
    expect(feed.headers.get('x-robots-tag')).toContain('noindex');
    expect(feed.headers.get('referrer-policy')).toBe('no-referrer');
    expect(feed.headers.getSetCookie()).toEqual([]);
    expect(feed.raw.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(feed.raw.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(feed.raw.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    // The first read records when the calendar app last read it (shown in Settings).
    expect((await cat.get('/site-api/calendar-feed')).json.lastUsedAt).toEqual(expect.any(String));
  });

  it('a malformed, unknown or reset token is the same 404, never cached publicly', async () => {
    const path = await turnOn(cat);
    const token = path.slice('/site-api/calendar/'.length, -4);
    const misses = [
      '/site-api/calendar/nope.ics',
      `/site-api/calendar/${token}`,
      `/site-api/calendar/${token}.ICS`,
      `/site-api/calendar/${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}.ics`, // one character off
      `/site-api/calendar/${'A'.repeat(43)}.ics`,
    ];
    for (const miss of misses) {
      const res = await read(miss);
      expect(res.status, miss).toBe(404);
      expect(res.json).toEqual({error: 'not_found', message: 'This calendar feed is not available.'});
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.getSetCookie()).toEqual([]);
    }
  });

  it('a suspended account gets the 404; a deleted account takes its feed with it', async () => {
    const path = await turnOn(cat);
    await db.user.update({where: {id: catId}, data: {status: 'suspended'}});
    expect((await read(path)).status).toBe(404);

    const eve = await signedIn(app, 'eve@example.test', undefined, '203.0.113.85');
    const evePath = await turnOn(eve);
    const eveId = await userId('eve@example.test');
    expect((await read(evePath)).status).toBe(200);
    const res = await eve.post('/site-api/auth/delete-account', {password: PASSWORD, confirm: 'DELETE'});
    expect(res.status).toBeLessThan(300);
    expect(await db.calendarFeed.count({where: {userId: eveId}})).toBe(0);
    expect((await read(evePath)).status).toBe(404);
  });

  it(`reads are limited per feed (${FEED_READS_PER_MINUTE} a minute), whatever the address`, async () => {
    const path = await turnOn(cat);
    for (let i = 0; i < FEED_READS_PER_MINUTE; i++) expect((await read(path, `198.51.100.${i % 50}`)).status).toBe(200);
    const limited = await read(path, '198.51.100.99');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    // No row per read in the database: the count lives in the Site Cache.
    expect(await db.loginAttempt.count({where: {kind: {startsWith: 'rl:ical'}}})).toBe(0);
    // Another person's feed is not slowed by it.
    expect((await read(await turnOn(bob), '198.51.100.99')).status).toBe(200);
  });

  it(`misses are limited per address (${FEED_MISS_LIMIT} per 10 minutes), malformed and unknown tokens alike`, async () => {
    const path = await turnOn(cat);
    for (let i = 0; i < FEED_MISS_LIMIT; i++) {
      const miss = i % 2 ? '/site-api/calendar/nope.ics' : `/site-api/calendar/${String(i).padStart(43, 'Z')}.ics`;
      expect((await read(miss, '198.51.100.77')).status).toBe(404);
    }
    // Past the limit this address gets 429 before any lookup, even with a good link; another address still reads.
    const blocked = await read(path, '198.51.100.77');
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('600');
    expect((await read(path, '198.51.100.78')).status).toBe(200);
  });

  it('a sign out everywhere (or any security event) ends the link: the feed is 404 and Settings shows it off', async () => {
    const path = await turnOn(cat);
    expect((await read(path)).status).toBe(200);
    expect((await cat.post('/site-api/auth/logout-all')).status).toBe(200);
    expect((await read(path)).status).toBe(404);
    const again = new Browser(app, '203.0.113.90');
    expect((await again.post('/site-api/auth/login', {email: 'cat@example.test', password: PASSWORD})).status).toBe(200);
    expect((await again.get('/site-api/calendar-feed')).json).toEqual({on: false, createdAt: null, lastUsedAt: null});
    expect((await again.get('/site-api/account/export')).json.calendarFeed.on).toBe(false);
    // Turning it on again gives a link that works under the new session version.
    const fresh = await turnOn(again);
    expect((await read(fresh)).status).toBe(200);
    expect((await read(path)).status).toBe(404);
    // Any other bump of the account's session version (password change or reset, new email, suspension) does the same.
    await db.user.update({where: {id: catId}, data: {sessionVersion: {increment: 1}}});
    expect((await read(fresh)).status).toBe(404);
  });

  it(`turn on / reset is limited per person (${FEED_WRITES_PER_HOUR} an hour)`, async () => {
    await db.loginAttempt.createMany({
      data: Array.from({length: FEED_WRITES_PER_HOUR}, () => ({kind: 'rl:calfeed', ipHash: sha(`rl-user|${catId}`), succeeded: true, createdAt: new Date()})),
    });
    const res = await cat.post('/site-api/calendar-feed');
    expect(res.status).toBe(429);
    expect(await db.calendarFeed.count()).toBe(0);
    expect((await bob.post('/site-api/calendar-feed')).status).toBe(201);
  });

  it('signed out: every management route is 401', async () => {
    const guest = new Browser(app, '203.0.113.89');
    expect((await guest.get('/site-api/calendar-feed')).status).toBe(401);
    expect((await guest.post('/site-api/calendar-feed')).status).toBe(401);
    expect((await guest.delete('/site-api/calendar-feed')).status).toBe(401);
    expect(await db.calendarFeed.count()).toBe(0);
  });

  it("another person can neither see, reset nor turn off my feed: every route is the caller's own row", async () => {
    const mine = await turnOn(cat);
    expect((await bob.get('/site-api/calendar-feed')).json.on).toBe(false);
    expect((await bob.delete('/site-api/calendar-feed')).status).toBe(200);
    expect((await read(mine)).status).toBe(200); // untouched
    const his = await turnOn(bob);
    expect(his).not.toBe(mine);
    expect((await read(mine)).status).toBe(200);
    expect(await db.calendarFeed.count()).toBe(2);
    // No path or body takes an id: a body naming someone else changes nothing but the caller's own row.
    await bob.request('POST', '/site-api/calendar-feed', {userId: catId});
    expect((await read(mine)).status).toBe(200);
  });

  it('refuses the read-only demo admin on turn on, reset and off (D11); reading the state still works', async () => {
    const demo = await signedIn(app, 'demo@example.test', undefined, '203.0.113.86');
    const demoId = await userId('demo@example.test');
    const role = await db.role.upsert({
      where: {slug: 'demo-read-only'},
      create: {slug: 'demo-read-only', name: 'Demo (read-only)', description: 'The store preview demo admin.'},
      update: {},
      select: {id: true},
    });
    await db.userRole.create({data: {userId: demoId, roleId: role.id}});
    expect((await demo.get('/site-api/calendar-feed')).status).toBe(200);
    const on = await demo.post('/site-api/calendar-feed');
    expect(on.status).toBe(403);
    expect(on.json.error).toBe('forbidden');
    await db.calendarFeed.create({data: {userId: demoId, tokenHash: sha('seeded'), sessionVersion: 1}});
    expect((await demo.delete('/site-api/calendar-feed')).status).toBe(403);
    expect(await db.calendarFeed.count({where: {userId: demoId}})).toBe(1);
  });

  it('the account export says whether the feed is on, never its hash', async () => {
    await turnOn(cat);
    const row = await db.calendarFeed.findUniqueOrThrow({where: {userId: catId}});
    const res = await cat.get('/site-api/account/export');
    expect(res.status).toBe(200);
    expect(res.json.calendarFeed).toEqual({on: true, createdAt: row.createdAt.toISOString(), lastUsedAt: null});
    expect(JSON.stringify(res.json)).not.toContain(row.tokenHash);
  });
});
