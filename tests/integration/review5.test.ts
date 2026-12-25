import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn} from './support/harness';

/** Review 5: people lists, label edits in a read-only workspace (real Postgres). */
describe.skipIf(!DATABASE_URL)('review 5 (integration)', () => {
  let ann: Browser; // owner
  let mia: Browser; // member, no seat on the private board
  let wsA: number;
  let ids: Record<string, number>;
  let secretCard: number;
  let openCard: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.51');
    mia = await signedIn(app, 'mia@example.test', undefined, '203.0.113.52');
    wsA = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    const users = await db.user.findMany({select: {id: true, email: true}});
    ids = Object.fromEntries(users.map(u => [u.email.split('@')[0]!, u.id]));
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: ids.mia!, role: 'member'}});
    const lane = async (name: string, visibility?: string) => {
      const b = await ann.post(`/site-api/workspaces/${wsA}/boards`, {name, lanes: ['L'], ...(visibility ? {visibility} : {})});
      return (await ann.get(`/site-api/boards/${b.json.board.id}`)).json.lanes[0].id as number;
    };
    secretCard = (await ann.post(`/site-api/lanes/${await lane('Secret', 'private')}/cards`, {title: 'Hidden'})).json.items[0].id;
    openCard = (await ann.post(`/site-api/lanes/${await lane('Open')}/cards`, {title: 'Visible'})).json.items[0].id;
  });

  it('a private board card is 404 for a member without a seat; a shared board card lists everyone', async () => {
    const people = async (b: Browser, card: number) => ((await b.get(`/site-api/cards/${card}/people`)).json.items as {id: number}[]).map(p => p.id);
    expect((await mia.get(`/site-api/cards/${secretCard}/people`)).status).toBe(404);
    expect((await people(ann, openCard)).sort()).toEqual([ids.ann, ids.mia].sort());
  });

  it('PATCH /labels/:id answers 409 workspace_read_only in a read-only workspace', async () => {
    const board = (await db.board.findFirstOrThrow({where: {workspaceId: wsA, name: 'Open'}})).id;
    const label = (await ann.post(`/site-api/boards/${board}/labels`, {name: 'Bug', colorHex: '#aa0000'})).json.label.id;
    await db.workspace.update({where: {id: wsA}, data: {memberCount: 11, graceUntil: new Date(Date.now() - 1000)}});
    const res = await ann.request('PATCH', `/site-api/labels/${label}`, {name: 'Renamed'});
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('workspace_read_only');
    expect((await db.label.findUniqueOrThrow({where: {id: label}})).name).toBe('Bug');
  });
});
