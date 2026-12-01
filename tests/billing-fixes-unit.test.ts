import {describe, expect, it} from 'vitest';

import {computeEntitlements} from '../src/server/entitlements';
import {canLowerOwnRole} from '../src/server/routes/members';
import {readWithStatus} from '../src/server/backend';

/** Pure parts of the billing fixes (REQ-7, REQ-8, CODE-2). */
describe('billing fixes (unit)', () => {
  it('REQ-7: canLowerOwnRole allows a step down only', () => {
    expect(canLowerOwnRole('admin', 'member')).toBe(true);
    expect(canLowerOwnRole('owner', 'admin')).toBe(true);
    expect(canLowerOwnRole('member', 'viewer')).toBe(true);
    expect(canLowerOwnRole('member', 'admin')).toBe(false);
    expect(canLowerOwnRole('admin', 'admin')).toBe(false);
    expect(canLowerOwnRole('admin', 'owner')).toBe(false);
  });

  it('REQ-8: with nothing to buy an over-limit workspace is never read-only and shows no upgrade', () => {
    const base = {
      limits: {plan: 'free', maxMembers: 10, maxBoards: 10, maxFileBytes: 1, flowRunsPerMonth: 0, auditLog: false},
      workspace: {id: 1, plan: 'free', memberCount: 11, graceUntil: new Date(Date.now() - 1000)},
      mode: 'PAID' as const,
    };
    const locked = computeEntitlements(base);
    expect(locked.readOnly).toBe(true);
    expect(locked.upgradeAvailable).toBe(true);
    const open = computeEntitlements({...base, upgradable: false});
    expect(open.overLimit).toBe(true);
    expect(open.readOnly).toBe(false);
    expect(open.inGrace).toBe(false);
    expect(open.graceUntil).toBeNull();
    expect(open.upgradeAvailable).toBe(false);
    expect(computeEntitlements({...base, mode: 'FREE_FOR_ALL'}).upgradeAvailable).toBe(false);
  });

  it('CODE-2: readWithStatus keeps the status (404 vs 429/5xx vs a failed call)', async () => {
    const answer = (status: number, body = '{}') => Promise.resolve(new Response(body, {status}));
    expect(await readWithStatus(answer(200, '{"a":1}'))).toEqual({data: {a: 1}, status: 200});
    expect(await readWithStatus(answer(404))).toEqual({data: null, status: 404});
    expect(await readWithStatus(answer(429))).toEqual({data: null, status: 429});
    expect(await readWithStatus(answer(503))).toEqual({data: null, status: 503});
    expect(await readWithStatus(Promise.reject(new Error('down')))).toEqual({data: null, status: 0});
  });
});
