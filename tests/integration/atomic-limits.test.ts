import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {inviteEmailHash} from '../../src/server/routes/members';
import {RECIPIENT_MAX_SENDS} from '../../src/server/invite-caps';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

const VICTIM = 'zqx-burst-target-4410@example.test';

/**
 * Second audit, group 1.3: limits that a parallel burst used to get past (read-then-write). Each cap is now decided under
 * a lock in the same transaction as its write (DATA-4, API-4) or taken atomically before the work (API-1). Real Postgres.
 */
describe.skipIf(!DATABASE_URL)('atomic limits under a parallel burst (integration, real Postgres)', () => {
  let ann: Browser;
  let annId: number;
  let ws: number;
  let board: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.91');
    annId = await userId('ann@example.test');
    ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id as number;
    board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Roadmap', lanes: ['To do']})).json.board.id as number;
  });

  const rowsTo = async (email: string) => db.workspaceInvite.count({where: {emailHash: await inviteEmailHash(email)}});
  const statuses = (answers: {status: number}[]) => answers.map(a => a.status).sort();

  it('DATA-4: 20 parallel board invites to one address make at most 3 invites; the rest are 429', async () => {
    const answers = await Promise.all(Array.from({length: 20}, () => ann.post(`/site-api/boards/${board}/invites`, {email: VICTIM, role: 'member'})));
    expect(statuses(answers).filter(s => s !== 201 && s !== 429)).toEqual([]);
    const made = answers.filter(a => a.status === 201).length;
    expect(made).toBe(RECIPIENT_MAX_SENDS);
    expect(await rowsTo(VICTIM)).toBe(RECIPIENT_MAX_SENDS);
  });

  it('DATA-4: 6 workspaces inviting one address at once make at most 3 invites', async () => {
    const admins = await Promise.all(Array.from({length: 6}, (_, i) => signedIn(app, `own${i}@example.test`, undefined, `203.0.113.${100 + i}`)));
    const spaces = await Promise.all(admins.map(async (b, i) => (await b.post('/site-api/workspaces', {name: `W${i}`})).json.workspace.id as number));
    const answers = await Promise.all(admins.map((b, i) => b.post(`/site-api/workspaces/${spaces[i]}/invites`, {email: VICTIM, sendEmail: true})));
    expect(statuses(answers).filter(s => s !== 201 && s !== 429)).toEqual([]);
    expect(answers.filter(a => a.status === 201).length).toBe(RECIPIENT_MAX_SENDS);
    expect(await rowsTo(VICTIM)).toBe(RECIPIENT_MAX_SENDS);
  });

  it('DATA-4: the inviter\'s hourly email cap holds for a burst spread over two workspaces and a board', async () => {
    const ws2 = (await ann.post('/site-api/workspaces', {name: 'Beta'})).json.workspace.id as number;
    const answers = await Promise.all(
      Array.from({length: 18}, (_, i) =>
        i % 3 === 2
          ? ann.post(`/site-api/boards/${board}/invites`, {email: `zqx-b${i}@example.test`, role: 'member'})
          : ann.post(`/site-api/workspaces/${i % 3 ? ws2 : ws}/invites`, {email: `zqx-w${i}@example.test`, sendEmail: true}),
      ),
    );
    expect(statuses(answers).filter(s => s !== 201 && s !== 429)).toEqual([]);
    const emailed = await db.workspaceInvite.count({where: {createdBy: annId, emailQueuedAt: {not: null}}});
    // EMAIL_PER_HOUR_INVITER (members.ts) is 10, and a new account's daily cap (invite-caps.ts) is 10 as well.
    expect(emailed).toBe(10);
    expect(answers.filter(a => a.status === 201).length).toBe(10);
  });

  it('DATA-4: the board invite lookup cap (30 an hour) holds under a parallel burst', async () => {
    const answers = await Promise.all(
      Array.from({length: 40}, (_, i) => ann.post(`/site-api/boards/${board}/invites`, {email: `zqx-l${i}@example.test`, role: 'member'})),
    );
    expect(await db.auditEvent.count({where: {actorUserId: annId, action: 'board.invite.lookup'}})).toBe(30);
    expect(answers.filter(a => a.status === 429).length).toBeGreaterThanOrEqual(10);
  });

  it('API-1: 10 concurrent exports give exactly one 200, the rest 429 with Retry-After; HEAD runs nothing', async () => {
    const head = await ann.request('HEAD', '/site-api/account/export');
    expect(head.status).toBe(405);
    expect(head.headers.get('allow')).toBe('GET');
    const answers = await Promise.all(Array.from({length: 10}, () => ann.get('/site-api/account/export')));
    expect(answers.filter(a => a.status === 200)).toHaveLength(1);
    const refused = answers.filter(a => a.status === 429);
    expect(refused).toHaveLength(9);
    for (const r of refused) expect(r.headers.get('retry-after')).toBe('3600');
    expect(await db.auditEvent.count({where: {actorUserId: annId, action: 'account_data_exported'}})).toBe(1);
  });

  it('API-4: 40 concurrent comments by one person store at most 20; another person is not held back', async () => {
    const lane = (await ann.get(`/site-api/boards/${board}`)).json.lanes[0].id as number;
    const card = (await ann.post(`/site-api/lanes/${lane}/cards`, {title: 'Ship it'})).json.items[0].id as number;
    const answers = await Promise.all(Array.from({length: 40}, (_, i) => ann.post(`/site-api/cards/${card}/comments`, {body: `c${i}`, mentions: []})));
    expect(statuses(answers).filter(s => s !== 201 && s !== 429)).toEqual([]);
    expect(answers.filter(a => a.status === 201)).toHaveLength(20);
    expect(await db.comment.count({where: {authorId: annId}})).toBe(20);
    expect((await db.card.findUniqueOrThrow({where: {id: card}, select: {commentCount: true}})).commentCount).toBe(20);
    // The lock is per author: a teammate can still comment.
    const cat = await signedIn(app, 'cat@example.test', undefined, '203.0.113.92');
    await db.workspaceMember.create({data: {workspaceId: ws, userId: await userId('cat@example.test'), role: 'member'}});
    expect((await cat.post(`/site-api/cards/${card}/comments`, {body: 'mine', mentions: []})).status).toBe(201);
  });
});
