import {beforeEach, describe, expect, it, vi} from 'vitest';

const cfg = vi.hoisted(() => ({
  jwtSecret: 'u'.repeat(40) as string | null,
  siteUrl: 'https://lane.test/' as string | null,
  webhookSecret: null as string | null,
  ownerSecret(name: string) {
    return name === 'RESEND_WEBHOOK_SECRET' ? this.webhookSecret : null;
  },
}));
vi.mock('../src/platform/config', () => ({config: cfg}));
vi.mock('../src/server/mail/send', () => ({mailCredentials: () => ({apiKey: 'k', from: 'f'}), sendMail: vi.fn(), mailConfigured: () => true}));

import {runAccessApprovedEmail} from '../src/server/jobs/access-request-email';
import {EMAIL_LINK_TOKEN_MAX, linkCheckOutcome, linkTokenUsable} from '../src/lib/unsubscribe-link';
import {SUPPRESSION_TOKEN_MAX, suppressionLinkFor} from '../src/server/email-suppression';
import {UNSUBSCRIBE_TOKEN_MAX, unsubscribeFor} from '../src/server/mail/unsubscribe';
import {recipientsOf, resendWebhookRoutes} from '../src/server/routes/resend-webhook';

const tokenOf = (page: string) => new URL(page).searchParams.get('t');

beforeEach(() => {
  cfg.jwtSecret = 'u'.repeat(40);
  cfg.webhookSecret = null;
});

describe('SEC-1: the unsubscribe page accepts every token an email carries', () => {
  it('one shared limit, at least as long as each server-side token limit', () => {
    expect(EMAIL_LINK_TOKEN_MAX).toBeGreaterThanOrEqual(UNSUBSCRIBE_TOKEN_MAX);
    expect(EMAIL_LINK_TOKEN_MAX).toBeGreaterThanOrEqual(SUPPRESSION_TOKEN_MAX);
  });

  it('the invite email\'s "Don\'t email me again" token (~109 characters) passes the page\'s check', async () => {
    const link = (await suppressionLinkFor('https://lane.test/', 'Zed@Example.test'))!;
    const t = tokenOf(link.page)!;
    expect(t.length).toBeGreaterThan(60); // the old page limit refused it
    expect(linkTokenUsable(t)).toBe(true);
  });

  it('the notification and digest tokens pass too; empty, missing or oversized do not', async () => {
    for (const kind of ['notifications', 'digest'] as const) expect(linkTokenUsable(tokenOf((await unsubscribeFor('https://lane.test/', 2_147_483_647, kind))!.page))).toBe(true);
    expect(linkTokenUsable('')).toBe(false);
    expect(linkTokenUsable(null)).toBe(false);
    expect(linkTokenUsable('x'.repeat(EMAIL_LINK_TOKEN_MAX + 1))).toBe(false);
  });
});

describe('FE-6: only a 404 makes the link "not valid"', () => {
  const kinds = ['notifications', 'digest', 'all'];
  it('404 is invalid; 5xx, other errors, no answer or an odd body ask to try again', () => {
    expect(linkCheckOutcome(404, {error: 'not_found'}, kinds)).toEqual({state: 'invalid'});
    for (const status of [500, 502, 503, 429, null]) expect(linkCheckOutcome(status, null, kinds)).toEqual({state: 'retry'});
    expect(linkCheckOutcome(200, {kind: 'weird'}, kinds)).toEqual({state: 'retry'});
  });
  it('200 says which email and whether it is still on', () => {
    expect(linkCheckOutcome(200, {kind: 'all', subscribed: true}, kinds)).toEqual({state: 'ok', kind: 'all', subscribed: true});
    expect(linkCheckOutcome(200, {kind: 'digest', subscribed: false}, kinds)).toEqual({state: 'ok', kind: 'digest', subscribed: false});
  });
});

describe('PRIV-5: only permanent bounces suppress', () => {
  const event = (bounce: unknown) => ({type: 'email.bounced', data: {to: ['a@example.com'], ...(bounce === undefined ? {} : {bounce})}});
  it('Permanent and a bounce without a type are handled', () => {
    expect(recipientsOf(event({type: 'Permanent', subType: 'General'}))).toEqual({type: 'email.bounced', to: ['a@example.com']});
    expect(recipientsOf(event(undefined))).toEqual({type: 'email.bounced', to: ['a@example.com']});
    expect(recipientsOf(event({message: 'no type'}))).toEqual({type: 'email.bounced', to: ['a@example.com']});
  });
  it('Transient and Undetermined (and nonsense types) are ignored', () => {
    expect(recipientsOf(event({type: 'Transient', subType: 'MailboxFull'}))).toBeNull();
    expect(recipientsOf(event({type: 'Undetermined'}))).toBeNull();
    expect(recipientsOf(event({type: 42}))).toBeNull();
  });
  it('a complaint is still handled', () => {
    expect(recipientsOf({type: 'email.complained', data: {to: ['b@example.com']}})).toEqual({type: 'email.complained', to: ['b@example.com']});
  });
});

describe('API-2: the webhook refuses a big chunked body without reading all of it', () => {
  it('1 MB with no Content-Length: 413, and only the first chunks are pulled', async () => {
    cfg.webhookSecret = `whsec_${btoa('k'.repeat(32))}`;
    const chunk = new Uint8Array(16 * 1024).fill(97);
    const total = 64; // 64 x 16 KB = 1 MB
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= total) return controller.close();
        pulled++;
        controller.enqueue(chunk);
      },
    });
    const req = new Request('https://lane.test/email/resend-webhook', {method: 'POST', body, duplex: 'half'} as RequestInit);
    expect(req.headers.get('content-length')).toBeNull();
    const res = await resendWebhookRoutes.request(req);
    expect(res.status).toBe(413);
    expect(pulled).toBeLessThan(10);
  });
  it('a declared Content-Length over the limit is 413 at once; no secret is 404 before the body', async () => {
    cfg.webhookSecret = `whsec_${btoa('k'.repeat(32))}`;
    const big = await resendWebhookRoutes.request('https://lane.test/email/resend-webhook', {method: 'POST', body: 'x'.repeat(70 * 1024)});
    expect(big.status).toBe(413);
    cfg.webhookSecret = null;
    expect((await resendWebhookRoutes.request('https://lane.test/email/resend-webhook', {method: 'POST', body: 'x'.repeat(70 * 1024)})).status).toBe(404);
  });
});

describe('REQ-4: the access-approved email checks the suppression list', () => {
  const fakeDb = (suppressed: boolean) =>
    ({
      $queryRaw: vi.fn(async () => [{email: 'p@lane.test', locale: null, board: 'Launch', approver: 'Ann', boardId: 4, decidedAt: new Date(0)}]),
      $executeRaw: vi.fn(async () => 0),
      emailSuppression: {findMany: vi.fn(async () => (suppressed ? [{emailHash: 'h', reason: 'unsubscribed'}] : []))},
    }) as never;

  it('a suppressed address is not mailed (and not retried)', async () => {
    const send = vi.fn(async () => ({kind: 'sent', id: null}) as const);
    await runAccessApprovedEmail(fakeDb(true), {r: 9}, {send});
    expect(send).not.toHaveBeenCalled();
  });
  it('anyone else is mailed once', async () => {
    const send = vi.fn(async () => ({kind: 'sent', id: null}) as const);
    await runAccessApprovedEmail(fakeDb(false), {r: 9}, {send});
    expect(send).toHaveBeenCalledTimes(1);
  });
});
