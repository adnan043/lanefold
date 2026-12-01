import {afterEach, describe, expect, it, vi} from 'vitest';

const cfg = vi.hoisted(() => ({jwtSecret: 's'.repeat(40) as string | null, siteUrl: 'https://lane.test/' as string | null, ownerSecret: (n: string) => (n === 'RESEND_API_KEY' ? 're_k' : n === 'MAIL_FROM' ? 'L <n@lane.test>' : null)}));
vi.mock('../src/platform/config', () => ({config: cfg}));

import {digestMailer, renderDigestEmail} from '../src/server/jobs/morning-digest';
import {renderNotificationEmail} from '../src/server/jobs/notification-email';
import {safeHeaders, sendMail, type MailResult} from '../src/server/mail/send';
import {readUnsubscribeToken, unsubscribeFor, unsubscribeToken} from '../src/server/mail/unsubscribe';

afterEach(() => vi.unstubAllGlobals());

describe('PRIV-2: one-click unsubscribe tokens', () => {
  it('round-trips, is purpose- and kind-scoped, and refuses forgeries', async () => {
    const t = (await unsubscribeToken(42, 'notifications'))!;
    expect(await readUnsubscribeToken(t)).toEqual({userId: 42, kind: 'notifications'});
    const d = (await unsubscribeToken(42, 'digest'))!;
    expect(await readUnsubscribeToken(d)).toEqual({userId: 42, kind: 'digest'});
    // swap the kind or the user id: the signature no longer matches
    expect(await readUnsubscribeToken(`d${t.slice(1)}`)).toBeNull();
    expect(await readUnsubscribeToken(t.replace('n42.', 'n43.'))).toBeNull();
    expect(await readUnsubscribeToken(await unsubscribeToken(42, 'notifications', 'another-secret-xxxxxxxxxxxxxxxxxxxx'))).toBeNull();
    for (const bad of ['', 'n42', 'x42.' + 'A'.repeat(43), 'n0.' + 'A'.repeat(43), 'n42.' + 'A'.repeat(500), 42, null]) expect(await readUnsubscribeToken(bad)).toBeNull();
  });
  it('gives a body link and the RFC 8058 headers', async () => {
    const u = (await unsubscribeFor('https://lane.test/', 7, 'digest'))!;
    expect(u.page).toMatch(/^https:\/\/lane\.test\/account\/unsubscribe\/\?t=d7\./);
    expect(u.headers['List-Unsubscribe']).toMatch(/^<https:\/\/lane\.test\/site-api\/email\/unsubscribe\?t=d7\.[A-Za-z0-9_-]{43}>$/);
    expect(u.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  });
});

describe('PRIV-2: sendMail carries the headers', () => {
  it('passes allowed headers to the provider and refuses unsafe ones', async () => {
    const bodies: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => (bodies.push(JSON.parse(String(init.body))), new Response('{"id":"m1"}', {status: 200}))));
    const creds = {apiKey: 'k', from: 'f'};
    const headers = {'List-Unsubscribe': '<https://lane.test/x>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'};
    expect((await sendMail({to: 'a@b.co', subject: 's', text: 't', headers}, creds)).kind).toBe('sent');
    expect(bodies[0].headers).toEqual(headers);
    expect((await sendMail({to: 'a@b.co', subject: 's', text: 't', headers: {'List-Unsubscribe': 'x\r\nBcc: e@e.co'}}, creds)).kind).toBe('failed');
    expect((await sendMail({to: 'a@b.co', subject: 's', text: 't', headers: {Bcc: 'e@e.co'}}, creds)).kind).toBe('failed');
    expect(bodies).toHaveLength(1);
    expect(safeHeaders(undefined)).toEqual({});
  });
});

describe('PRIV-2 / PRIV-7: email bodies', () => {
  it('notification email: unsubscribe link and privacy link in both parts', () => {
    const m = renderNotificationEmail({mentions: 1, assigned: 0}, 'https://lane.test/app/', 'en', 'https://lane.test/account/unsubscribe/?t=n1.x');
    for (const part of [m.text, m.html]) {
      expect(part).toContain('https://lane.test/account/unsubscribe/?t=n1.x');
      expect(part).toContain('https://lane.test/privacy/');
    }
  });
  it('digest email is localised and links settings, unsubscribe and privacy', () => {
    const fr = renderDigestEmail({due: 2, overdue: 0, mentions: 1}, 'https://lane.test/app/my-day', 'fr', 'https://lane.test/account/unsubscribe/?t=d1.x');
    expect(fr.subject).toMatch(/^Votre matinée Lanefold/);
    expect(fr.html).toContain('lang="fr"');
    for (const part of [fr.text, fr.html]) {
      expect(part).toContain('https://lane.test/app/settings/notifications');
      expect(part).toContain('https://lane.test/account/unsubscribe/?t=d1.x');
      expect(part).toContain('https://lane.test/privacy/');
    }
    expect(renderDigestEmail({due: 1, overdue: 0, mentions: 0}, 'https://lane.test/app/my-day', 'xx').subject).toBe('Your Lanefold morning: 1 card due today');
  });
});

describe('OPS-6: digest emails are retried, not dropped', () => {
  const made = [{user_id: 5, due: 1, overdue: 0, mentions: 0, day: '2026-11-04'}];
  // The recipients read; each send's claim on the digest row (OPS-6) answers one row; no suppressed address.
  const db = {
    $queryRaw: vi.fn(async (sql: TemplateStringsArray) => (sql.join('').includes('UPDATE digests') ? [{at: new Date(0)}] : [{id: 5, email: 'p@lane.test', locale: 'de'}])),
    $executeRaw: vi.fn(async () => 1),
    emailSuppression: {findMany: vi.fn(async () => [])},
  } as any;

  it('a 429 then a success sends once, with the headers and the same idempotency key', async () => {
    const results: MailResult[] = [{kind: 'retry', status: 429}, {kind: 'sent', id: 'x'}];
    const send = vi.fn(async () => results.shift()!);
    const sleep = vi.fn(async () => {});
    const out = await digestMailer(db, {send, sleep}, 0, () => 0)(made);
    expect(out).toEqual({sent: 1, unsent: 0});
    expect(send).toHaveBeenCalledTimes(2);
    const [first, second] = send.mock.calls.map(c => (c as any[])[0]);
    expect(first.idempotencyKey).toBe('digest-5-2026-11-04');
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(first.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(first.subject).toMatch(/Lanefold-Morgen/);
    expect(sleep).toHaveBeenCalledWith(1000);
  });
  it('gives up after the bounded retries, and starts no send past the deadline', async () => {
    const send = vi.fn(async (): Promise<MailResult> => ({kind: 'retry', status: 503}));
    const out = await digestMailer(db, {send, sleep: async () => {}}, 0, () => 0)(made);
    expect(out).toEqual({sent: 0, unsent: 1});
    expect(send).toHaveBeenCalledTimes(3);
    const late = vi.fn(async (): Promise<MailResult> => ({kind: 'sent', id: null}));
    expect(await digestMailer(db, {send: late}, 0, () => 50_000)(made)).toEqual({sent: 0, unsent: 1});
    expect(late).not.toHaveBeenCalled();
  });
  it('a 4xx is not retried', async () => {
    const send = vi.fn(async (): Promise<MailResult> => ({kind: 'failed', status: 422}));
    expect(await digestMailer(db, {send, sleep: async () => {}}, 0, () => 0)(made)).toEqual({sent: 0, unsent: 1});
    expect(send).toHaveBeenCalledTimes(1);
  });
});
