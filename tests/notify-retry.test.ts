import {afterEach, describe, expect, it, vi} from 'vitest';

const jobs = vi.hoisted(() => ({sent: [] as {list: string; data: unknown}[], refuse: false}));

vi.mock('../src/platform/background', async importOriginal => {
  const real = await importOriginal<typeof import('../src/platform/background')>();
  return {
    ...real,
    sendJob: vi.fn(async (_url: string, list: string, data: unknown) => {
      if (jobs.refuse) throw new real.JobRejected('limit', 'E_JOBS_RATE_LIMITED', 429);
      jobs.sent.push({list, data});
      return {id: 'job_1', list, runAt: '', deduplicated: false, local: false};
    }),
  };
});

const {notifyAfterResponse} = await import('../src/server/after-response');
const {NOTIFY_RETRY_LIST, readNotifyCall, notify, notifyOrThrow} = await import('../src/server/notifications');

const noCtx = {
  get executionCtx(): never {
    throw new Error('no context');
  },
  req: {url: 'https://site.example/site-api/x'},
};
/** A database whose reads fail (the connection dropped) or answer one member who gets one row. */
const brokenDb = () => ({$queryRaw: vi.fn(async () => Promise.reject(new Error('connection lost')))}) as never;
const workingDb = () =>
  ({
    $queryRaw: vi.fn(async () => [{user_id: 7, total: 0, by_actor: 0}]),
    notification: {createMany: vi.fn(async ({data}: {data: unknown[]}) => ({count: data.length}))},
  }) as never;
const input = {workspaceId: 1, kind: 'assigned' as const, actorId: 2, boardId: 3, cardId: 4};

afterEach(() => {
  jobs.sent = [];
  jobs.refuse = false;
  vi.restoreAllMocks();
});

describe('notifications after the answer (OPS-8)', () => {
  it('notify() never throws; notifyOrThrow() does', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await notify(brokenDb(), [7], input)).toBe(0);
    await expect(notifyOrThrow(brokenDb(), [7], input)).rejects.toThrow('connection lost');
  });

  it('a failed fan-out goes to the notify-retry job, one call per job, with the stable code in the log', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await notifyAfterResponse(noCtx, brokenDb(), 'test notify', () => [
      {userIds: [7], input},
      {userIds: [], input: {...input, kind: 'comment'}}, // nobody to tell: never sent anywhere
    ]);
    expect(jobs.sent).toEqual([{list: NOTIFY_RETRY_LIST, data: {userIds: [7], input}}]);
    expect(errors.mock.calls.flat().join(' ')).toContain('E_AFTER_RESPONSE_FAILED');
  });

  it('a fan-out that works sends no job', async () => {
    const db = workingDb();
    await notifyAfterResponse(noCtx, db, 'test notify', async () => [{userIds: [7], input}]);
    expect(jobs.sent).toEqual([]);
    expect((db as unknown as {notification: {createMany: {mock: {calls: unknown[]}}}}).notification.createMany.mock.calls).toHaveLength(1);
  });

  it('a refused job send is logged as lost, never thrown into the route', async () => {
    jobs.refuse = true;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(notifyAfterResponse(noCtx, brokenDb(), 'test notify', () => [{userIds: [7], input}])).resolves.toBeUndefined();
    expect(errors.mock.calls.flat().join(' ')).toContain('E_AFTER_RESPONSE_LOST');
  });

  it('reads only a well-formed job', () => {
    expect(readNotifyCall({userIds: [7], input})).toEqual({userIds: [7], input: {...input, conversationId: null}});
    expect(readNotifyCall(null)).toBeNull();
    expect(readNotifyCall({userIds: [], input})).toBeNull();
    expect(readNotifyCall({userIds: [-1], input})).toBeNull();
    expect(readNotifyCall({userIds: Array.from({length: 101}, (_, i) => i + 1), input})).toBeNull();
    expect(readNotifyCall({userIds: [7], input: {...input, kind: 'drop table'}})).toBeNull();
    expect(readNotifyCall({userIds: [7], input: {...input, workspaceId: '1'}})).toBeNull();
    expect(readNotifyCall({userIds: [7], input: {...input, actorId: null}})?.input.actorId).toBeNull();
  });
});
