import {beforeEach, describe, expect, it, vi} from 'vitest';

const m = vi.hoisted(() => ({grace: vi.fn(async () => 0), forget: vi.fn(), audit: vi.fn(async () => {}), notices: vi.fn(async () => ({started: 1, ending: 0}))}));
vi.mock('../src/server/entitlements', () => ({startGraceForWorkspaces: m.grace, forgetEntitlements: m.forget}));
vi.mock('../src/server/grace-notices', () => ({sweepGraceNotices: m.notices}));
vi.mock('../src/platform/auth', () => ({audit: m.audit}));

import {PAGE_SIZE} from '../src/server/jobs/logic';
import {drainPurges, sweepEndedMemberships, sweepGrace} from '../src/server/jobs/sweeps';

beforeEach(() => Object.values(m).forEach(f => f.mockClear()));

describe('sweepEndedMemberships', () => {
  // Per page: the SELECT answer, then the batch UPDATE ... RETURNING answer (rows actually moved).
  const mk = (free: unknown, pages: {id: number; plan: string}[][], moved?: ({id: number; from_plan: string; to_plan: string}[] | null)[]) => {
    const q = vi.fn();
    pages.forEach((p, i) => {
      q.mockResolvedValueOnce(p);
      if (p.length) q.mockResolvedValueOnce(moved?.[i] ?? p.map(r => ({id: r.id, from_plan: r.plan, to_plan: 'free'})));
    });
    const createMany = vi.fn(async () => ({count: 0}));
    return {planLimit: {findUnique: vi.fn(async () => free)}, $queryRaw: q, auditEvent: {createMany}, createMany};
  };

  it('does nothing when the free plan row is missing', async () => {
    const db = mk(null, []);
    expect(await sweepEndedMemberships(db as never)).toEqual({moved: 0});
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it('downgrades a page in one statement, starts grace in one batch, audits in one insert, clears the cache', async () => {
    const db = mk({maxMembers: 3}, [[{id: 9, plan: 'pro'}, {id: 10, plan: 'team'}]]);
    expect(await sweepEndedMemberships(db as never)).toEqual({moved: 2});
    expect(db.$queryRaw).toHaveBeenCalledTimes(2);
    expect(m.grace).toHaveBeenCalledTimes(1);
    expect(m.grace).toHaveBeenCalledWith(db, [9, 10], {restartExpired: true});
    expect(m.forget).toHaveBeenCalledWith(db, 9);
    expect(m.forget).toHaveBeenCalledWith(db, 10);
    expect(db.createMany).toHaveBeenCalledTimes(1);
    const data = (db.createMany.mock.calls as unknown[][])[0]![0] as {data: unknown[]};
    expect(data.data[0]).toMatchObject({actorUserId: null, action: 'workspace.plan_changed', targetType: 'workspace', targetId: '9', meta: {from: 'pro', to: 'free', by: 'sweep'}});
  });

  it('skips workspaces someone else already changed (not returned): no grace, no audit', async () => {
    const db = mk({maxMembers: 3}, [[{id: 9, plan: 'pro'}]], [[]]);
    expect(await sweepEndedMemberships(db as never)).toEqual({moved: 0});
    expect(m.grace).not.toHaveBeenCalled();
    expect(db.createMany).not.toHaveBeenCalled();
  });

  it('pages on until a short page', async () => {
    const full = Array.from({length: PAGE_SIZE}, (_, i) => ({id: i + 1, plan: 'pro'}));
    const db = mk({maxMembers: 3}, [full, [{id: PAGE_SIZE + 1, plan: 'pro'}]]);
    expect((await sweepEndedMemberships(db as never)).moved).toBe(PAGE_SIZE + 1);
    expect(db.$queryRaw).toHaveBeenCalledTimes(4);
  });
});

describe('drainPurges (DATA-3)', () => {
  const purge = (rows: number, size = 500) => {
    let left = rows;
    return {size, step: vi.fn(async () => {
      const n = Math.min(size, left);
      left -= n;
      return n;
    })};
  };

  it('keeps deleting past the old fixed 20 batches until a batch comes back short', async () => {
    const big = purge(50_000);
    const small = purge(10);
    expect(await drainPurges([big, small], Date.now() + 60_000)).toEqual([50_000, 10]);
    expect(big.step).toHaveBeenCalledTimes(101); // 100 full batches, then an empty one
    expect(small.step).toHaveBeenCalledTimes(1);
  });

  it('takes the tables in turn, so one backlog never starves another, and stops at the deadline', async () => {
    const a = purge(100_000);
    const b = purge(100_000);
    let t = 0;
    const out = await drainPurges([a, b], 10, () => t++);
    expect(out[0]! > 0 && out[1]! > 0).toBe(true);
    expect(Math.abs(a.step.mock.calls.length - b.step.mock.calls.length)).toBeLessThanOrEqual(1);
    expect(out[0]! + out[1]!).toBeLessThan(200_000);
  });

  it('does nothing when the budget is already spent', async () => {
    const a = purge(10);
    expect(await drainPurges([a], 0, () => 1)).toEqual([0]);
    expect(a.step).not.toHaveBeenCalled();
  });
});

describe('sweepGrace', () => {
  it('re-evaluates a page of flagged workspaces in one batch and stops on a short page', async () => {
    const db = {$queryRaw: vi.fn().mockResolvedValueOnce([{id: 1}, {id: 2}])};
    expect(await sweepGrace(db as never)).toEqual({checked: 2, started: 1, ending: 0});
    expect(m.grace).toHaveBeenCalledTimes(1);
    // REQ-3: the notices owed (and the 3-day reminders) go out after the clocks are re-evaluated.
    expect(m.notices).toHaveBeenCalledWith(db);
    expect(m.grace).toHaveBeenCalledWith(db, [1, 2]);
    expect(m.forget).toHaveBeenCalledTimes(2);
  });
  it('is a no-op when nothing needs it', async () => {
    const db = {$queryRaw: vi.fn().mockResolvedValueOnce([])};
    expect(await sweepGrace(db as never)).toEqual({checked: 0, started: 1, ending: 0});
    expect(m.grace).not.toHaveBeenCalled();
  });
});
