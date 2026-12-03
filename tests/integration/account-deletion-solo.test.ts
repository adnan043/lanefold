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

  it('DATA-2: a solo workspace whose board has a guest blocks deletion; the guest’s board, cards and comments stay', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ws = await mk(ann, 'Client work');
    const {board, lane, card} = await boardWithCard(ann, ws, 'Brief');
    // Bob is a guest: a seat on the board, not a workspace member. He adds a card and a comment.
    await db.boardMember.create({data: {boardId: board, userId: bobId, workspaceId: ws, role: 'member'}});
    expect((await bob.post(`/site-api/lanes/${lane}/cards`, {title: 'Bob’s card'})).status).toBeLessThan(300);
    expect((await bob.post(`/site-api/cards/${card}/comments`, {body: 'from the guest'})).status).toBeLessThan(300);
    const bobCards = await db.card.count({where: {boardId: board, createdBy: bobId}});
    const bobComments = await db.comment.count({where: {cardId: card, authorId: bobId}});
    expect(bobCards).toBe(1);
    expect(bobComments).toBe(1);

    const res = await ann.get(PREFLIGHT);
    const pre = res.json;
    expect(pre.canDelete).toBe(false);
    expect(pre.blockers).toEqual([
      expect.objectContaining({reason: 'workspace_has_guests', workspaceId: ws, guests: 1, actions: ['remove_guests'], boards: [{boardId: board, name: 'B'}]}),
    ]);
    // Not deleted with the account while it blocks; and nothing of the guest is shown (no name, no email).
    expect(pre.summary.removed.workspaces).toEqual([]);
    expect(JSON.stringify(pre)).not.toMatch(/bob/i);

    const refused = await remove(ann);
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe('workspace_has_guests');
    expect(await db.user.count({where: {id: annId}})).toBe(1);
    expect(await db.board.count({where: {id: board}})).toBe(1);
    expect(await db.card.count({where: {boardId: board, createdBy: bobId}})).toBe(bobCards);
    expect(await db.comment.count({where: {cardId: card, authorId: bobId}})).toBe(bobComments);
    expect(await db.boardMember.count({where: {boardId: board, userId: bobId}})).toBe(1);

    // The guest removed: the workspace goes with the account again.
    await db.boardMember.delete({where: {boardId_userId: {boardId: board, userId: bobId}}});
    expect((await ann.get(PREFLIGHT)).json.canDelete).toBe(true);
    expect((await remove(ann)).status).toBe(200);
    expect(await db.workspace.count({where: {id: ws}})).toBe(0);
  });

  it('DATA-2: the owner’s own board seat is not a guest; a solo workspace with no guests is still deletable', async () => {
    const ws = await mk(ann, 'Alone');
    const {board} = await boardWithCard(ann, ws);
    await db.boardMember.upsert({
      where: {boardId_userId: {boardId: board, userId: annId}},
      create: {boardId: board, userId: annId, workspaceId: ws, role: 'admin'},
      update: {},
    });
    const pre = (await ann.get(PREFLIGHT)).json;
    expect(pre.canDelete).toBe(true);
    expect(pre.blockers).toEqual([]);
    expect((await remove(ann)).status).toBe(200);
    expect(await db.workspace.count({where: {id: ws}})).toBe(0);
  });

  it('REQ-2: an admin who pays for a shared workspace’s plan is blocked until it is cancelled; the workspace stays', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ws = await mk(bob, 'Shared paid');
    await db.workspaceMember.create({data: {workspaceId: ws, userId: annId, role: 'admin'}});
    await db.workspace.update({where: {id: ws}, data: {plan: 'pro', memberCount: 2}});
    await db.membership.create({
      data: {subscriptionId: 'sub_admin', priceKey: 'pro', status: 'active', userId: annId, email: 'ann@example.test', workspaceId: ws, currentPeriodEnd: day(25)},
    });

    const pre = (await ann.get(PREFLIGHT)).json;
    expect(pre.canDelete).toBe(false);
    expect(pre.blockers).toEqual([
      expect.objectContaining({reason: 'paying_subscription', workspaceId: ws, name: 'Shared paid', subscriptionId: 'sub_admin', actions: ['cancel_plan']}),
    ]);
    expect((pre.blockers as Blocker[])[0]!.planEndsAt?.slice(0, 10)).toBe(iso(25));
    // Bob (the owner, who does not pay) is not blocked by Ann's subscription.
    expect(((await bob.get(PREFLIGHT)).json.blockers as Blocker[]).map(b => b.reason)).toEqual(['last_workspace_owner']);

    const refused = await remove(ann);
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe('paying_subscription');
    expect(await db.user.count({where: {id: annId}})).toBe(1);

    // Cancelled at period end (what the Cancel button records): deletable; the plan keeps running until then.
    await db.membership.update({where: {subscriptionId: 'sub_admin'}, data: {accessEndsAt: day(25)}});
    expect((await ann.get(PREFLIGHT)).json.canDelete).toBe(true);
    expect((await remove(ann)).status).toBe(200);
    expect(await db.workspace.findUniqueOrThrow({where: {id: ws}, select: {plan: true}})).toEqual({plan: 'pro'});
    expect(await db.membership.findUniqueOrThrow({where: {subscriptionId: 'sub_admin'}, select: {userId: true, email: true}})).toEqual({userId: null, email: null});
  });

  it('REQ-2: a solo paid workspace shows paid_workspace only (not also paying_subscription)', async () => {
    const ws = await mk(ann, 'Mine paid');
    await db.workspace.update({where: {id: ws}, data: {plan: 'pro'}});
    await db.membership.create({data: {subscriptionId: 'sub_own', priceKey: 'pro', status: 'active', userId: annId, workspaceId: ws, currentPeriodEnd: day(5)}});
    expect(((await ann.get(PREFLIGHT)).json.blockers as Blocker[]).map(b => b.reason)).toEqual(['paid_workspace']);
  });

  it('PRIV-7: the "kept" counts leave out what goes with a solo workspace or the Inbox', async () => {
    const solo = await mk(ann, 'Solo');
    const {card} = await boardWithCard(ann, solo, 'mine');
    expect((await ann.post(`/site-api/cards/${card}/comments`, {body: 'note to self'})).status).toBeLessThan(300);
    let pre = (await ann.get(PREFLIGHT)).json;
    expect(pre.summary.anonymised).toEqual({comments: 0, messages: 0, cards: 0});

    // A card and a comment in someone else's workspace do stay.
    const shared = await mk(bob, 'Shared');
    await db.workspaceMember.create({data: {workspaceId: shared, userId: annId, role: 'member'}});
    const {lane, card: bobCard} = await boardWithCard(bob, shared);
    expect((await ann.post(`/site-api/lanes/${lane}/cards`, {title: 'ann in shared'})).status).toBeLessThan(300);
    expect((await ann.post(`/site-api/cards/${bobCard}/comments`, {body: 'kept'})).status).toBeLessThan(300);
    pre = (await ann.get(PREFLIGHT)).json;
    expect(pre.summary.anonymised).toEqual({comments: 1, messages: 0, cards: 1});
  });

  it('DATA-1: deleting a solo user with a 500-card workspace (checklists, files) stays well under a 5 s statement timeout', async () => {
    // Bulk of other people's rows, so a missing index on a cascade shows as seq scans of a real-sized table.
    const other = await mk(bob, 'Big other');
    const o = await boardWithCard(bob, other);
    await db.$executeRaw`
      INSERT INTO cards (board_id, lane_id, workspace_id, title, position, number, updated_at)
      SELECT ${o.board}, ${o.lane}, ${other}, 'o' || g, 'p' || lpad(g::text, 6, '0'), 10 + g, now() FROM generate_series(1, 20000) g`;
    await db.$executeRaw`
      INSERT INTO checklists (card_id, workspace_id, title, position, updated_at)
      SELECT id, workspace_id, 'c', 'a', now() FROM cards WHERE workspace_id = ${other}`;
    await db.$executeRaw`
      INSERT INTO attachments (card_id, workspace_id, name, updated_at)
      SELECT id, workspace_id, 'f.txt', now() FROM cards WHERE workspace_id = ${other}`;

    const ws = await mk(ann, 'Big solo');
    const s = await boardWithCard(ann, ws);
    await db.$executeRaw`
      INSERT INTO cards (board_id, lane_id, workspace_id, title, position, number, created_by, updated_at)
      SELECT ${s.board}, ${s.lane}, ${ws}, 's' || g, 'p' || lpad(g::text, 6, '0'), 10 + g, ${annId}, now() FROM generate_series(1, 499) g`;
    await db.$executeRaw`
      INSERT INTO checklists (card_id, workspace_id, title, position, updated_at)
      SELECT id, workspace_id, 'c', 'a', now() FROM cards WHERE workspace_id = ${ws}`;
    await db.$executeRaw`
      INSERT INTO attachments (card_id, workspace_id, name, updated_at)
      SELECT id, workspace_id, 'f.txt', now() FROM cards WHERE workspace_id = ${ws}`;
    await db.$executeRaw`ANALYZE cards, checklists, attachments`;
    expect(await db.card.count({where: {workspaceId: ws}})).toBe(500);

    const started = Date.now();
    const scans = await db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
      await tx.$executeRaw`DELETE FROM users WHERE id = ${annId}`;
      // This transaction's own scans: without an index on the key, each deleted lane / card scans the whole child table.
      return tx.$queryRaw<{relname: string; seq_scan: number}[]>`
        SELECT relname::text, seq_scan::int FROM pg_stat_xact_user_tables WHERE relname IN ('cards', 'checklists', 'attachments')`;
    });
    const ms = Date.now() - started;
    expect(await db.workspace.count({where: {id: ws}})).toBe(0);
    expect(await db.card.count({where: {workspaceId: other}})).toBe(20001);
    expect(ms).toBeLessThan(2500);
    for (const s of scans) expect(s.seq_scan, s.relname).toBeLessThan(20);
  }, 30_000);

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
    // security log (audit_events, managed: it records the deletion itself) and the restore ledger (restore_ledger,
    // DATA-7: it records the deletion so a database restore cannot undo it; id and creation time only).
    // One prepared statement: each column counted through query_to_xml with identifiers quoted by format(%I).
    const cols = await db.$queryRaw<{t: string; c: string; n: number}[]>`
      SELECT table_name AS t, column_name AS c,
             (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I WHERE %I = %s', table_name, column_name, ${annId}::int), false, true, '')))[1]::text::int AS n
        FROM information_schema.columns
       WHERE table_schema = 'public' AND data_type IN ('integer', 'bigint') AND table_name NOT IN ('audit_events', 'restore_ledger', '_prisma_migrations')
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
