import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Colour covers and card aging (docs/product/features/card-covers-aging.md), real Postgres: PUT /cards/:id/cover with
 * a colour, the one-cover-at-a-time rule, the board answer's new fields, and the `cardAging` board setting.
 */
describe.skipIf(!DATABASE_URL)('colour covers and card aging (integration, real Postgres)', () => {
  let ann: Browser; // workspace owner (board admin)
  let bob: Browser; // another workspace
  let cat: Browser; // member of Ann's workspace (can write cards, not a board admin)
  let vic: Browser; // viewer of Ann's workspace
  let ws: number;
  let board: number;
  let lane: number;
  let lane2: number;
  let card: number;

  const cover = (who: Browser, body: unknown, id = card) => who.request('PUT', `/site-api/cards/${id}/cover`, body);
  const stored = async () => db.card.findUniqueOrThrow({where: {id: card}, select: {coverColor: true, coverFull: true, coverFileId: true}});
  const onBoard = async (who: Browser = ann) => {
    const res = (await who.get(`/site-api/boards/${board}`)).json;
    return res.lanes.flatMap((l: {cards: {id: number}[]}) => l.cards).find((c: {id: number}) => c.id === card);
  };
  /** A ready image attachment on the card, as an upload would leave it (the file itself is not needed here). */
  const image = async (contentType = 'image/png') =>
    (
      await db.attachment.create({
        data: {workspaceId: ws, cardId: card, uploadedBy: await userId('ann@example.test'), name: 'shot.png', contentType, size: 10, fileId: `f${Date.now()}${Math.floor(Math.random() * 1e6)}`.slice(0, 32), ready: true},
        select: {id: true, fileId: true},
      })
    );

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.91');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.92');
    cat = await signedIn(app, 'cat@example.test', undefined, '203.0.113.93');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.94');
    ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    await bob.post('/site-api/workspaces', {name: 'Beta'});
    await db.workspaceMember.create({data: {workspaceId: ws, userId: await userId('cat@example.test'), role: 'member'}});
    await db.workspaceMember.create({data: {workspaceId: ws, userId: await userId('vic@example.test'), role: 'viewer'}});
    const made = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Ops', visibility: 'workspace', lanes: ['To do', 'Doing']})).json.board.id as number;
    board = made;
    const lanes = (await ann.get(`/site-api/boards/${board}`)).json.lanes as {id: number}[];
    lane = lanes[0]!.id;
    lane2 = lanes[1]!.id;
    card = (await ann.post(`/site-api/lanes/${lane}/cards`, {title: 'Release day'})).json.items[0].id;
  });

  it('a new card has no cover; the board answer carries coverColor, coverFull and laneEnteredAt', async () => {
    const c = await onBoard();
    expect(c.coverColor).toBeNull();
    expect(c.coverFull).toBe(false);
    expect(typeof c.laneEnteredAt).toBe('string');
    expect(Number.isNaN(Date.parse(c.laneEnteredAt))).toBe(false);
  });

  it('sets a colour strip, then a full cover; the answer, the board and the panel say so', async () => {
    const res = await cover(ann, {color: 'green'});
    expect(res.status).toBe(200);
    expect(res.json.card.coverColor).toBe('green');
    expect(res.json.card.coverFull).toBe(false);
    expect(await stored()).toMatchObject({coverColor: 'green', coverFull: false, coverFileId: null});
    expect((await cover(ann, {color: 'purple', full: true})).status).toBe(200);
    expect(await stored()).toMatchObject({coverColor: 'purple', coverFull: true});
    expect(await onBoard()).toMatchObject({coverColor: 'purple', coverFull: true});
    const panel = (await ann.get(`/site-api/cards/${card}/detail`)).json.card;
    expect(panel).toMatchObject({coverColor: 'purple', coverFull: true, coverAttachmentId: null});
  });

  it('one cover at a time: an image clears the colour, a colour clears the image; null clears both', async () => {
    const img = await image();
    await cover(ann, {color: 'red', full: true});
    expect((await cover(ann, {attachmentId: img.id})).status).toBe(200);
    expect(await stored()).toEqual({coverColor: null, coverFull: false, coverFileId: img.fileId});
    expect((await onBoard()).coverAttachmentId).toBe(img.id);
    expect((await cover(ann, {color: 'sky'})).status).toBe(200);
    expect(await stored()).toEqual({coverColor: 'sky', coverFull: false, coverFileId: null});
    expect((await onBoard()).coverAttachmentId).toBeNull();
    // Removing a cover never deletes the image.
    expect(await db.attachment.count({where: {id: img.id}})).toBe(1);
    for (const off of [{color: null}, {attachmentId: null}]) {
      await cover(ann, {color: 'lime', full: true});
      expect((await cover(ann, off)).status, JSON.stringify(off)).toBe(200);
      expect(await stored()).toEqual({coverColor: null, coverFull: false, coverFileId: null});
    }
  });

  it('refuses unknown colours and mixed or empty bodies (422), changing nothing', async () => {
    await cover(ann, {color: 'blue'});
    const img = await image();
    for (const bad of [{color: 'teal'}, {color: '#ff0000'}, {color: 'Green'}, {color: 'green', full: 'yes'}, {}, {full: true}, {color: 'green', attachmentId: img.id}, {attachmentId: 'x'}, {attachmentId: -1}]) {
      expect((await cover(ann, bad)).status, JSON.stringify(bad)).toBe(422);
    }
    expect(await stored()).toMatchObject({coverColor: 'blue', coverFull: false, coverFileId: null});
  });

  it('a member who can write sets a cover; a viewer gets 403; another workspace 404; signed out 401', async () => {
    expect((await cover(cat, {color: 'orange'})).status).toBe(200);
    expect((await cover(vic, {color: 'pink'})).status).toBe(403);
    expect((await cover(bob, {color: 'pink'})).status).toBe(404);
    expect((await new Browser(app, '203.0.113.99').request('PUT', `/site-api/cards/${card}/cover`, {color: 'pink'})).status).toBe(401);
    expect((await stored()).coverColor).toBe('orange');
  });

  it('the change feed carries the cover, and a move resets laneEnteredAt', async () => {
    const before = (await ann.get(`/site-api/boards/${board}`)).json.board.rev as string;
    await cover(ann, {color: 'yellow'});
    const delta = (await cat.get(`/site-api/boards/${board}/changes?since=${before}`)).json;
    expect(delta.cards.find((c: {id: number}) => c.id === card)).toMatchObject({coverColor: 'yellow', coverFull: false});
    const old = new Date(Date.now() - 20 * 86_400_000);
    await db.card.update({where: {id: card}, data: {laneEnteredAt: old}});
    expect(Date.parse((await onBoard()).laneEnteredAt)).toBe(old.getTime());
    const moved = await ann.post(`/site-api/cards/${card}/move`, {laneId: lane2});
    expect(moved.status).toBe(200);
    expect(Date.parse((await onBoard()).laneEnteredAt)).toBeGreaterThan(Date.now() - 60_000);
  });

  it('copying a card keeps its colour cover', async () => {
    await cover(ann, {color: 'pink', full: true});
    const res = await ann.post(`/site-api/cards/${card}/copy`, {});
    expect(res.status).toBeLessThan(300);
    const copy = await db.card.findFirstOrThrow({where: {boardId: board, title: 'Release day (copy)'}, select: {coverColor: true, coverFull: true}});
    expect(copy).toEqual({coverColor: 'pink', coverFull: true});
  });

  it('card aging: off by default; a board admin turns it on; members and viewers 403; another workspace 404', async () => {
    const aging = async () => (await db.board.findUniqueOrThrow({where: {id: board}, select: {cardAging: true}})).cardAging;
    expect(await aging()).toBe(false);
    expect((await ann.get(`/site-api/boards/${board}`)).json.board.cardAging).toBe(false);
    const before = (await ann.get(`/site-api/boards/${board}`)).json.board.rev as string;
    expect((await ann.request('PATCH', `/site-api/boards/${board}`, {cardAging: true})).status).toBe(200);
    expect(await aging()).toBe(true);
    expect((await ann.get(`/site-api/boards/${board}`)).json.board.cardAging).toBe(true);
    expect((await cat.get(`/site-api/boards/${board}/changes?since=${before}`)).json.board.cardAging).toBe(true);
    for (const bad of ['true', 1, null, {}]) expect((await ann.request('PATCH', `/site-api/boards/${board}`, {cardAging: bad})).status, JSON.stringify(bad)).toBe(422);
    for (const who of [cat, vic]) expect((await who.request('PATCH', `/site-api/boards/${board}`, {cardAging: false})).status).toBe(403);
    expect((await bob.request('PATCH', `/site-api/boards/${board}`, {cardAging: false})).status).toBe(404);
    expect(await aging()).toBe(true);
  });
});
