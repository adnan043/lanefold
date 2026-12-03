import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

import {createDb} from '../../src/platform/db';
import {setCacheModeForTests} from '../../src/platform/cache';
import {app} from '../../src/server/app';
import {recordBillingAlert} from '../../src/server/billing-alerts';
import {acceptSeat} from '../../src/server/board-seats';
import {runBillingAlertEmail} from '../../src/server/jobs/billing-alert-email';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Audit 2026-12-03, fix groups 2.5 / 2.6 and two Wave 1 follow-ups, against a real Postgres:
 *   DATA-7  erasures and opt-outs survive a database restore: the ledger, its download and its replay (the RUNBOOK §3e
 *           drill: delete + opt out, put the rows back as a restore would, replay, check they are gone again);
 *   DATA-2 follow-up  a board guest joining while the solo owner deletes the account waits for the workspace lock;
 *   REQ-8 follow-up   billing alerts are emailed to the address the site's owners saved;
 *   API-6   the managed routes' two 500s are answered 404 / 422 by the site's guards.
 */
const PASSWORD = 'a long test passphrase';
const H = (c: string) => c.repeat(64);

describe.skipIf(!DATABASE_URL)('restore ledger, guest lock, billing alert email, API-6 guards (integration, real Postgres)', () => {
  let owner: Browser; // the site's owner (`*`)
  let ann: Browser;
  let bob: Browser;
  let annId = 0;
  let bobId = 0;

  beforeAll(() => {
    configureEnv();
    setCacheModeForTests('memory');
  });
  afterAll(async () => {
    setCacheModeForTests(null);
    await db.$disconnect();
  });
  beforeEach(async () => {
    await resetDatabase();
    await db.$executeRaw`TRUNCATE restore_ledger RESTART IDENTITY`;
    await db.$executeRaw`DELETE FROM billing_alerts`;
    await db.appSettings.upsert({where: {id: 1}, create: {id: 1, alertEmail: null}, update: {alertEmail: null}, select: {id: true}});
    ann = await signedIn(app, 'ann.rl@example.test', undefined, '203.0.113.121');
    bob = await signedIn(app, 'bob.rl@example.test', undefined, '203.0.113.122');
    owner = await ownerSignedIn(app, undefined, '203.0.113.123');
    [annId, bobId] = [await userId('ann.rl@example.test'), await userId('bob.rl@example.test')];
  });

  type Ledger = {format: string; version: number; keyCheck: string; entries: {n: string; k: string}[]; next: string | null};
  const download = async (who: Browser = owner) => (await who.get('/site-api/restore-ledger')).json as Ledger;
  const replay = (file: Ledger, who: Browser = owner) =>
    who.post('/site-api/restore-ledger/replay', {format: file.format, version: file.version, keyCheck: file.keyCheck, entries: file.entries});

  /* ------------------------------------------------------------------ DATA-7 */

  it('DATA-7 drill: a deleted account and later opt-outs come back with a restore; replaying the ledger undoes that', async () => {
    // The backup ("snapshot"): Ann's row, and an opt-out that is lifted after it.
    await db.$executeRaw`INSERT INTO email_suppressions (email_hash, reason) VALUES (${H('a')}, 'unsubscribed')`;
    const [snap] = await db.$queryRaw<{row: unknown}[]>`SELECT row_to_json(u) AS row FROM users u WHERE id = ${annId}`;
    const [{max: snapLedger}] = await db.$queryRaw<{max: bigint}[]>`SELECT coalesce(max(id), 0) AS max FROM restore_ledger`;

    // After the snapshot: Ann deletes her account, A's opt-out is lifted, B bounces.
    expect((await ann.post('/site-api/auth/delete-account', {password: PASSWORD, confirm: 'DELETE'})).status).toBe(200);
    await db.$executeRaw`DELETE FROM email_suppressions WHERE email_hash = ${H('a')}`;
    await db.$executeRaw`INSERT INTO email_suppressions (email_hash, reason) VALUES (${H('b')}, 'bounced')`;

    const file = await download();
    expect(file.format).toBe('lanefold-restore-ledger');
    expect(file.keyCheck).toMatch(/^[0-9a-f]{16}$/);
    expect(file.entries.map(e => e.k)).toEqual(['suppressed', 'erased', 'unsuppressed', 'suppressed']);
    // No name, no address in the file.
    expect(JSON.stringify(file)).not.toMatch(/@|ann/i);

    // The restore: the rows and the ledger as they were in the snapshot.
    await db.$executeRaw`INSERT INTO users SELECT * FROM json_populate_record(NULL::users, ${JSON.stringify(snap!.row)}::json)`;
    await db.$executeRaw`DELETE FROM email_suppressions`;
    await db.$executeRaw`INSERT INTO email_suppressions (email_hash, reason) VALUES (${H('a')}, 'unsubscribed')`;
    await db.$executeRaw`DELETE FROM restore_ledger WHERE id > ${snapLedger}`;
    expect(await db.user.count({where: {id: annId}})).toBe(1);

    const res = await replay(file);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({erased: 1, alreadyGone: 0, blocked: [], suppressed: 1, unsuppressed: 1, keyMismatch: 0});
    expect(await db.user.count({where: {id: annId}})).toBe(0);
    expect((await db.emailSuppression.findMany({select: {emailHash: true, reason: true}}))).toEqual([{emailHash: H('b'), reason: 'bounced'}]);
    // The restored ledger is whole again (the replay's own changes were recorded), and a second replay changes nothing.
    expect((await download()).entries.map(e => e.k)).toEqual(['suppressed', 'suppressed', 'unsuppressed', 'erased']);
    expect((await replay(file)).json).toMatchObject({erased: 0, alreadyGone: 1, suppressed: 0, unsuppressed: 0});
    expect((await download()).entries).toHaveLength(4);
  });

  it('DATA-7: an id given to someone new after the restore is never deleted (id AND creation time must match)', async () => {
    const [snap] = await db.$queryRaw<{row: Record<string, unknown>}[]>`SELECT row_to_json(u) AS row FROM users u WHERE id = ${bobId}`;
    expect((await bob.post('/site-api/auth/delete-account', {password: PASSWORD, confirm: 'DELETE'})).status).toBe(200);
    const file = await download();
    // Someone else now holds Bob's old id (another creation time).
    const other = {...snap!.row, email: 'new.rl@example.test', created_at: '2030-01-01T00:00:00.000'};
    await db.$executeRaw`INSERT INTO users SELECT * FROM json_populate_record(NULL::users, ${JSON.stringify(other)}::json)`;
    const res = await replay(file);
    expect(res.json).toMatchObject({erased: 0, alreadyGone: 1});
    expect(await db.user.count({where: {id: bobId}})).toBe(1);
  });

  it('DATA-7: a deletion the database refuses now is reported with its reason, not forced; the rest still apply', async () => {
    const ws = (await ann.post('/site-api/workspaces', {name: 'Shared RL'})).json.workspace.id as number;
    await db.workspaceMember.create({data: {workspaceId: ws, userId: bobId, role: 'member'}});
    const stamp = async (id: number) =>
      (await db.$queryRaw<{c: string}[]>`SELECT to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS c FROM users WHERE id = ${id}`)[0]!.c;
    const file = await download();
    const entries = [
      {k: 'erased', u: annId, c: await stamp(annId)},
      {k: 'erased', u: bobId, c: await stamp(bobId)},
    ];
    const res = await owner.post('/site-api/restore-ledger/replay', {format: file.format, version: file.version, keyCheck: file.keyCheck, entries});
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({erased: 1, blocked: [{u: annId, reason: 'last_workspace_owner'}]});
    expect(await db.user.count({where: {id: annId}})).toBe(1);
    expect(await db.user.count({where: {id: bobId}})).toBe(0);
  });

  it('DATA-7: opt-outs from a file made under another email key are skipped and reported; erasures still apply', async () => {
    await db.$executeRaw`INSERT INTO email_suppressions (email_hash, reason) VALUES (${H('c')}, 'complained')`;
    const file = await download();
    await db.$executeRaw`DELETE FROM email_suppressions`;
    const res = await replay({...file, keyCheck: '0000000000000000'});
    expect(res.json).toMatchObject({keyMismatch: 1, suppressed: 0});
    expect(await db.emailSuppression.count()).toBe(0);
  });

  it('DATA-7: only holders of site:restore:manage download or replay; a damaged file is a 422', async () => {
    expect((await new Browser(app, '203.0.113.124').get('/site-api/restore-ledger')).status).toBe(401);
    for (const who of [ann, bob]) {
      expect((await who.get('/site-api/restore-ledger')).status).toBe(403);
      // A well-formed file naming the other person: refused, and nobody is deleted.
      const victim = who === ann ? bobId : annId;
      const [{c}] = await db.$queryRaw<{c: string}[]>`
        SELECT to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS c FROM users WHERE id = ${victim}`;
      const file = {format: 'lanefold-restore-ledger', version: 1, keyCheck: '', entries: [{n: '1', k: 'erased', u: victim, c} as never], next: null};
      expect((await replay(file, who)).status).toBe(403);
      expect(await db.user.count({where: {id: victim}})).toBe(1);
    }
    const file = await download();
    expect((await owner.post('/site-api/restore-ledger/replay', {...file, entries: [{k: 'erased', u: 1, c: 'yesterday'}]})).status).toBe(422);
    expect((await owner.post('/site-api/restore-ledger/replay', {...file, format: 'other'})).status).toBe(422);
    expect((await owner.post('/site-api/restore-ledger/replay', {...file, entries: Array.from({length: 101}, () => ({k: 'unsuppressed', h: H('d')}))})).status).toBe(422);
    expect((await owner.get('/site-api/restore-ledger?after=abc')).status).toBe(422);
  });

  /* ------------------------------------------- DATA-2 follow-up: the workspace lock */

  it('a guest joining while the solo owner deletes the account waits for the lock, then is told the invite is gone (no 500)', async () => {
    const ws = (await ann.post('/site-api/workspaces', {name: 'Solo RL'})).json.workspace.id as number;
    const board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'B', lanes: ['To do']})).json.board.id as number;
    // The deletion runs on its own connection and holds the trigger's workspace lock until we let it commit.
    const other = createDb(DATABASE_URL);
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    let deleted!: () => void;
    const inside = new Promise<void>(resolve => (deleted = resolve));
    const deletion = other.$transaction(
      async tx => {
        await tx.$executeRaw`DELETE FROM users WHERE id = ${annId}`;
        deleted();
        await gate;
      },
      {timeout: 20_000, maxWait: 5_000}
    );
    try {
      await inside;
      const seat = acceptSeat(db, {boardId: board, workspaceId: ws, userId: bobId, role: 'member', via: 'link', madeAt: null}, async () => true);
      // The seat must be waiting on the lock, not done.
      const early = await Promise.race([seat.then(() => 'done'), new Promise(resolve => setTimeout(() => resolve('waiting'), 400))]);
      expect(early).toBe('waiting');
      release();
      await deletion;
      expect(await seat).toMatchObject({ok: false, code: 'invalid_invite'});
      expect(await db.boardMember.count({where: {userId: bobId}})).toBe(0);
      expect(await db.workspace.count({where: {id: ws}})).toBe(0);
    } finally {
      release();
      await other.$disconnect();
    }
  });

  /* ------------------------------------------------- REQ-8 follow-up: alert email */

  it('REQ-8: only the site owner reads and sets the alert address; it is validated and never written to the audit log', async () => {
    for (const who of [ann, bob]) {
      expect((await who.get('/site-api/billing/alert-email')).status).toBe(403);
      expect((await who.request('PUT', '/site-api/billing/alert-email', {email: 'x@example.test'})).status).toBe(403);
    }
    expect((await owner.get('/site-api/billing/alert-email')).json).toEqual({email: ''});
    expect((await owner.request('PUT', '/site-api/billing/alert-email', {email: 'not an address'})).status).toBe(422);
    expect((await owner.request('PUT', '/site-api/billing/alert-email', {email: ' Money@Example.test '})).json).toEqual({email: 'money@example.test'});
    expect((await owner.get('/site-api/billing/alert-email')).json).toEqual({email: 'money@example.test'});
    const logged = await db.auditEvent.findMany({where: {action: 'billing.alert_email_changed'}, select: {meta: true}});
    expect(JSON.stringify(logged)).not.toContain('@');
    expect((await owner.request('PUT', '/site-api/billing/alert-email', {email: ''})).json).toEqual({email: ''});
  });

  it('REQ-8: a new billing alert queues one email; the job sends it once to the saved address, keyed by the alert id', async () => {
    const enqueue = vi.fn(async () => true);
    const input = {kind: 'workspace_missing' as const, dedupeKey: 'workspace_missing:sub_rl:1', workspaceId: 4242, subscriptionId: 'sub_rl', priceKey: 'pro-monthly'};
    const {id} = await recordBillingAlert(db, input, {enqueue});
    expect(enqueue).toHaveBeenCalledWith(id);

    const send = vi.fn(async (_url: unknown, mail: {to: string; idempotencyKey: string; text: string; html: string}) => ({ok: true as const, test: true, messages: [], mail}));
    // No address saved: nothing is sent, nothing is marked.
    await runBillingAlertEmail(db, {a: id}, {send: send as never});
    expect(send).not.toHaveBeenCalled();

    await db.appSettings.update({where: {id: 1}, data: {alertEmail: 'money@example.test'}});
    await runBillingAlertEmail(db, {a: id}, {send: send as never});
    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0]![1];
    expect(mail.to).toBe('money@example.test');
    expect(mail.idempotencyKey).toBe(`billing-alert-${id}`);
    expect(mail.text).toContain('#4242');
    expect(mail.text).toContain('/dashboard/billing');
    expect(await db.billingAlert.findUniqueOrThrow({where: {id: id!}, select: {emailProblem: true}})).toEqual({emailProblem: null});
    // Done: a repeat of the job sends nothing, and a retried payment event queues nothing.
    await runBillingAlertEmail(db, {a: id}, {send: send as never});
    expect(send).toHaveBeenCalledTimes(1);
    await recordBillingAlert(db, input, {enqueue});
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('REQ-8: an email that cannot go is kept on the alert for the Billing screen; "try later" is retried', async () => {
    await db.appSettings.update({where: {id: 1}, data: {alertEmail: 'money@example.test'}});
    const {id} = await recordBillingAlert(db, {kind: 'refund_ambiguous', dedupeKey: 'refund_ambiguous:pcs_rl', workspaceId: 7, checkoutId: 'pcs_rl'}, {enqueue: async () => true});
    const fail = (problem: string) => vi.fn(async () => ({ok: false as const, problem, code: 'E_X', status: 409, message: 'x'}));
    await expect(runBillingAlertEmail(db, {a: id}, {send: fail('try_later') as never})).rejects.toThrow(/later/);
    await runBillingAlertEmail(db, {a: id}, {send: fail('not_set_up') as never});
    const list = await owner.get('/site-api/billing/alerts');
    expect(list.json.alerts).toEqual([expect.objectContaining({id, emailedAt: null, emailProblem: 'not_set_up'})]);
    expect(JSON.stringify(list.json)).not.toContain('@');
    await expect(runBillingAlertEmail(db, {a: 'x'}, {})).rejects.toThrow(/payload/i);
  });

  /* ------------------------------------------------------------------ API-6 */

  it('API-6: an admin user id past int4 is a 404 and a NUL in my name a 422, not 500; a normal name still saves', async () => {
    expect((await owner.get('/site-api/admin/users/2147483648')).status).toBe(404);
    expect((await owner.request('PUT', '/site-api/admin/users/2147483648/roles', {roles: ['member']})).status).toBe(404);
    expect((await owner.get(`/site-api/admin/users/${annId}`)).status).toBe(200);
    const bad = await ann.request('PATCH', '/site-api/auth/me', {name: 'a\u0000b'});
    expect(bad.status).toBe(422);
    expect(bad.json.fields).toHaveProperty('name');
    const ok = await ann.request('PATCH', '/site-api/auth/me', {name: 'Ann Renamed'});
    expect(ok.status).toBe(200);
    expect(ok.json.user.name).toBe('Ann Renamed');
  });
});
