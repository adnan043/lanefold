import {describe, expect, it, vi} from 'vitest';

import {INVITER_MAX_PER_DAY, inviteEmailCapped, inviterDailyLimit, NEW_ACCOUNT_MAX_PER_DAY, recipientCapReached} from '../src/server/invite-caps';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const dbWith = (toRecipient: {emailAttempts: number}[], mine: number) => {
  const findMany = vi.fn(async (args: any) => (args.where.emailHash ? toRecipient : Array.from({length: mine}, (_, id) => ({id}))));
  return {db: {workspaceInvite: {findMany}} as any, findMany};
};

describe('PRIV-3: invite email caps', () => {
  it('per recipient: 3 sends in 7 days across all workspaces, resends counted', () => {
    expect(recipientCapReached([])).toBe(false);
    expect(recipientCapReached([{emailAttempts: 1}, {emailAttempts: 1}])).toBe(false);
    expect(recipientCapReached([{emailAttempts: 1}, {emailAttempts: 1}, {emailAttempts: 1}])).toBe(true);
    expect(recipientCapReached([{emailAttempts: 3}])).toBe(true);
  });
  it('per inviter: 50 a day, 10 while the account is younger than a day', () => {
    expect(inviterDailyLimit(new Date(NOW - 3600_000), NOW)).toBe(NEW_ACCOUNT_MAX_PER_DAY);
    expect(inviterDailyLimit(new Date(NOW - 3 * 86_400_000), NOW)).toBe(INVITER_MAX_PER_DAY);
    expect(inviterDailyLimit(null, NOW)).toBe(INVITER_MAX_PER_DAY);
  });
  it('the 4th email to one address in a week is refused, whoever sends it; bounded reads by hash and window', async () => {
    const {db, findMany} = dbWith([{emailAttempts: 1}, {emailAttempts: 1}, {emailAttempts: 1}], 0);
    expect(await inviteEmailCapped(db, {emailHashes: ['h1', 'h2', 'h1'], inviterId: 9, inviterCreatedAt: null, now: NOW})).toBe('recipient');
    const byHash = findMany.mock.calls.map(c => c[0]).find((a: any) => a.where.emailHash)!;
    expect(byHash.where.emailHash.in).toEqual(['h1', 'h2']);
    expect(byHash.where.emailQueuedAt.gt.getTime()).toBe(NOW - 7 * 86_400_000);
    expect(byHash.take).toBe(3);
  });
  it('the daily inviter cap, and a free pass under both', async () => {
    expect(await inviteEmailCapped(dbWith([], 50).db, {emailHashes: ['h'], inviterId: 9, inviterCreatedAt: null, now: NOW})).toBe('inviter_daily');
    expect(await inviteEmailCapped(dbWith([], 10).db, {emailHashes: ['h'], inviterId: 9, inviterCreatedAt: new Date(NOW - 60_000), now: NOW})).toBe('inviter_daily');
    expect(await inviteEmailCapped(dbWith([{emailAttempts: 1}], 3).db, {emailHashes: ['h'], inviterId: 9, inviterCreatedAt: null, now: NOW})).toBeNull();
  });
});
