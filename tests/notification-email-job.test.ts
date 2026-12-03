import {beforeEach, describe, expect, it, vi} from 'vitest';

const cfg = vi.hoisted(() => ({jwtSecret: 'x'.repeat(40) as string | null, siteUrl: 'https://lane.test/' as string | null}));
vi.mock('../src/platform/config', () => ({config: cfg}));
const creds = vi.hoisted(() => ({value: {apiKey: 'k', from: 'f'} as {apiKey: string; from: string} | null}));
vi.mock('../src/server/mail/send', () => ({mailCredentials: () => creds.value, sendMail: vi.fn(), mailConfigured: () => !!creds.value}));

import {gapPassed, MAX_PER_RUN, renderNotificationEmail, runNotificationEmails} from '../src/server/jobs/notification-email';
import {MAIL_CONCURRENCY} from '../src/server/mail/pool';

const job = {attempt: 1, maxAttempts: 3};
const NOW = new Date('2026-11-04T12:00:00Z');

function makeDb(opts: {due?: any[]; tallies?: any[]; users?: any[]; claim?: number} = {}) {
  const queries: any[] = [];
  const $queryRaw = vi.fn(async (...args: any[]) => {
    queries.push(args);
    return queries.length === 1 ? (opts.due ?? []) : (opts.tallies ?? []);
  });
  const updateMany = vi.fn(async () => ({count: opts.claim ?? 1}));
  return {$queryRaw, user: {findMany: vi.fn(async () => opts.users ?? [])}, userProfile: {updateMany}, emailSuppression: {findMany: vi.fn(async () => [])}, updateMany};
}

beforeEach(() => {
  creds.value = {apiKey: 'k', from: 'f'};
  cfg.siteUrl = 'https://lane.test/';
});

describe('notification email rendering', () => {
  it('names counts only and links to the settings page, never a person or address', () => {
    const m = renderNotificationEmail({mentions: 2, assigned: 1}, 'https://lane.test/app/');
    expect(m.subject).toBe('You have 2 mentions and 1 new assignment on Lanefold');
    expect(m.text).toContain('https://lane.test/app/settings/notifications');
    expect(m.html).toContain('Switch them off');
    expect(m.text + m.html).not.toMatch(/@/);
  });

  it('uses the person language from their profile, English by default', () => {
    expect(renderNotificationEmail({mentions: 1, assigned: 0}, 'https://lane.test/app/', 'es').subject).toBe('Tienes 1 mención en Lanefold');
    expect(renderNotificationEmail({mentions: 1, assigned: 0}, 'https://lane.test/app/').subject).toBe('You have 1 mention on Lanefold');
  });
});

describe('gapPassed', () => {
  it('limits immediate to one an hour and digest to about a day; off never', () => {
    expect(gapPassed('immediate', new Date(NOW.getTime() - 30 * 60_000), NOW)).toBe(false);
    expect(gapPassed('immediate', new Date(NOW.getTime() - 61 * 60_000), NOW)).toBe(true);
    expect(gapPassed('digest', new Date(NOW.getTime() - 5 * 3600_000), NOW)).toBe(false);
    expect(gapPassed('digest', null, NOW)).toBe(true);
    expect(gapPassed('off', null, NOW)).toBe(false);
  });
});

describe('runNotificationEmails', () => {
  it('does nothing without mail credentials', async () => {
    creds.value = null;
    const db = makeDb();
    await runNotificationEmails(db as any, job, {send: vi.fn(), now: () => NOW});
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it('mails one email per due person, claims the cursor first, and sends no address in the idempotency key', async () => {
    const db = makeDb({
      due: [{user_id: 7, mode: 'immediate', cursor: 5n}],
      tallies: [{user_id: 7, kind: 'mentioned', c: 2, m: 9n}, {user_id: 7, kind: 'assigned', c: 1, m: 11n}],
      users: [{id: 7, email: 'ann@example.com'}],
    });
    const send = vi.fn(async () => ({kind: 'sent', id: null}) as const);
    await runNotificationEmails(db as any, job, {send, now: () => NOW});
    expect(send).toHaveBeenCalledTimes(1);
    const [msg] = send.mock.calls[0] as any[];
    expect(msg.to).toBe('ann@example.com');
    expect(msg.idempotencyKey).toBe('notif-7-11');
    expect(db.updateMany).toHaveBeenCalledWith({where: {userId: 7, emailNotifyMode: 'immediate', emailNotifyCursor: 5n}, data: {emailNotifyCursor: 11n, emailNotifiedAt: NOW}});
  });

  it('skips a person whose claim was lost (a repeat run or switched off)', async () => {
    const db = makeDb({due: [{user_id: 7, mode: 'digest', cursor: 0n}], tallies: [{user_id: 7, kind: 'mentioned', c: 1, m: 3n}], users: [{id: 7, email: 'a@b.co'}], claim: 0});
    const send = vi.fn();
    await runNotificationEmails(db as any, job, {send, now: () => NOW});
    expect(send).not.toHaveBeenCalled();
  });

  it('never mails a suspended or unverified person (not in the user lookup)', async () => {
    const db = makeDb({due: [{user_id: 7, mode: 'digest', cursor: 0n}], tallies: [{user_id: 7, kind: 'mentioned', c: 1, m: 3n}], users: []});
    const send = vi.fn();
    await runNotificationEmails(db as any, job, {send, now: () => NOW});
    expect(send).not.toHaveBeenCalled();
  });

  it('gives the claim back and throws on a retryable failure, but not on the last try', async () => {
    const before = new Date(NOW.getTime() - 2 * 3600_000);
    const mk = () => makeDb({due: [{user_id: 7, mode: 'immediate', cursor: 5n, notified_at: before}], tallies: [{user_id: 7, kind: 'assigned', c: 1, m: 8n}], users: [{id: 7, email: 'a@b.co'}]});
    const send = vi.fn(async () => ({kind: 'retry', status: 503}) as const);
    const db = mk();
    await expect(runNotificationEmails(db as any, job, {send, now: () => NOW})).rejects.toThrow();
    expect(db.updateMany).toHaveBeenLastCalledWith({where: {userId: 7, emailNotifyCursor: 8n}, data: {emailNotifyCursor: 5n, emailNotifiedAt: before}}); // the last mail's time, so the gap still holds
    const db2 = mk();
    await expect(runNotificationEmails(db2 as any, {attempt: 3, maxAttempts: 3}, {send, now: () => NOW})).resolves.toBeUndefined();
  });

  it('never logs an address or body when delivery is refused', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = makeDb({due: [{user_id: 7, mode: 'immediate', cursor: 0n}], tallies: [{user_id: 7, kind: 'assigned', c: 1, m: 8n}], users: [{id: 7, email: 'secret@example.com'}]});
    await runNotificationEmails(db as any, job, {send: vi.fn(async () => ({kind: 'failed', status: 422}) as const), now: () => NOW});
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret@example.com');
    warn.mockRestore();
  });
});

describe('runNotificationEmails throughput (OPS-4)', () => {
  /** A database that keeps each person's cursor, so claims behave like the real compare-and-set. */
  function statefulDb(people: number) {
    const profiles = new Map<number, {mode: string; cursor: bigint; notifiedAt: Date | null}>();
    for (let id = 1; id <= people; id++) profiles.set(id, {mode: 'immediate', cursor: 0n, notifiedAt: null});
    const newest = (id: number) => BigInt(id * 10);
    const $queryRaw = vi.fn(async (strings: TemplateStringsArray) => {
      const due = [...profiles].filter(([id, p]) => p.cursor < newest(id)).slice(0, MAX_PER_RUN);
      if (strings.join('').includes('GROUP BY')) return due.map(([id]) => ({user_id: id, kind: 'mentioned', c: 1, m: newest(id)}));
      return due.map(([id, p]) => ({user_id: id, mode: p.mode, cursor: p.cursor, notified_at: p.notifiedAt, locale: null}));
    });
    const updateMany = vi.fn(async ({where, data}: any) => {
      const p = profiles.get(where.userId);
      if (!p || p.cursor !== where.emailNotifyCursor || (where.emailNotifyMode && p.mode !== where.emailNotifyMode)) return {count: 0};
      p.cursor = data.emailNotifyCursor;
      p.notifiedAt = data.emailNotifiedAt;
      return {count: 1};
    });
    const findMany = vi.fn(async ({where}: any) => (where.id.in as number[]).map(id => ({id, email: `p${id}@example.com`})));
    return {$queryRaw, user: {findMany}, userProfile: {updateMany}, emailSuppression: {findMany: vi.fn(async () => [])}};
  }

  function countingSender() {
    let inFlight = 0;
    const seen = {max: 0, to: [] as string[]};
    const send = vi.fn(async (msg: any) => {
      inFlight++;
      seen.max = Math.max(seen.max, inFlight);
      await new Promise(resolve => setTimeout(resolve, 2));
      inFlight--;
      seen.to.push(msg.to);
      return {kind: 'sent', id: null} as const;
    });
    return {send, seen};
  }

  it('drains 500 queued people in one run, several sends at a time, and a retried run mails nobody twice', async () => {
    const db = statefulDb(500);
    const {send, seen} = countingSender();
    await runNotificationEmails(db as any, job, {send, now: () => NOW});
    expect(seen.to).toHaveLength(500);
    expect(new Set(seen.to).size).toBe(500);
    expect(seen.max).toBeGreaterThan(1);
    expect(seen.max).toBeLessThanOrEqual(MAIL_CONCURRENCY);
    // The same job tried again (or the next run): everything was claimed, nothing more goes out.
    await runNotificationEmails(db as any, {attempt: 2, maxAttempts: 3}, {send, now: () => NOW});
    expect(seen.to).toHaveLength(500);
  });

  it('two runs at once mail each person once', async () => {
    const db = statefulDb(300);
    const {send, seen} = countingSender();
    await Promise.all([runNotificationEmails(db as any, job, {send, now: () => NOW}), runNotificationEmails(db as any, job, {send, now: () => NOW})]);
    expect(seen.to).toHaveLength(300);
    expect(new Set(seen.to).size).toBe(300);
  });

  it('a 429 from the provider stops new sends this run; the rest stay unclaimed for the retry', async () => {
    const db = statefulDb(40);
    let calls = 0;
    const send = vi.fn(async () => (++calls === 1 ? ({kind: 'retry', status: 429} as const) : ({kind: 'sent', id: null} as const)));
    await expect(runNotificationEmails(db as any, job, {send, now: () => NOW})).rejects.toThrow();
    expect(send.mock.calls.length).toBeLessThanOrEqual(MAIL_CONCURRENCY);
    const ok = vi.fn(async () => ({kind: 'sent', id: null}) as const);
    await runNotificationEmails(db as any, {attempt: 2, maxAttempts: 3}, {send: ok, now: () => NOW});
    // Everyone mailed exactly once in the end (the 429'd person's claim was given back).
    expect(send.mock.calls.length - 1 + ok.mock.calls.length).toBe(40);
  });
});
