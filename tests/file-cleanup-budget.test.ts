import {describe, expect, it, vi} from 'vitest';

import {cleanupDeletedFiles, RUN_BUDGET_MS} from '../src/server/jobs/files';

type Row = {id: bigint; fileId: string; attempts: number};

/** An in-memory outbox like file-cleanup-job.test.ts: findMany honours `id > cursor` and `take`. */
function fakeDb(all: Row[]) {
  const db = {
    fileDeletion: {
      findMany: vi.fn(async (args: any) => all.filter(r => r.id > args.where.id.gt).slice(0, args.take)),
      updateMany: vi.fn(async () => ({count: 0})),
    },
    $executeRaw: vi.fn(async () => 0),
  };
  return db;
}
const rows = (n: number): Row[] => Array.from({length: n}, (_, i) => ({id: BigInt(i + 1), fileId: `file_${i + 1}`, attempts: 0}));

describe('file-cleanup time budget (OPS-11)', () => {
  it('stops starting calls once the budget is spent, so a slow files API never runs past 45 s', async () => {
    // A fake clock: every platform call "takes" 8 s (the call timeout), five at a time.
    let clock = 0;
    const remove = vi.fn(async () => {
      clock += 8_000 / 5;
      return {ok: true};
    });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const r = await cleanupDeletedFiles(fakeDb(rows(500)) as never, remove, {now: () => clock});
    info.mockRestore();
    expect(clock).toBeLessThan(45_000);
    expect(clock).toBeGreaterThanOrEqual(RUN_BUDGET_MS);
    // It did stop early: 500 rows were waiting, far fewer were tried.
    expect(remove.mock.calls.length).toBeLessThan(500);
    expect(r.deleted).toBe(remove.mock.calls.length);
  });

  it('works through everything when the API is fast', async () => {
    const remove = vi.fn(async () => ({ok: true}));
    const r = await cleanupDeletedFiles(fakeDb(rows(60)) as never, remove, {now: () => 0});
    expect(r.deleted).toBe(60);
  });

  it('skips the run (no calls to localhost) when SITE_URL is not set', async () => {
    const db = fakeDb(rows(3));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await cleanupDeletedFiles(db as never, undefined, {siteUrl: null});
    expect(r).toEqual({deleted: 0, failed: 0, gaveUp: 0});
    expect(db.fileDeletion.findMany).not.toHaveBeenCalled();
    expect(warn.mock.calls[0]![0]).toContain('SITE_URL');
    warn.mockRestore();
  });
});
