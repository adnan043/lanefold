import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const siteFetch = vi.fn();
vi.mock('../src/platform/browser', () => ({siteFetch: (...a: unknown[]) => siteFetch(...a)}));

import {ApiError, busyRetryDelayMs, call, realtimeUsable} from '../src/app/api';

/** DATA-6: a write answered 503 `busy` (rolled back, nothing written) is sent once more after a short random pause. */
const res = (status: number, body: unknown) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
const busy = () => res(503, {error: 'busy', message: 'Many changes are arriving at once.'});

beforeEach(() => {
  siteFetch.mockReset();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('call(): one retry on 503 busy', () => {
  it('a busy write is sent again, the same body, and its second answer counts', async () => {
    siteFetch.mockResolvedValueOnce(busy()).mockResolvedValueOnce(res(201, {items: [1]}));
    const done = call<{items: number[]}>('POST', '/lanes/1/cards', {titles: ['a']});
    await vi.advanceTimersByTimeAsync(1000);
    expect(await done).toEqual({items: [1]});
    expect(siteFetch).toHaveBeenCalledTimes(2);
    expect(siteFetch.mock.calls[1]).toEqual(siteFetch.mock.calls[0]);
  });

  it('only once: a second busy is the error', async () => {
    siteFetch.mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy());
    const done = call('PATCH', '/cards/1', {title: 'x'}).catch(e => e);
    await vi.advanceTimersByTimeAsync(1000);
    const err = await done;
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({status: 503, code: 'busy'});
    expect(siteFetch).toHaveBeenCalledTimes(2);
  });

  it('never for a read (TanStack Query retries those), another 503, or another error', async () => {
    siteFetch.mockResolvedValueOnce(busy());
    await expect(call('GET', '/boards/1')).rejects.toMatchObject({status: 503});
    siteFetch.mockResolvedValueOnce(res(503, {error: 'site_database_unavailable'}));
    await expect(call('POST', '/x', {})).rejects.toMatchObject({status: 503, code: 'site_database_unavailable'});
    siteFetch.mockResolvedValueOnce(res(409, {error: 'busy'}));
    await expect(call('POST', '/x', {})).rejects.toMatchObject({status: 409});
    expect(siteFetch).toHaveBeenCalledTimes(3);
  });

  it('the pause is short and random (spreads a burst)', () => {
    for (let i = 0; i < 50; i++) {
      const ms = busyRetryDelayMs();
      expect(ms).toBeGreaterThanOrEqual(300);
      expect(ms).toBeLessThan(1000);
    }
  });
});

/** PERF-1: live updates are used only when the helper's own token request would succeed. */
describe('realtimeUsable()', () => {
  const answer = (r: Response | Error) => {
    const f = vi.fn(async () => {
      if (r instanceof Error) throw r;
      return r;
    });
    vi.stubGlobal('fetch', f);
    return f;
  };

  it('posts like the helper (same-origin cookies, no CSRF header) and needs a real token', async () => {
    const f = answer(res(200, {token: 'eyJ.a.b'}));
    expect(await realtimeUsable()).toBe(true);
    expect(f.mock.calls[0]).toEqual(['/site-api/realtime/token', {method: 'POST', credentials: 'same-origin', headers: {accept: 'application/json'}}]);
  });

  it('off: Realtime not turned on, signed out (the Preview), local development, an outage', async () => {
    answer(res(404, {error: 'realtime_off'}));
    expect(await realtimeUsable()).toBe(false);
    answer(res(401, {error: 'unauthorized'}));
    expect(await realtimeUsable()).toBe(false);
    answer(res(200, {token: 'local-development'}));
    expect(await realtimeUsable()).toBe(false);
    answer(new TypeError('offline'));
    expect(await realtimeUsable()).toBe(false);
  });
});
