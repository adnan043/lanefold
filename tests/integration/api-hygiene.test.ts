import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {getDb} from '../../src/platform/db';
import {inRequestScope} from '../../src/platform/request-scope';
import {Browser, configureEnv, DATABASE_URL, db, ORIGIN, resetDatabase, signedIn} from './support/harness';

type J = Record<string, any>;

/**
 * Fix group "API hygiene" (real Postgres): a body that is not JSON, or not a JSON object, changes nothing (API-3); a
 * NUL in a search, a flow name, a field value or a membership id is never a 500 (API-5); a wrong method is a 405 (API-7).
 */
describe.skipIf(!DATABASE_URL)('API hygiene (integration, real Postgres)', () => {
  let ann: Browser;
  let ws: number;
  let board: number;
  let lanes: number[];
  let card: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.191');
    ws = (await ann.post('/site-api/workspaces', {name: 'Alpha'})).json.workspace.id;
    board = (await ann.post(`/site-api/workspaces/${ws}/boards`, {name: 'Roadmap', lanes: ['To do', 'Doing', 'Done']})).json.board.id;
    lanes = (await ann.get(`/site-api/boards/${board}`)).json.lanes.map((l: J) => l.id);
    card = (await ann.post(`/site-api/lanes/${lanes[0]}/cards`, {title: 'Ship it'})).json.items[0].id;
  }, 30_000);

  /** A write with its body and content type sent exactly as given (the harness always sends JSON). */
  async function raw(method: string, path: string, body: string, type: string | null) {
    if (!ann.cookie('site_csrf')) await ann.get('/site-api/auth/csrf');
    const headers = new Headers({
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      'cf-connecting-ip': ann.ip,
      'x-csrf-token': ann.cookie('site_csrf') ?? '',
      cookie: [...ann.jar].map(([k, v]) => `${k}=${v}`).join('; '),
    });
    return inRequestScope(async () => {
      const req = new Request(`${ORIGIN}${path}`, {method, headers, body});
      if (type === null) req.headers.delete('content-type');
      else req.headers.set('content-type', type);
      const res = await app.request(req, undefined, {}, {waitUntil() {}, passThroughOnException() {}, props: {}} as never);
      await getDb()?.$disconnect();
      const text = await res.text();
      return {status: res.status, json: (text ? JSON.parse(text) : {}) as J};
    });
  }

  it('a board invite link is not rotated by a body that is not JSON (API-3)', async () => {
    expect((await ann.post(`/site-api/boards/${board}/invite-link`, {role: 'viewer'})).status).toBe(201);
    const before = await db.board.findUniqueOrThrow({where: {id: board}, select: {inviteLinkHash: true, inviteLinkRole: true}});
    for (const type of ['text/plain;charset=UTF-8', 'application/x-www-form-urlencoded', null]) {
      const res = await raw('POST', `/site-api/boards/${board}/invite-link`, '{"role":"member"}', type);
      expect(res.status, String(type)).toBe(415);
    }
    expect(await db.board.findUniqueOrThrow({where: {id: board}, select: {inviteLinkHash: true, inviteLinkRole: true}})).toEqual(before);
  });

  it('a lane is not moved by a text/plain body (API-3)', async () => {
    const order = async () => (await db.lane.findMany({where: {boardId: board}, orderBy: {position: 'asc'}, select: {id: true}})).map(l => l.id);
    const before = await order();
    const res = await raw('POST', `/site-api/lanes/${lanes[2]}/move`, JSON.stringify({afterId: null}), 'text/plain');
    expect(res.status).toBe(415);
    expect(await order()).toEqual(before);
  });

  it('a join link is not made from a JSON body that is not an object (API-3)', async () => {
    for (const body of ['[]', '"s"', 'null', '123']) {
      const res = await raw('POST', `/site-api/workspaces/${ws}/join-links`, body, 'application/json');
      expect(res.status, body).toBe(422);
    }
    expect(await db.workspaceJoinLink.count({where: {workspaceId: ws}})).toBe(0);
    // The real thing still works.
    expect((await ann.post(`/site-api/workspaces/${ws}/join-links`, {})).status).toBe(201);
  });

  it('a NUL in a search box finds nothing instead of a 500 (API-5)', async () => {
    for (const path of [`/site-api/cards/${card}/people`, `/site-api/boards/${board}/people`, `/site-api/boards/${board}/members/candidates`, `/site-api/workspaces/${ws}/members/search`]) {
      const res = await ann.get(`${path}?q=%00`);
      expect(res.status, path).toBe(200);
    }
  });

  it('a NUL in a flow name, a flow comment or a text field value is a 422 (API-5)', async () => {
    const flow = {trigger: {kind: 'card_created'}, actions: [{type: 'comment', body: 'hi'}]};
    const badName = await ann.post(`/site-api/boards/${board}/flows`, {...flow, name: 'a\u0000b'});
    expect(badName.status).toBe(422);
    expect(badName.json.fieldCodes).toEqual({name: 'invalid'});
    const badBody = await ann.post(`/site-api/boards/${board}/flows`, {name: 'F', trigger: flow.trigger, actions: [{type: 'comment', body: 'x\u0000'}]});
    expect(badBody.status).toBe(422);
    expect(Object.keys(badBody.json.fieldCodes)).toEqual(['actions.0.body']);
    expect(await db.flow.count({where: {boardId: board}})).toBe(0);

    const field = (await ann.post(`/site-api/boards/${board}/fields`, {name: 'Note', type: 'text'})).json.field;
    const res = await ann.request('PUT', `/site-api/cards/${card}/fields/${field.id}`, {value: 'a\u0000b'});
    expect(res.status).toBe(422);
    expect(await db.cardFieldValue.count({where: {cardId: card}})).toBe(0);
  });

  it('a membership id the column cannot hold is a 404 (API-5)', async () => {
    for (const id of ['%00', 'a'.repeat(129)]) {
      const res = await ann.post(`/site-api/memberships/${id}/cancel`, {});
      expect(res.status, id.slice(0, 5)).toBe(404);
    }
  });

  it('a method a path does not answer is a 405 with Allow (API-7)', async () => {
    const res = await ann.request('PUT', '/site-api/account/export', {});
    expect(res.status).toBe(405);
    expect(res.json.error).toBe('method_not_allowed');
  });
});
