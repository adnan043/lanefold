import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

import {app} from '../../src/server/app';
import {runRecurringCards} from '../../src/server/jobs/recurring-cards';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Account deletion, second pass (migration 20261130100000_account_deletion_solo_workspaces; audit REQ-1, REQ-2, DATA-1,
 * DATA-7 / PRIV-5 / MAP-16). The managed `POST /auth/delete-account` runs `DELETE FROM users`; the trigger and the
 * foreign keys do the rest, and `GET /account/delete-preflight` must say exactly what the trigger will do.
 */
const PASSWORD = 'a long test passphrase';
const PREFLIGHT = '/site-api/account/delete-preflight';
const remove = (b: Browser) => b.post('/site-api/auth/delete-account', {password: PASSWORD, confirm: 'DELETE'});
const day = (n: number) => new Date(Date.now() + n * 86_400_000);
const iso = (n: number) => day(n).toISOString().slice(0, 10);

type Removed = {workspaceId: number; name: string; withContent: boolean; planEndsAt: string | null};
type Blocker = {reason: string; workspaceId: number; planEndsAt: string | null; actions: string[]};

describe.skipIf(!DATABASE_URL)('account deletion: solo workspaces, paid plans, leftovers (integration, real Postgres)', () => {
  let ann: Browser;
  let bob: Browser;
  let annId: number;
  let bobId: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await db.$executeRaw`TRUNCATE "file_deletions" RESTART IDENTITY`;
    await signedIn(app, 'root@example.test', undefined, '203.0.113.90'); // first account = the platform owner
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.91');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.92');
    [annId, bobId] = [await userId('ann@example.test'), await userId('bob@example.test')];
  });

  const mk = async (who: Browser, name: string) => (await who.post('/site-api/workspaces', {name})).json.workspace.id as number;
  async function boardWithCard(who: Browser, ws: number, title = 'one') {
    const board = (await who.post(`/site-api/workspaces/${ws}/boards`, {name: 'B', lanes: ['To do']})).json.board.id as number;
    const lane = ((await who.get(`/site-api/boards/${board}`)).json.lanes as {id: number}[])[0]!.id;
    const card = (await who.post(`/site-api/lanes/${lane}/cards`, {title})).json.items[0].id as number;
    return {board, lane, card};
  }

  it('REQ-1: the only member of a workspace with archived cards, files and chat deletes the account; the workspace goes with it', async () => {
    const ws = await mk(ann, 'Solo');
    const {board, card} = await boardWithCard(ann, ws);
    await db.card.update({where: {id: card}, data: {archivedAt: new Date(), coverFileId: 'solo-cover'}});
    await db.board.update({where: {id: board}, data: {archivedAt: new Date(), bgFileId: 'solo-bg'}});
    await db.attachment.create({data: {workspaceId: ws, cardId: card, name: 'a.png', fileId: 'solo-file', size: 10, ready: true, uploadedBy: annId}});
    const conv = await db.conversation.create({data: {workspaceId: ws, kind: 'channel', name: 'random', createdBy: annId}});
    await db.message.create({data: {conversationId: conv.id, workspaceId: ws, seq: 1, senderId: annId, bodyMd: 'bye', clientId: 'm1', deletedAt: new Date()}});
    const other = await mk(bob, 'BobSpace'); // someone else's workspace stays

    const pre = (await ann.get(PREFLIGHT)).json;
    expect(pre.canDelete).toBe(true);
    expect(pre.blockers).toEqual([]);
    const removed = pre.summary.removed.workspaces as Removed[];
    expect(removed).toEqual([expect.objectContaining({workspaceId: ws, name: 'Solo', withContent: true, planEndsAt: null})]);
    expect(pre.summary.removed.emptyWorkspaces).toBe(0);

    expect((await remove(ann)).status).toBe(200);
    expect(await db.user.count({where: {id: annId}})).toBe(0);
    expect(await db.workspace.count({where: {id: ws}})).toBe(0);
    const left = await db.$queryRaw<{n: number}[]>`
      SELECT ((SELECT count(*) FROM boards WHERE workspace_id = ${ws}) + (SELECT count(*) FROM cards WHERE workspace_id = ${ws})
            + (SELECT count(*) FROM conversations WHERE workspace_id = ${ws}) + (SELECT count(*) FROM messages WHERE workspace_id = ${ws})
            + (SELECT count(*) FROM attachments WHERE workspace_id = ${ws}) + (SELECT count(*) FROM activity WHERE workspace_id = ${ws})
            + (SELECT count(*) FROM notifications WHERE workspace_id = ${ws}) + (SELECT count(*) FROM lanes WHERE workspace_id = ${ws}))::int AS n`;
    expect(left[0]!.n).toBe(0);
    const queued = (await db.fileDeletion.findMany({select: {fileId: true}})).map(f => f.fileId).sort();
    expect(queued).toEqual(expect.arrayContaining(['solo-bg', 'solo-cover', 'solo-file']));
    expect(await db.workspace.count({where: {id: other}})).toBe(1);
  });

  it('REQ-1: the last owner of a workspace that has other members is still blocked, content or not', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ws = await mk(ann, 'Team');
    await db.workspaceMember.create({data: {workspaceId: ws, userId: bobId, role: 'member'}});
    await boardWithCard(ann, ws);
    const pre = (await ann.get(PREFLIGHT)).json;
    expect(pre.canDelete).toBe(false);
    expect((pre.blockers as Blocker[]).map(b => b.reason)).toEqual(['last_workspace_owner']);
    expect(pre.summary.removed.workspaces).toEqual([]);
    expect((await remove(ann)).status).toBeGreaterThanOrEqual(400);
    expect(await db.user.count({where: {id: annId}})).toBe(1);
    expect(await db.workspace.count({where: {id: ws}})).toBe(1);
    expect(await db.card.count({where: {workspaceId: ws}})).toBe(1);
  });

  it('REQ-2: a solo paid workspace blocks while its plan renews (with the period end) and goes once cancelled at period end', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ws = await mk(ann, 'Paid');
    await boardWithCard(ann, ws);
    await db.workspace.update({where: {id: ws}, data: {plan: 'pro'}});
    const periodEnd = day(20);
    await db.membership.create({
      data: {subscriptionId: 'sub_solo', priceKey: 'pro', status: 'active', userId: annId, email: 'ann@example.test', workspaceId: ws, currentPeriodEnd: periodEnd},
    });

    let pre = (await ann.get(PREFLIGHT)).json;
    expect(pre.canDelete).toBe(false);
    expect(pre.blockers).toEqual([expect.objectContaining({reason: 'paid_workspace', workspaceId: ws, actions: ['cancel_plan']})]);
    expect((pre.blockers as Blocker[])[0]!.planEndsAt?.slice(0, 10)).toBe(iso(20));
    expect((await remove(ann)).status).toBeGreaterThanOrEqual(400);
    expect(await db.workspace.count({where: {id: ws}})).toBe(1);

    // Cancelled at period end: access stays until then, nothing renews. Deletable now, and the preflight says until when.
    await db.membership.update({where: {subscriptionId: 'sub_solo'}, data: {status: 'canceled', accessEndsAt: periodEnd}});
    pre = (await ann.get(PREFLIGHT)).json;
    expect(pre.canDelete).toBe(true);
    const removed = pre.summary.removed.workspaces as Removed[];
    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatchObject({workspaceId: ws, withContent: true});
    expect(removed[0]!.planEndsAt?.slice(0, 10)).toBe(iso(20));

    expect((await remove(ann)).status).toBe(200);
    expect(await db.workspace.count({where: {id: ws}})).toBe(0);
    // Paid history stays, without the person.
    expect(await db.membership.findUniqueOrThrow({where: {subscriptionId: 'sub_solo'}, select: {userId: true, email: true}})).toEqual({userId: null, email: null});
  });

  it('DATA-1: a recurring card keeps recurring after its creator deleted the account', async () => {
    const ws = await mk(bob, 'Shared');
    await db.workspaceMember.create({data: {workspaceId: ws, userId: annId, role: 'member'}});
    const {board, card} = await boardWithCard(bob, ws, 'Weekly report');
    expect((await ann.request('PUT', `/site-api/cards/${card}/recurrence`, {frequency: 'daily', interval: 1, startOn: iso(0), endsOn: null})).status).toBe(200);
    expect((await db.cardRecurrence.findUniqueOrThrow({where: {cardId: card}})).createdBy).toBe(annId);
    await db.cardRecurrence.update({where: {cardId: card}, data: {nextRunOn: new Date(`${iso(-1)}T00:00:00.000Z`)}});

    expect((await remove(ann)).status).toBe(200);
    expect((await db.cardRecurrence.findUniqueOrThrow({where: {cardId: card}})).createdBy).toBeNull();

    expect(await runRecurringCards(db)).toMatchObject({created: 1, failed: 0});
    const copy = await db.card.findFirstOrThrow({where: {boardId: board, importId: 'recurring'}, select: {id: true, title: true}});
    expect(copy.title).toBe('Weekly report');
    const act = await db.activity.findFirstOrThrow({where: {cardId: copy.id, kind: 'card.created'}, select: {actorId: true}});
    expect(act.actorId).toBeNull();
  });

  it('DATA-1: a rule left pointing at a deleted id (written before the foreign key) still runs, with no actor', async () => {
    const ws = await mk(bob, 'Legacy');
    const {board, card} = await boardWithCard(bob, ws, 'Legacy rule');
    await bob.request('PUT', `/site-api/cards/${card}/recurrence`, {frequency: 'daily', interval: 1, startOn: iso(0), endsOn: null});
    // The pre-migration state: an id that no longer exists. Foreign key checks are switched off for this one write only.
    await db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
      await tx.$executeRaw`UPDATE card_recurrences SET created_by = 999999, next_run_on = ${new Date(`${iso(-1)}T00:00:00.000Z`)}::date WHERE card_id = ${card}`;
    });
    expect(await runRecurringCards(db)).toMatchObject({created: 1, failed: 0});
    const copy = await db.card.findFirstOrThrow({where: {boardId: board, importId: 'recurring'}, select: {id: true}});
    expect((await db.activity.findFirstOrThrow({where: {cardId: copy.id, kind: 'card.created'}, select: {actorId: true}})).actorId).toBeNull();
    await db.cardRecurrence.delete({where: {cardId: card}});
  });

  it('PRIV-5 / DATA-7: after deletion no table holds the person id (generic scan of every user-id column)', async () => {
    const ws = await mk(bob, 'Shared');
    await db.workspaceMember.create({data: {workspaceId: ws, userId: annId, role: 'admin'}});
    await db.workspace.update({where: {id: ws}, data: {memberCount: 2}});
    const {board, lane, card} = await boardWithCard(bob, ws);
    await db.lanePref.create({data: {userId: annId, laneId: lane, workspaceId: ws, boardId: board, pinned: true, watching: true}});
    await db.cardTemplate.create({data: {workspaceId: ws, kind: 'card', name: 'T', payload: {}, createdBy: annId}});
    await db.cardRecurrence.create({
      data: {cardId: card, workspaceId: ws, boardId: board, frequency: 'weekly', anchorOn: day(0), nextRunOn: day(7), createdBy: annId},
    });
    await db.flow.create({data: {boardId: board, workspaceId: ws, name: 'F', triggerKind: 'card_created', config: {}, createdBy: annId}});
    await db.board.update({where: {id: board}, data: {inviteLinkHash: 'h'.repeat(64), inviteLinkRole: 'member', inviteLinkBy: annId}});
    const ws2 = await mk(bob, 'Archived');
    await db.workspaceMember.create({data: {workspaceId: ws2, userId: annId, role: 'admin'}});
    await db.workspace.update({where: {id: ws2}, data: {archivedAt: new Date(), archivedBy: annId, memberCount: 2}});
    const note = await db.notification.create({data: {userId: annId, workspaceId: ws, kind: 'digest'}});
    await db.digest.create({data: {notificationId: note.id, userId: annId, day: day(0), dueCount: 0, overdueCount: 0, mentionCount: 0, cardIds: []}});

    expect((await remove(ann)).status).toBe(200);

    // Every integer column whose name says it holds a user id (the audit's erasure-scan.sql), except the platform's own
    // security log (audit_events, managed: it records the deletion itself).
    // One prepared statement: each column counted through query_to_xml with identifiers quoted by format(%I).
    const cols = await db.$queryRaw<{t: string; c: string; n: number}[]>`
      SELECT table_name AS t, column_name AS c,
             (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I WHERE %I = %s', table_name, column_name, ${annId}::int), false, true, '')))[1]::text::int AS n
        FROM information_schema.columns
       WHERE table_schema = 'public' AND data_type IN ('integer', 'bigint') AND table_name NOT IN ('audit_events', '_prisma_migrations')
         AND column_name ~ '(user_id|actor|author|sender|created_by|uploaded_by|_by$|assignee|inbox_of|owner_user)'`;
    expect(cols.length).toBeGreaterThan(40);
    const hits = cols.filter(r => r.n > 0).map(r => `${r.t}.${r.c}=${r.n}`);
    expect(hits).toEqual([]);
    // The invite link she made stops working with her.
    expect(await db.board.findUniqueOrThrow({where: {id: board}, select: {inviteLinkHash: true, inviteLinkBy: true}})).toEqual({inviteLinkHash: null, inviteLinkBy: null});
    // Shared things stay: the template, the rule, the flow, the archived workspace.
    expect(await db.cardTemplate.count({where: {workspaceId: ws, createdBy: null}})).toBe(1);
    expect(await db.flow.count({where: {boardId: board, createdBy: null}})).toBe(1);
    expect(await db.workspace.findUniqueOrThrow({where: {id: ws2}, select: {archivedBy: true}})).toEqual({archivedBy: null});
  });

  it('the seven new foreign keys exist and are validated', async () => {
    const fks = await db.$queryRaw<{conname: string; convalidated: boolean; confdeltype: string}[]>`
      SELECT conname, convalidated, confdeltype::text FROM pg_constraint WHERE contype = 'f' AND confrelid = 'users'::regclass
         AND conname IN ('lane_prefs_user_id_fkey', 'digests_user_id_fkey', 'card_templates_created_by_fkey', 'card_recurrences_created_by_fkey',
                         'flows_created_by_fkey', 'boards_invite_link_by_fkey', 'workspaces_archived_by_fkey')
       ORDER BY conname`;
    expect(fks).toHaveLength(7);
    expect(fks.every(f => f.convalidated)).toBe(true);
    expect(Object.fromEntries(fks.map(f => [f.conname, f.confdeltype]))).toEqual({
      boards_invite_link_by_fkey: 'n',
      card_recurrences_created_by_fkey: 'n',
      card_templates_created_by_fkey: 'n',
      digests_user_id_fkey: 'c',
      flows_created_by_fkey: 'n',
      lane_prefs_user_id_fkey: 'c',
      workspaces_archived_by_fkey: 'n',
    });
  });
});
