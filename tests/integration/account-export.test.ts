import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

/** PRIV-1 (with REQ-5, DATA-5): the export holds what the person wrote, uploaded and paid, and every row is reachable. */
describe.skipIf(!DATABASE_URL)('PRIV-1 account export completeness and paging (integration, real Postgres)', () => {
  let ann: Browser;
  let bob: Browser;
  let annId: number;
  let bobId: number;
  let ws: number;
  let board: number;
  let lane: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.91');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.92');
    annId = (await db.user.findUniqueOrThrow({where: {email: 'ann@example.test'}, select: {id: true}})).id;
    bobId = (await db.user.findUniqueOrThrow({where: {email: 'bob@example.test'}, select: {id: true}})).id;
    ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Roadmap', lanes: ['To do']})).json.board.id;
    lane = (await db.lane.findFirstOrThrow({where: {boardId: board}, select: {id: true}})).id;
    await db.workspaceMember.create({data: {workspaceId: ws, userId: bobId, role: 'member'}});
  });

  const card = (title: string, createdBy: number, position: string) =>
    db.card.create({data: {boardId: board, laneId: lane, workspaceId: ws, title, descriptionMd: `${title} description`, position, createdBy}, select: {id: true}});

  it('has the cards, checklists, files, assignments, conversations, orders and devices of the caller only', async () => {
    const mine = await card('ANN-UNIQUE-CARD-TITLE', annId, 'a');
    const theirs = await card('BOB-UNIQUE-CARD-TITLE', bobId, 'b');
    const list = await db.checklist.create({data: {cardId: mine.id, workspaceId: ws, title: 'Ann list', position: 'a'}, select: {id: true}});
    await db.checklistItem.create({data: {checklistId: list.id, workspaceId: ws, text: 'ANN-CHECK-ITEM', position: 'a'}});
    await db.attachment.create({data: {workspaceId: ws, cardId: mine.id, fileId: 'fileann1', name: 'ann-upload.pdf', contentType: 'application/pdf', size: 10, ready: true, uploadedBy: annId}});
    await db.attachment.create({data: {workspaceId: ws, cardId: theirs.id, fileId: 'filebob1', name: 'bob-upload.pdf', contentType: 'application/pdf', size: 10, ready: true, uploadedBy: bobId}});
    await db.cardMember.create({data: {cardId: theirs.id, userId: annId, workspaceId: ws}});
    await db.cardWatcher.create({data: {cardId: theirs.id, userId: annId}});
    const dm = await db.conversation.create({data: {workspaceId: ws, kind: 'dm', dmKey: `${annId}:${bobId}`}, select: {id: true}});
    await db.conversationMember.createMany({data: [{conversationId: dm.id, userId: annId, workspaceId: ws}, {conversationId: dm.id, userId: bobId, workspaceId: ws}]});
    await db.order.create({data: {checkoutId: 'chk_ann_1', priceKey: 'pro_monthly', status: 'paid', amountCents: 900, currency: 'USD', userId: annId, email: 'ann@example.test', paidAt: new Date()}});
    await db.order.create({data: {checkoutId: 'chk_bob_1', priceKey: 'pro_monthly', status: 'paid', amountCents: 901, currency: 'USD', userId: bobId, email: 'bob@example.test'}});

    const res = await ann.get('/site-api/account/export');
    expect(res.status).toBe(200);
    const j = res.json;
    const text = JSON.stringify(j);
    expect(j.cards.items.map((c: any) => c.title)).toEqual(['ANN-UNIQUE-CARD-TITLE']);
    expect(j.cards.items[0].descriptionMd).toBe('ANN-UNIQUE-CARD-TITLE description');
    expect(j.checklists.items.map((c: any) => c.title)).toEqual(['Ann list']);
    expect(j.checklistItems.items.map((c: any) => c.text)).toEqual(['ANN-CHECK-ITEM']);
    expect(j.attachments.items).toHaveLength(1);
    expect(j.attachments.items[0]).toMatchObject({name: 'ann-upload.pdf', download: expect.stringMatching(/^\/site-api\/attachments\/\d+\/view\?download=1$/)});
    expect(j.attachments.items[0]).not.toHaveProperty('fileId');
    expect(j.cardAssignments.items.map((c: any) => c.cardId)).toEqual([theirs.id]);
    expect(j.cardWatches.items.map((c: any) => c.cardId)).toEqual([theirs.id]);
    expect(j.conversations.items).toContainEqual(expect.objectContaining({conversationId: dm.id, kind: 'dm'}));
    expect(j.orders.items).toEqual([expect.objectContaining({priceKey: 'pro_monthly', amountCents: 900, status: 'paid'})]);
    expect(j.devices.length).toBeGreaterThanOrEqual(1);
    expect(j.devices[0]).toEqual({userAgent: expect.anything(), signedInAt: expect.any(String), lastUsedAt: expect.any(String), active: true});
    // Nothing of Bob, and no secrets
    expect(text).not.toMatch(/BOB-UNIQUE|bob-upload|bob@example\.test|chk_|fileann1|tokenHash|token_hash|ipHash|passwordHash/);
  });

  it('a list longer than a page: nextBefore leads to every row, only the caller\'s, with a bad list or cursor refused', async () => {
    const mine = await card('Ann card', annId, 'a');
    const base = Date.now() - 10_000_000;
    await db.comment.createMany({
      data: Array.from({length: 2001}, (_, i) => ({cardId: mine.id, workspaceId: ws, authorId: annId, bodyMd: `c${i}`, createdAt: new Date(base + i)})),
    });
    await db.comment.create({data: {cardId: mine.id, workspaceId: ws, authorId: bobId, bodyMd: 'BOB-COMMENT'}});

    const first = await ann.get('/site-api/account/export');
    expect(first.json.comments.items).toHaveLength(1000);
    expect(first.json.comments.truncated).toBe(true);
    const next = first.json.comments.nextBefore as string;
    expect(next).toMatch(/^\d+$/);

    const all = [...first.json.comments.items];
    let before: string | null = next;
    let pages = 0;
    while (before !== null) {
      const more = await ann.get(`/site-api/account/export/more?list=comments&before=${before}`);
      expect(more.status).toBe(200);
      expect(more.headers.get('cache-control')).toContain('no-store');
      expect(more.json.list).toBe('comments');
      all.push(...more.json.items);
      before = more.json.nextBefore;
      pages += 1;
    }
    expect(pages).toBe(2);
    const bodies = new Set(all.map((c: any) => c.bodyMd));
    expect(bodies.size).toBe(2001);
    expect(bodies.has('BOB-COMMENT')).toBe(false);

    // Bob with Ann's cursor reads Bob's own rows only.
    const bobs = await bob.get(`/site-api/account/export/more?list=comments&before=${Number(next) + 10_000}`);
    expect(bobs.json.items.map((c: any) => c.bodyMd)).toEqual(['BOB-COMMENT']);

    expect((await ann.get('/site-api/account/export/more?list=users&before=1')).status).toBe(422);
    expect((await ann.get('/site-api/account/export/more?list=__proto__&before=1')).status).toBe(422);
    expect((await ann.get('/site-api/account/export/more?list=comments&before=abc')).status).toBe(422);
    expect((await ann.get('/site-api/account/export/more?list=comments')).status).toBe(422);
    expect((await ann.request('HEAD', '/site-api/account/export/more?list=comments&before=1')).status).toBe(405);
    expect((await new Browser(app).get('/site-api/account/export/more?list=comments&before=1')).status).toBe(401);
  });

  it('like Trello: after leaving a workspace the export has none of its cards, checklists, card files, templates or flows; own comments stay', async () => {
    const mine = await card('BOB-LEFT-CARD', bobId, 'a');
    const list = await db.checklist.create({data: {cardId: mine.id, workspaceId: ws, title: 'BOB-LEFT-LIST', position: 'a'}, select: {id: true}});
    await db.checklistItem.create({data: {checklistId: list.id, workspaceId: ws, text: 'EDITED-LATER-BY-ANN', position: 'a'}});
    await db.attachment.create({data: {workspaceId: ws, cardId: mine.id, fileId: 'fileleft1', name: 'bob-left-card-file.pdf', contentType: 'application/pdf', size: 10, ready: true, uploadedBy: bobId}});
    await db.attachment.create({data: {workspaceId: ws, fileId: 'fileleft2', name: 'bob-chat-file.pdf', contentType: 'application/pdf', size: 10, ready: true, uploadedBy: bobId}});
    await db.comment.create({data: {cardId: mine.id, workspaceId: ws, authorId: bobId, bodyMd: 'BOB-OWN-WORDS'}});
    await db.cardTemplate.create({data: {workspaceId: ws, kind: 'card', name: 'BOB-LEFT-TEMPLATE', payload: {}, createdBy: bobId}});
    await db.flow.create({data: {boardId: board, workspaceId: ws, name: 'BOB-LEFT-FLOW', triggerKind: 'card_created', config: {}, createdBy: bobId}});
    await db.cardRecurrence.create({data: {cardId: mine.id, workspaceId: ws, boardId: board, frequency: 'weekly', anchorOn: new Date('2026-12-01'), nextRunOn: new Date('2026-12-08'), createdBy: bobId}});

    // While Bob is a member, it is all there.
    const before = (await bob.get('/site-api/account/export')).json;
    expect(before.cards.items.map((c: any) => c.title)).toEqual(['BOB-LEFT-CARD']);
    expect(before.checklistItems.items).toHaveLength(1);
    expect(before.attachments.items).toHaveLength(2);
    expect(before.cardTemplates.items).toHaveLength(1);
    expect(before.flows.items).toHaveLength(1);
    expect(before.cardRecurrences.items).toHaveLength(1);

    // Bob leaves; Ann goes on editing his card.
    await db.workspaceMember.delete({where: {workspaceId_userId: {workspaceId: ws, userId: bobId}}});
    await db.$executeRaw`DELETE FROM login_attempts WHERE kind = 'rl:export'`; // the hour's slot, taken by the first export
    const after = await bob.get('/site-api/account/export');
    expect(after.status).toBe(200);
    const j = after.json;
    for (const name of ['cards', 'checklists', 'checklistItems', 'cardTemplates', 'flows', 'cardRecurrences', 'workspaces', 'boards']) {
      expect(j[name].items, name).toEqual([]);
    }
    expect(j.attachments.items.map((a: any) => a.name)).toEqual(['bob-chat-file.pdf']);
    expect(j.comments.items.map((c: any) => c.bodyMd)).toEqual(['BOB-OWN-WORDS']);
    expect(JSON.stringify(j)).not.toMatch(/BOB-LEFT-|EDITED-LATER-BY-ANN|bob-left-card-file/);
    // The paging route answers by the same rule.
    for (const list of ['cards', 'checklists', 'checklistItems', 'attachments', 'flows', 'cardTemplates', 'cardRecurrences']) {
      const more = await bob.get(`/site-api/account/export/more?list=${list}&before=2000000000`);
      expect(more.status).toBe(200);
      expect(JSON.stringify(more.json.items), list).not.toMatch(/BOB-LEFT-|EDITED-LATER-BY-ANN|bob-left-card-file/);
    }

    // A seat on the board (a guest) opens the board again, and its cards come back.
    await db.boardMember.create({data: {boardId: board, userId: bobId, workspaceId: ws, role: 'member'}});
    const seated = await bob.get(`/site-api/account/export/more?list=cards&before=2000000000`);
    expect(seated.json.items.map((c: any) => c.title)).toEqual(['BOB-LEFT-CARD']);
  });

  it('a private board the person has no seat on is left out, as in the app', async () => {
    await card('BOB-PRIVATE-CARD', bobId, 'a');
    await db.board.update({where: {id: board}, data: {visibility: 'private'}});
    const res = await bob.get('/site-api/account/export');
    expect(res.json.cards.items).toEqual([]);
    // Ann (the owner) still sees private boards: her card there is hers to export.
    await card('ANN-PRIVATE-CARD', annId, 'b');
    expect((await ann.get('/site-api/account/export')).json.cards.items.map((c: any) => c.title)).toEqual(['ANN-PRIVATE-CARD']);
  });
});
