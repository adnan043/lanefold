import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

type J = Record<string, any>;

/** Voting on cards (docs/product/features/card-voting.md): the setting, the vote, who may, the counts (real Postgres). */
describe.skipIf(!DATABASE_URL)('card voting (integration, real Postgres)', () => {
  let ann: Browser; // owner of A (board admin)
  let cat: Browser; // member of A
  let vic: Browser; // viewer in A
  let bob: Browser; // another workspace
  let dee: Browser; // member of A, loses access in some tests
  let wsA: number;
  let boardA: number;
  let laneA: number;
  let card: number;
  let catId: number;
  let deeId: number;

  const ids = async (email: string) => (await db.user.findUniqueOrThrow({where: {email}, select: {id: true}})).id;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.91');
    cat = await signedIn(app, 'cat@example.test', undefined, '203.0.113.92');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.93');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.94');
    dee = await signedIn(app, 'dee@example.test', undefined, '203.0.113.95');
    wsA = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    await bob.post('/site-api/workspaces', {name: 'Beta'});
    catId = await ids('cat@example.test');
    deeId = await ids('dee@example.test');
    await db.workspaceMember.createMany({
      data: [
        {workspaceId: wsA, userId: catId, role: 'member'},
        {workspaceId: wsA, userId: await ids('vic@example.test'), role: 'viewer'},
        {workspaceId: wsA, userId: deeId, role: 'member'},
      ],
    });
    boardA = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Roadmap', lanes: ['To do', 'Doing']})).json.board.id;
    laneA = (await ann.get(`/site-api/boards/${boardA}`)).json.lanes[0].id;
    card = (await ann.post(`/site-api/lanes/${laneA}/cards`, {title: 'Dark mode'})).json.items[0].id;
  });

  const setVoting = (who: Browser, on: unknown, board = boardA) => who.request('PATCH', `/site-api/boards/${board}`, {voting: on});
  const vote = (who: Browser, voted: unknown, id = card) => who.request('PUT', `/site-api/cards/${id}/vote`, {voted});
  const stored = async (id = card) => (await db.card.findUniqueOrThrow({where: {id}, select: {voteCount: true}})).voteCount;
  const rows = (id = card) => db.cardVote.count({where: {cardId: id}});
  const boardRead = async (who: Browser) => (await who.get(`/site-api/boards/${boardA}`)).json as J;
  const faceOf = (b: J, id = card) => (b.lanes as J[]).flatMap(l => l.cards as J[]).find(c => c.id === id)!;

  describe('the board setting', () => {
    it('is off for a new board; a board admin turns it on and off; the board read and the delta say so', async () => {
      expect((await boardRead(ann)).board.voting).toBe(false);
      const rev = (await boardRead(ann)).board.rev;
      expect((await setVoting(ann, true)).status).toBe(200);
      expect((await db.board.findUniqueOrThrow({where: {id: boardA}, select: {voting: true}})).voting).toBe(true);
      expect((await boardRead(cat)).board.voting).toBe(true);
      expect((await cat.get(`/site-api/boards/${boardA}/changes?since=${rev}`)).json.board.voting).toBe(true);
      expect((await setVoting(ann, false)).status).toBe(200);
      expect((await boardRead(cat)).board.voting).toBe(false);
    });

    it('takes only a boolean, from a board admin only', async () => {
      for (const bad of ['true', 1, null, {}]) expect((await setVoting(ann, bad)).status, JSON.stringify(bad)).toBe(422);
      expect((await setVoting(cat, true)).status).toBe(403);
      expect((await setVoting(vic, true)).status).toBe(403);
      expect((await setVoting(bob, true)).status).toBe(404);
    });
  });

  describe('voting off', () => {
    it('refuses a vote with 409 voting_off and writes nothing', async () => {
      const res = await vote(cat, true);
      expect(res.status).toBe(409);
      expect(res.json.error).toBe('voting_off');
      expect(await rows()).toBe(0);
      expect(await stored()).toBe(0);
    });

    it('keeps existing votes while off; they come back when it is turned on again', async () => {
      await setVoting(ann, true);
      await vote(cat, true);
      await setVoting(ann, false);
      expect(await rows()).toBe(1);
      expect(faceOf(await boardRead(cat)).votedByMe).toBe(false); // not read while off
      expect((await cat.get(`/site-api/cards/${card}/detail`)).json).toMatchObject({voting: false, voted: false, voters: []});
      await setVoting(ann, true);
      const face = faceOf(await boardRead(cat));
      expect(face).toMatchObject({voteCount: 1, votedByMe: true});
    });
  });

  describe('voting on', () => {
    beforeEach(async () => {
      await setVoting(ann, true);
    });

    it('vote, repeat, unvote, repeat: idempotent, and the count stays right', async () => {
      const on = await vote(cat, true);
      expect(on.status).toBe(200);
      expect(on.json).toMatchObject({voted: true, voteCount: 1});
      expect(on.json.card).toMatchObject({id: card, voteCount: 1});
      const again = await vote(cat, true);
      expect(again.json).toEqual({voted: true, voteCount: 1}); // nothing changed: no card, no rev
      expect(await rows()).toBe(1);
      expect(await stored()).toBe(1);
      expect((await db.cardVote.findFirstOrThrow({where: {cardId: card, userId: catId}})).workspaceId).toBe(wsA);
      const off = await vote(cat, false);
      expect(off.json).toMatchObject({voted: false, voteCount: 0});
      expect((await vote(cat, false)).json).toEqual({voted: false, voteCount: 0});
      expect(await rows()).toBe(0);
      expect(await stored()).toBe(0);
    });

    it('refuses a body that is not {voted: boolean}', async () => {
      for (const bad of [{voted: 'yes'}, {}, {voted: 1}]) expect((await cat.request('PUT', `/site-api/cards/${card}/vote`, bad)).status).toBe(422);
      expect(await rows()).toBe(0);
    });

    it('two people voting at the same time end with a count of 2; the same person twice at once counts once', async () => {
      const [a, b] = await Promise.all([vote(cat, true), vote(dee, true)]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(await stored()).toBe(2);
      expect(await rows()).toBe(2);
      await Promise.all([vote(ann, true), vote(ann, true), vote(ann, true)]);
      expect(await stored()).toBe(3);
      expect(await rows()).toBe(3);
    });

    it('a viewer gets 403; another workspace, a missing card and a private board without a seat get 404; signed out 401', async () => {
      expect((await vote(vic, true)).status).toBe(403);
      expect((await vote(bob, true)).status).toBe(404);
      expect((await vote(ann, true, 99_999_999)).status).toBe(404);
      expect((await vote(new Browser(app, '203.0.113.99'), true)).status).toBe(401);
      expect((await ann.request('PATCH', `/site-api/boards/${boardA}`, {visibility: 'private'})).status).toBe(200);
      expect((await vote(dee, true)).status).toBe(404);
      expect(await rows()).toBe(0);
    });

    it('an archived card cannot be voted on, and keeps its votes', async () => {
      await vote(cat, true);
      expect((await ann.post(`/site-api/cards/${card}/archive`)).status).toBe(200);
      expect((await vote(dee, true)).status).toBe(404);
      expect(await stored()).toBe(1);
      expect(await rows()).toBe(1);
    });

    it('refuses the read-only demo admin (D11)', async () => {
      const demo = await signedIn(app, 'demo@example.test', undefined, '203.0.113.96');
      const demoId = await ids('demo@example.test');
      await db.workspaceMember.create({data: {workspaceId: wsA, userId: demoId, role: 'member'}});
      const role = await db.role.upsert({
        where: {slug: 'demo-read-only'},
        create: {slug: 'demo-read-only', name: 'Demo (read-only)', description: 'The store preview demo admin.'},
        update: {},
        select: {id: true},
      });
      await db.userRole.create({data: {userId: demoId, roleId: role.id}});
      expect((await demo.get(`/site-api/cards/${card}/detail`)).status).toBe(200); // reading still works
      const res = await vote(demo, true);
      expect(res.status).toBe(403);
      expect(res.json.error).toBe('forbidden');
      expect(await rows()).toBe(0);
    });

    it('the card panel lists voters by name only (never an email) and says whether I voted', async () => {
      await vote(cat, true);
      await vote(dee, true);
      const mine = (await cat.get(`/site-api/cards/${card}/detail`)).json as J;
      expect(mine.voting).toBe(true);
      expect(mine.voted).toBe(true);
      expect(mine.card.voteCount).toBe(2);
      expect(mine.voters).toEqual([
        {id: catId, name: 'cat'},
        {id: deeId, name: 'dee'},
      ]);
      expect(JSON.stringify(mine)).not.toMatch(/@example\.test/);
      const viewer = (await vic.get(`/site-api/cards/${card}/detail`)).json as J;
      expect(viewer.voted).toBe(false);
      expect(viewer.voters).toHaveLength(2); // a viewer sees the count and the voters
    });

    it('the board read carries voteCount for all and votedByMe for the viewer only; the lane page too', async () => {
      await vote(cat, true);
      expect(faceOf(await boardRead(cat))).toMatchObject({voteCount: 1, votedByMe: true});
      expect(faceOf(await boardRead(ann))).toMatchObject({voteCount: 1, votedByMe: false});
      expect(faceOf(await boardRead(vic))).toMatchObject({voteCount: 1, votedByMe: false});
      const page = (await cat.get(`/site-api/lanes/${laneA}/cards?after=`)).json as J;
      expect(page.items.find((c: J) => c.id === card)).toMatchObject({voteCount: 1, votedByMe: true});
    });

    it('a vote bumps the board rev: the delta carries the new count (and my own flag), an unchanged repeat does not', async () => {
      const rev = (await boardRead(ann)).board.rev;
      await vote(cat, true);
      const delta = (await ann.get(`/site-api/boards/${boardA}/changes?since=${rev}`)).json as J;
      expect(delta.cards.find((c: J) => c.id === card)).toMatchObject({voteCount: 1, votedByMe: false});
      const mineDelta = (await cat.get(`/site-api/boards/${boardA}/changes?since=${rev}`)).json as J;
      expect(mineDelta.cards.find((c: J) => c.id === card)).toMatchObject({voteCount: 1, votedByMe: true});
      const after = (await boardRead(ann)).board.rev;
      expect(BigInt(after)).toBeGreaterThan(BigInt(rev));
      await vote(cat, true);
      expect((await boardRead(ann)).board.rev).toBe(after);
      // No activity row and no notification for a vote.
      expect(await db.activity.count({where: {cardId: card, actorId: catId}})).toBe(0);
      expect(await db.notification.count({where: {actorId: catId}})).toBe(0);
    });

    it('removed from the workspace: their votes go and the counts drop', async () => {
      const other = (await ann.post(`/site-api/lanes/${laneA}/cards`, {title: 'Second'})).json.items[0].id;
      await vote(dee, true);
      await vote(dee, true, other);
      await vote(cat, true);
      expect(await stored()).toBe(2);
      expect((await ann.delete(`/site-api/workspaces/${wsA}/members/${deeId}`)).status).toBe(200);
      expect(await db.cardVote.count({where: {userId: deeId}})).toBe(0);
      expect(await stored()).toBe(1);
      expect(await stored(other)).toBe(0);
      expect(await db.cardVote.count({where: {userId: catId}})).toBe(1);
    });

    it('a removed seat on a private board drops their votes on its cards and corrects the count', async () => {
      expect((await ann.request('PATCH', `/site-api/boards/${boardA}`, {visibility: 'private'})).status).toBe(200);
      expect((await ann.request('PUT', `/site-api/boards/${boardA}/members/${deeId}`, {role: 'member'})).status).toBe(200);
      expect((await vote(dee, true)).status).toBe(200);
      await vote(ann, true);
      expect(await stored()).toBe(2);
      expect((await ann.delete(`/site-api/boards/${boardA}/members/${deeId}`)).status).toBe(200);
      expect(await db.cardVote.count({where: {userId: deeId}})).toBe(0);
      expect(await stored()).toBe(1);
    });

    it('a removed seat stamps the card: the delta carries the lowered count', async () => {
      expect((await ann.request('PATCH', `/site-api/boards/${boardA}`, {visibility: 'private'})).status).toBe(200);
      expect((await ann.request('PUT', `/site-api/boards/${boardA}/members/${deeId}`, {role: 'member'})).status).toBe(200);
      await vote(dee, true);
      await vote(ann, true);
      const rev = (await boardRead(ann)).board.rev;
      expect((await ann.delete(`/site-api/boards/${boardA}/members/${deeId}`)).status).toBe(200);
      const delta = (await ann.get(`/site-api/boards/${boardA}/changes?since=${rev}`)).json as J;
      expect(delta.cards.find((c: J) => c.id === card)).toMatchObject({voteCount: 1, votedByMe: true});
    });

    it('moving a card to a board some voters cannot see drops their votes and lowers the count; the others stay', async () => {
      const boardB = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Secret', lanes: ['Inbox'], visibility: 'private'})).json.board.id;
      expect((await ann.request('PATCH', `/site-api/boards/${boardB}`, {visibility: 'private'})).status).toBe(200);
      const laneB = (await ann.get(`/site-api/boards/${boardB}`)).json.lanes[0].id;
      expect((await ann.request('PUT', `/site-api/boards/${boardB}/members/${catId}`, {role: 'member'})).status).toBe(200);
      await vote(ann, true); // the workspace owner sees every board
      await vote(cat, true); // seated on B
      await vote(dee, true); // no seat on B
      expect(await stored()).toBe(3);
      expect((await ann.post(`/site-api/cards/${card}/move-to-board`, {boardId: boardB, laneId: laneB})).status).toBe(200);
      expect(await stored()).toBe(2);
      expect((await db.cardVote.findMany({where: {cardId: card}, select: {userId: true}, orderBy: {userId: 'asc'}})).map(v => v.userId).sort()).toEqual(
        [catId, await ids('ann@example.test')].sort((a, b) => a - b)
      );
    });

    it('a vote racing a removal from the workspace never outlives it', async () => {
      // The removal holds dee's membership row (deleted, not yet committed) while dee's vote arrives: the vote waits for
      // it, sees no access when it commits, and writes nothing.
      let pending: Promise<{status: number}> | null = null;
      await db.$transaction(
        async tx => {
          await tx.workspaceMember.deleteMany({where: {workspaceId: wsA, userId: deeId}});
          pending = vote(dee, true);
          await new Promise(resolve => setTimeout(resolve, 400));
        },
        {timeout: 10_000}
      );
      const res = await pending!;
      expect(res.status).toBe(404);
      expect(await db.cardVote.count({where: {userId: deeId}})).toBe(0);
      expect(await stored()).toBe(0);
    });

    it('a deleted account takes its votes and the counts with it', async () => {
      await vote(dee, true);
      await vote(cat, true);
      await db.user.delete({where: {id: deeId}});
      expect(await rows()).toBe(1);
      expect(await stored()).toBe(1);
    });

    it('copying a card, or copying it to another board, does not copy its votes', async () => {
      await vote(cat, true);
      await vote(dee, true);
      const copy = await ann.post(`/site-api/cards/${card}/copy`);
      expect(copy.status).toBe(201);
      expect(await stored(copy.json.cardId)).toBe(0);
      expect(await rows(copy.json.cardId)).toBe(0);
      const boardB = (await ann.post(`/site-api/workspaces/${wsA}/boards`, {name: 'Other', lanes: ['Inbox']})).json.board.id;
      const laneB = (await ann.get(`/site-api/boards/${boardB}`)).json.lanes[0].id;
      expect((await ann.post(`/site-api/cards/${card}/copy-to-board`, {boardId: boardB, laneId: laneB})).status).toBe(201);
      const copied = await db.card.findFirstOrThrow({where: {boardId: boardB}, select: {id: true, voteCount: true}});
      expect(copied.voteCount).toBe(0);
      expect(await rows(copied.id)).toBe(0);
      expect(await stored()).toBe(2); // the original keeps its votes
    });

    it('the account export lists my own votes only', async () => {
      await vote(cat, true);
      await vote(dee, true);
      const j = (await cat.get('/site-api/account/export')).json as J;
      expect(j.cardVotes.items).toEqual([{cardId: card, workspaceId: wsA, createdAt: expect.any(String)}]);
    });
  });
});
