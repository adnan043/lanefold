import {afterEach, describe, expect, it, vi} from 'vitest';

/**
 * PERF-1 follow-up: while the platform's Realtime is busy or not answering (`try_later`), writes must not each pay for
 * the audience queries and a failing call. One failed publish pauses publishing for a short while (per isolate).
 */
const rt = vi.hoisted(() => ({calls: 0, answer: {ok: false, problem: 'try_later', code: 'E_REALTIME_UNAVAILABLE', status: 503, message: 'busy'} as unknown}));
vi.mock('../src/platform/realtime', () => ({
  publishBatch: async () => {
    rt.calls++;
    return rt.answer;
  },
}));
vi.mock('../src/platform/db', () => ({getDb: () => null}));

import {noteNotified, realtimeAnswered, withLiveEvents} from '../src/server/live';

const write = () => withLiveEvents('https://site.example', async () => noteNotified([7]));

describe('live events back off while Realtime is busy', () => {
  afterEach(() => {
    vi.useRealTimers();
    realtimeAnswered(true);
    rt.calls = 0;
  });

  it('one try_later pauses publishing for 30 s, then it tries again', async () => {
    vi.useFakeTimers({now: new Date('2026-12-03T10:00:00Z')});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    realtimeAnswered(true);
    await write();
    await write();
    await write();
    expect(rt.calls).toBe(1);
    vi.setSystemTime(new Date('2026-12-03T10:00:31Z'));
    await write();
    expect(rt.calls).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1); // logged once per busy spell, not once per write
    warn.mockRestore();
  });

  it('a successful publish is not paused', async () => {
    rt.answer = {ok: true, test: false, ids: []};
    realtimeAnswered(true);
    await write();
    await write();
    expect(rt.calls).toBe(2);
  });
});
