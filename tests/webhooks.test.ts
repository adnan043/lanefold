import {createHmac} from 'node:crypto';
import {describe, expect, it} from 'vitest';

import {checkWebhookUrl, hostOf, MAX_WEBHOOK_URL} from '../src/lib/webhook-url';
import {
  ALL_EVENTS_MASK,
  buildPayload,
  cardChangeEvents,
  changesOf,
  maskOf,
  readEvent,
  TEST_EVENT,
  typesOf,
  WEBHOOK_EVENT_TYPES,
  type PayloadContext,
  type WebhookEvent,
} from '../src/server/webhooks/events';
import {BACKOFF_MINUTES, DISABLE_AFTER, failuresAfter, judge, MAX_ATTEMPTS, nextAttemptAt, shouldDisable} from '../src/server/webhooks/policy';
import {endpointSecret, HEADER_ID, HEADER_SIGNATURE, HEADER_TIMESTAMP, signatureOf, signedHeaders} from '../src/server/webhooks/signing';

/** Roadmap item 12, outgoing webhooks: the pure parts (address rules, payload, signing, retry and disable rules). */

describe('webhook address rules', () => {
  it.each([
    ['https://hooks.example.com/in', 'https://hooks.example.com/in'],
    ['  https://Example.COM/path?x=1  ', 'https://example.com/path?x=1'],
    ['https://example.com:443/a', 'https://example.com/a'],
    ['https://a.b.example.co.uk/x#frag', 'https://a.b.example.co.uk/x#frag'],
    ['https://xn--bcher-kva.com/', 'https://xn--bcher-kva.com/'],
    ['https://ec2.compute.example.com/1-2-3/', 'https://ec2.compute.example.com/1-2-3/'], // numbers in the path are fine
    ['https://v2.api.example.com/', 'https://v2.api.example.com/'],
  ])('accepts %s', (raw, url) => {
    const got = checkWebhookUrl(raw);
    expect(got).toMatchObject({ok: true, url});
  });

  it.each([
    [undefined, 'required'],
    ['', 'required'],
    ['   ', 'required'],
    [42, 'required'],
    ['not a url', 'invalid'],
    ['https://exa mple.com/', 'invalid'],
    ['https://example.com/\u0000', 'invalid'],
    ['http://example.com/', 'not_https'],
    ['ftp://example.com/', 'not_https'],
    ['javascript:alert(1)', 'not_https'],
    ['https://example.com:8443/', 'port'],
    ['https://example.com:80/', 'port'],
    ['https://user:pass@example.com/', 'credentials'],
    ['https://user@example.com/', 'credentials'],
    ['https://127.0.0.1/', 'ip_address'],
    ['https://10.0.0.8/x', 'ip_address'],
    ['https://169.254.169.254/latest/meta-data', 'ip_address'],
    ['https://2130706433/', 'ip_address'], // decimal 127.0.0.1
    ['https://0x7f.1/', 'ip_address'], // hex short form
    ['https://[::1]/', 'ip_address'],
    ['https://[fd00::1]/', 'ip_address'],
    ['https://[::ffff:127.0.0.1]/', 'ip_address'],
    ['https://localhost/', 'local_host'],
    ['https://localhost./', 'local_host'],
    ['https://LOCALHOST/', 'local_host'],
    ['https://api.localhost/', 'local_host'],
    ['https://printer.local/', 'local_host'],
    ['https://db.internal/', 'local_host'],
    ['https://metadata.google.internal/', 'local_host'],
    ['https://box.localdomain/', 'local_host'],
    ['https://router.home.arpa/', 'local_host'],
    ['https://intranet/', 'local_host'],
    ['https://intranet./', 'local_host'],
    ['https://nas.lan/', 'local_host'],
    ['https://server.home/', 'local_host'],
    ['https://wiki.corp/', 'local_host'],
    ['https://hooks.example.test/', 'local_host'],
    ['https://abc.onion/', 'local_host'],
    ['https://x.invalid/', 'local_host'],
    ['https://hooks.example/', 'local_host'],
    ['https://10.0.0.1.nip.io/', 'ip_address'],
    ['https://nip.io/', 'ip_address'],
    ['https://127-0-0-1.sslip.io/', 'ip_address'],
    ['https://www-192-168-0-1.sslip.io/', 'ip_address'],
    ['https://7f000001.xip.io/', 'ip_address'],
    ['https://anything.localtest.me/', 'ip_address'],
    ['https://lvh.me/', 'ip_address'],
    ['https://10.0.0.1.example.com/', 'ip_address'], // an address spelled in the name
    ['https://a.169.254.169.254.example.com/', 'ip_address'],
    ['https://127-0-0-1.wildcard.example.com/', 'ip_address'], // a dashed address in a label
  ])('refuses %j (%s)', (raw, code) => {
    const got = checkWebhookUrl(raw);
    expect(got.ok).toBe(false);
    if (!got.ok) {
      expect(got.code).toBe(code);
      expect(got.message.length).toBeGreaterThan(5);
    }
  });

  it('refuses an address over 2048 characters, accepts one at the limit', () => {
    const base = 'https://example.com/';
    expect(checkWebhookUrl(base + 'a'.repeat(MAX_WEBHOOK_URL - base.length))).toMatchObject({ok: true});
    expect(checkWebhookUrl(base + 'a'.repeat(MAX_WEBHOOK_URL - base.length + 1))).toMatchObject({ok: false, code: 'too_long'});
  });

  it("refuses this site's own host", () => {
    const own = hostOf('https://app.example.com');
    expect(own).toBe('app.example.com');
    expect(checkWebhookUrl('https://APP.example.com/site-api/x', own)).toMatchObject({ok: false, code: 'own_site'});
    expect(checkWebhookUrl('https://other.example.com/x', own)).toMatchObject({ok: true});
    expect(hostOf(null)).toBeNull();
    expect(hostOf('nonsense')).toBeNull();
  });
});

describe('webhook events', () => {
  it('maps events to bits and back, all distinct', () => {
    expect(typesOf(maskOf(['card.moved', 'comment.created']))).toEqual(['card.moved', 'comment.created']);
    expect(typesOf(ALL_EVENTS_MASK)).toEqual(WEBHOOK_EVENT_TYPES);
    expect(new Set(WEBHOOK_EVENT_TYPES.map(t => maskOf([t]))).size).toBe(WEBHOOK_EVENT_TYPES.length);
    expect(typesOf(0)).toEqual([]);
  });

  it('names the changed fields card.updated reports, and completed / reopened apart', () => {
    expect(changesOf(['title', 'descriptionMd', 'startDate', 'estimateMinutes', 'dueAt', 'priority'])).toEqual(['title', 'description', 'dueDate', 'priority']);
    expect(changesOf(['startDate'])).toEqual([]);
    const card = {workspaceId: 1, boardId: 2, cardId: 3};
    expect(cardChangeEvents(card, 9, ['startDate'], {justCompleted: false, justReopened: false})).toEqual([]);
    expect(cardChangeEvents(card, 9, [], {justCompleted: true, justReopened: false}).map(e => e.type)).toEqual(['card.completed']);
    expect(cardChangeEvents(card, 9, ['title'], {justCompleted: false, justReopened: true})).toEqual([
      {...card, actorId: 9, type: 'card.reopened'},
      {...card, actorId: 9, type: 'card.updated', changes: ['title']},
    ]);
  });

  it('reads back only events it wrote', () => {
    const ok = {id: 'evt_abcdefghijklmnopqrstuvwx', type: 'card.moved', occurredAt: '2026-12-29T10:00:00.000Z', workspaceId: 1, boardId: 2, cardId: 3, actorId: 4, fromListId: 5, toListId: 6};
    expect(readEvent(ok)).toEqual(ok);
    expect(readEvent({...ok, type: 'card.deleted'})).toBeNull();
    expect(readEvent({...ok, id: 'nope'})).toBeNull();
    expect(readEvent({...ok, cardId: 0})).toBeNull();
    expect(readEvent({...ok, actorId: 'x'})).toBeNull();
    expect(readEvent(null)).toBeNull();
    expect(readEvent([])).toBeNull();
    expect(readEvent({...ok, type: TEST_EVENT, boardId: 0, cardId: 0})).toMatchObject({type: TEST_EVENT, boardId: 0, cardId: 0});
    expect(readEvent({...ok, type: 'card.updated', changes: ['title', 'evil', 'description']})?.changes).toEqual(['title', 'description']);
  });
});

describe('webhook payload', () => {
  const ctx: PayloadContext = {
    workspace: {id: 1, name: 'Acme'},
    board: {id: 2, name: 'Roadmap'},
    card: {
      id: 3,
      number: 42,
      title: 'Ship it',
      list: {id: 6, name: 'Done'},
      dueDate: new Date('2026-12-31T00:00:00.000Z'),
      dueAt: null,
      completedAt: new Date(),
      archivedAt: null,
    },
    actor: {id: 4, name: 'Maria Khan'},
    origin: 'https://lanefold.example.com/',
  };
  const event = (over: Partial<WebhookEvent>): WebhookEvent => ({
    id: 'evt_abcdefghijklmnopqrstuvwx',
    type: 'card.created',
    occurredAt: '2026-12-29T10:00:00.000Z',
    workspaceId: 1,
    boardId: 2,
    cardId: 3,
    actorId: 4,
    ...over,
  });

  it('has the version-1 shape with chosen fields only', () => {
    const body = buildPayload(event({}), ctx);
    expect(body).toEqual({
      version: 1,
      id: 'evt_abcdefghijklmnopqrstuvwx',
      type: 'card.created',
      occurredAt: '2026-12-29T10:00:00.000Z',
      workspace: {id: 1, name: 'Acme'},
      board: {id: 2, name: 'Roadmap'},
      card: {
        id: 3,
        number: 42,
        title: 'Ship it',
        list: {id: 6, name: 'Done'},
        url: 'https://lanefold.example.com/app/b/2/c/3',
        dueDate: '2026-12-31',
        dueAt: null,
        completed: true,
        archived: false,
      },
      actor: {id: 4, name: 'Maria Khan'},
    });
  });

  it('a move names both lists; an update flags the description, never its text; a comment is its id', () => {
    expect(buildPayload(event({type: 'card.moved', fromListId: 5, toListId: 6}), ctx)).toMatchObject({from: {listId: 5}, to: {listId: 6}});
    const updated = buildPayload(event({type: 'card.updated', changes: ['description', 'labels']}), ctx);
    expect(updated).toMatchObject({changes: ['description', 'labels'], descriptionChanged: true});
    expect(buildPayload(event({type: 'card.updated', changes: ['title']}), ctx).descriptionChanged).toBe(false);
    expect(buildPayload(event({type: 'comment.created', commentId: 77}), ctx).comment).toEqual({id: 77});
  });

  it('never carries an email, a description, a comment text or a token, even when the context has them', () => {
    const sneaky = {
      ...ctx,
      actor: {id: 4, name: 'Maria', email: 'maria@example.com', passwordHash: 'x'} as unknown as PayloadContext['actor'],
      card: {...ctx.card!, descriptionMd: 'SECRET DESCRIPTION', bodyMd: 'secret comment'} as unknown as PayloadContext['card'],
      workspace: {id: 1, name: 'Acme', shareToken: 'tok'} as unknown as PayloadContext['workspace'],
    };
    for (const type of [...WEBHOOK_EVENT_TYPES, TEST_EVENT] as WebhookEvent['type'][]) {
      const text = JSON.stringify(buildPayload(event({type, changes: ['description'], commentId: 5}), sneaky));
      expect(text).not.toMatch(/@|SECRET|secret comment|passwordHash|tok"|descriptionMd|bodyMd/);
    }
  });

  it('a test event has no board or card', () => {
    const body = buildPayload(event({type: TEST_EVENT, boardId: 0, cardId: 0}), {...ctx, board: null, card: null});
    expect(body).toMatchObject({type: 'webhook.test', board: null, card: null, test: true});
  });
});

describe('webhook signing', () => {
  it('derives the secret from the site secret, the endpoint and its salt (known answer)', async () => {
    const secret = await endpointSecret('test-site-secret', 7, 'salt-abc');
    expect(secret).toBe('whsec_4f3dbabde037d9df08ac355576a91ccb01ca837d35624604624ec986c7baa2c3');
    expect(secret).toBe('whsec_' + createHmac('sha256', 'test-site-secret').update('webhook:v1:7:salt-abc').digest('hex'));
    expect(await endpointSecret('test-site-secret', 7, 'salt-abd')).not.toBe(secret); // rotate = new salt
    expect(await endpointSecret('test-site-secret', 8, 'salt-abc')).not.toBe(secret);
    await expect(endpointSecret('', 7, 'salt')).rejects.toThrow();
    await expect(endpointSecret(null, 7, 'salt')).rejects.toThrow();
  });

  it('signs timestamp + "." + body (known answer), and a receiver can check it', async () => {
    const secret = 'whsec_4f3dbabde037d9df08ac355576a91ccb01ca837d35624604624ec986c7baa2c3';
    const body = JSON.stringify({id: 'evt_x'});
    expect(await signatureOf(secret, 1767000000, body)).toBe('v1=c758a1f5b5be5d650658fdb304306a821d10a973b90c7191d5823c26b40c7e86');
    const headers = await signedHeaders(secret, 'evt_x', body, 1767000000_500);
    expect(headers[HEADER_ID]).toBe('evt_x');
    expect(headers[HEADER_TIMESTAMP]).toBe('1767000000');
    // What the spec tells a receiver to do, with Node's crypto.
    const expected = 'v1=' + createHmac('sha256', secret).update(`${headers[HEADER_TIMESTAMP]}.${body}`).digest('hex');
    expect(headers[HEADER_SIGNATURE]).toBe(expected);
    expect(headers['content-type']).toBe('application/json');
    expect(await signatureOf(secret, 1767000000, body + ' ')).not.toBe(expected);
  });
});

describe('webhook delivery rules', () => {
  const res = (status: number) => ({kind: 'response' as const, status, durationMs: 5});
  it('2xx delivered; 429, 5xx, timeout and network errors retried; 3xx and other 4xx failed at once', () => {
    expect(judge(res(200), 1).outcome).toBe('delivered');
    expect(judge(res(204), 1).outcome).toBe('delivered');
    expect(judge(res(301), 1)).toMatchObject({outcome: 'failed', error: 'redirect', statusCode: 301});
    expect(judge(res(0), 1)).toMatchObject({outcome: 'failed', error: 'redirect'});
    expect(judge(res(400), 1)).toMatchObject({outcome: 'failed', error: 'rejected'});
    expect(judge(res(410), 1).outcome).toBe('failed');
    expect(judge(res(429), 1)).toMatchObject({outcome: 'retry', error: 'rate_limited'});
    expect(judge(res(500), 1)).toMatchObject({outcome: 'retry', error: 'server_error'});
    expect(judge(res(503), 2).outcome).toBe('retry');
    expect(judge({kind: 'error', error: 'timeout', durationMs: 10_000}, 1)).toMatchObject({outcome: 'retry', error: 'timeout'});
    expect(judge({kind: 'error', error: 'network', durationMs: 3}, 1).outcome).toBe('retry');
    expect(judge({kind: 'blocked', durationMs: 0}, 1)).toMatchObject({outcome: 'failed', error: 'blocked_url'});
  });

  it(`stops after ${MAX_ATTEMPTS} tries, about a day in all`, () => {
    expect(judge(res(500), MAX_ATTEMPTS - 1).outcome).toBe('retry');
    expect(judge(res(500), MAX_ATTEMPTS).outcome).toBe('failed');
    expect(judge({kind: 'error', error: 'timeout', durationMs: 1}, MAX_ATTEMPTS).outcome).toBe('failed');
    expect(BACKOFF_MINUTES).toHaveLength(MAX_ATTEMPTS - 1);
    const total = BACKOFF_MINUTES.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(20 * 60);
    expect(total).toBeLessThanOrEqual(26 * 60);
    expect(nextAttemptAt(1, 0).getTime()).toBe(2 * 60_000);
    expect(nextAttemptAt(5, 0).getTime()).toBe(1080 * 60_000);
    expect(nextAttemptAt(99, 0).getTime()).toBe(1080 * 60_000);
    // Never sooner than two minutes: a job planned for a retry is never sent early (deliver.ts armDrain).
    expect(Math.min(...BACKOFF_MINUTES)).toBeGreaterThanOrEqual(2);
  });

  it(`counts failures in a row (a delivery resets), and turns off at ${DISABLE_AFTER}`, () => {
    expect(failuresAfter(3, ['failed', 'failed'])).toBe(5);
    expect(failuresAfter(3, ['failed', 'delivered', 'failed'])).toBe(1);
    expect(failuresAfter(19, ['delivered'])).toBe(0);
    expect(shouldDisable(failuresAfter(19, ['failed']))).toBe(true);
    expect(shouldDisable(19)).toBe(false);
  });
});
