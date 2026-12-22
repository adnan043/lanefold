import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const cfg = vi.hoisted(() => ({siteUrl: 'https://lane.test' as string | null}));
vi.mock('../src/platform/config', () => ({config: cfg}));

import type {EmailProblem} from '../src/platform/email';
import {deliver, EmailHealth, outcomeOf, OWNER_PROBLEMS} from '../src/server/mail/deliver';
import {mailtoHref} from '../src/app/members/invite-text';
import {fakeSend, refused} from './support/platform-email';

const MAIL = {to: 'ann@example.com', subject: 'Hi', text: 'Hello', html: '<p>Hello</p>', idempotencyKey: 'notif-7-11', tag: 'notification'};

beforeEach(() => {
  cfg.siteUrl = 'https://lane.test';
});
afterEach(() => vi.restoreAllMocks());

describe('outcomeOf: what a job does with each platform answer', () => {
  const cases: Array<[EmailProblem, string, string | undefined]> = [
    ['try_later', 'retry', undefined],
    ['daily_limit', 'stop', undefined],
    ['not_set_up', 'stop', 'not_set_up'],
    ['no_emails', 'stop', 'no_emails'],
    ['domain_not_verified', 'stop', 'domain_not_verified'],
    ['paused', 'stop', 'paused'],
    ['trial_recipient', 'skip', 'trial_recipient'],
    ['invalid', 'failed', undefined],
    ['conflict', 'failed', undefined],
    ['not_found', 'failed', undefined],
    ['marketing_not_set_up', 'failed', undefined],
  ];
  it.each(cases)('%s → %s', (problem, outcome, owner) => {
    expect(outcomeOf(problem)).toEqual({outcome, problem, ...(owner ? {ownerProblem: owner} : {})});
  });
  it('every owner problem is one the overview can explain', () => {
    expect([...OWNER_PROBLEMS].sort()).toEqual(['domain_not_verified', 'no_emails', 'not_set_up', 'paused', 'trial_recipient']);
  });
});

describe('deliver', () => {
  it('sends one transactional email with our key and one tag, and nothing personal outside `to`', async () => {
    const {send, sent} = fakeSend();
    expect(await deliver(MAIL, send)).toEqual({outcome: 'sent'});
    expect(sent).toEqual([{to: 'ann@example.com', subject: 'Hi', text: 'Hello', html: '<p>Hello</p>', stream: 'transactional', tags: ['notification'], idempotencyKey: 'notif-7-11'}]);
  });
  it('maps a refusal', async () => {
    expect(await deliver(MAIL, fakeSend(() => refused('not_set_up')).send)).toMatchObject({outcome: 'stop', ownerProblem: 'not_set_up'});
  });
  it('never throws: a send that throws (no Site Key) is "not set up"', async () => {
    const send = vi.fn(async () => {
      throw new Error('SiteKeyMissing');
    });
    expect(await deliver(MAIL, send as never)).toEqual({outcome: 'stop', ownerProblem: 'not_set_up', problem: 'not_set_up'});
  });
  it('without the site address nothing is sent', async () => {
    cfg.siteUrl = null;
    const {send, sent} = fakeSend();
    expect((await deliver(MAIL, send)).outcome).toBe('stop');
    expect(sent).toHaveLength(0);
  });
});

describe('EmailHealth: at most one statement per run', () => {
  const db = () => ({$executeRaw: vi.fn(async (..._args: unknown[]) => 1)});
  type Db = Parameters<EmailHealth['flush']>[0];
  const sqlOf = (d: ReturnType<typeof db>) => (d.$executeRaw.mock.calls[0] as unknown as [TemplateStringsArray])[0].join('?');
  it('nothing seen: nothing written', async () => {
    const d = db();
    await new EmailHealth().flush(d as unknown as Db);
    expect(d.$executeRaw).not.toHaveBeenCalled();
  });
  it('a send that went clears an open notice, only when one is open', async () => {
    const d = db();
    const h = new EmailHealth();
    h.see({outcome: 'sent'});
    await h.flush(d as unknown as Db);
    expect(d.$executeRaw).toHaveBeenCalledTimes(1);
    expect(sqlOf(d)).toMatch(/email_problem = NULL[\s\S]*email_problem IS NOT NULL/);
  });
  it('a problem wins over sends in the same run, and is written only when it changed', async () => {
    const d = db();
    const h = new EmailHealth();
    h.see({outcome: 'sent'});
    h.see({outcome: 'skip', ownerProblem: 'trial_recipient', problem: 'trial_recipient'});
    await h.flush(d as unknown as Db);
    expect(d.$executeRaw).toHaveBeenCalledTimes(1);
    expect(sqlOf(d)).toMatch(/SET email_problem = \?[\s\S]*IS DISTINCT FROM/);
    expect(d.$executeRaw.mock.calls[0]).toContain('trial_recipient');
  });
  it("today's limit is not the owner's to fix: no notice", async () => {
    const d = db();
    const h = new EmailHealth();
    h.see(outcomeOf('daily_limit'));
    await h.flush(d as unknown as Db);
    expect(d.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('mailtoHref: the invite for the inviter\'s own mail app', () => {
  const message = {subject: 'Ann invited you to Alpha', text: 'Join here:\nhttps://lane.test/app/join/iv_x\n\nThanks'};
  it('fills the address, subject and body, with CRLF line breaks', () => {
    const href = mailtoHref('maya@example.com', message);
    expect(href.startsWith('mailto:maya@example.com?subject=')).toBe(true);
    const url = new URL(href);
    expect(url.searchParams.get('subject')).toBe(message.subject);
    expect(url.searchParams.get('body')).toBe('Join here:\r\nhttps://lane.test/app/join/iv_x\r\n\r\nThanks');
  });
  it('no address: an empty To', () => {
    expect(mailtoHref('  ', message).startsWith('mailto:?subject=')).toBe(true);
  });
  it('an address cannot add a field (no smuggled bcc or second subject)', () => {
    const href = mailtoHref('a@b.co?bcc=evil@x.co&subject=pwned', message);
    expect(href.split('?')).toHaveLength(2);
    const url = new URL(href);
    expect(url.searchParams.get('bcc')).toBeNull();
    expect(url.searchParams.getAll('subject')).toEqual([message.subject]);
  });
  it('a subject or body with & or # stays inside its own field', () => {
    const url = new URL(mailtoHref('a@b.co', {subject: 'R&D #1', text: 'a&body=x#y'}));
    expect(url.searchParams.get('subject')).toBe('R&D #1');
    expect(url.searchParams.get('body')).toBe('a&body=x#y');
  });
});
