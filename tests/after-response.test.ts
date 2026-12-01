import {afterEach, describe, expect, it, vi} from 'vitest';

const jobs = vi.hoisted(() => ({local: true, sent: [] as {list: string; data: unknown}[], refuse: false}));
const flows = vi.hoisted(() => ({runs: [] as unknown[][]}));

vi.mock('../src/platform/background', async importOriginal => {
  const real = await importOriginal<typeof import('../src/platform/background')>();
  return {
    ...real,
    runsJobsLocally: () => jobs.local,
    sendJob: vi.fn(async (_url: string, list: string, data: unknown) => {
      if (jobs.refuse) throw new real.JobRejected('limit', 'E_JOBS_RATE_LIMITED', 429);
      jobs.sent.push({list, data});
      return {id: 'job_1', list, runAt: '', deduplicated: false, local: false};
    }),
  };
});
vi.mock('../src/server/flows/engine', () => ({
  runFlows: vi.fn(async (_db: unknown, events: unknown[]) => {
    flows.runs.push([...events]);
  }),
}));

const {AFTER_RESPONSE_FAILED, AFTER_RESPONSE_LOST, FLOW_EVENTS_LIST, afterResponse, flowsAfterResponse, readFlowEvents, runFlowEventsJob} = await import(
  '../src/server/after-response'
);

const noCtx = {
  get executionCtx(): never {
    throw new Error('no context');
  },
  req: {url: 'https://site.example/site-api/x'},
};
const event = (cardId: number) => ({kind: 'card_moved' as const, workspaceId: 1, boardId: 2, cardId, laneId: 3, fromLaneId: 4});
const fakeDb = (hasFlow: boolean) => ({flow: {findFirst: vi.fn(async () => (hasFlow ? {id: 9} : null))}});

afterEach(() => {
  jobs.local = true;
  jobs.sent = [];
  jobs.refuse = false;
  flows.runs = [];
  vi.restoreAllMocks();
});

describe('afterResponse (OPS-8)', () => {
  it('logs a failure with a stable code and never throws into the route', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(afterResponse(noCtx, 'card watchers', async () => Promise.reject(new Error('db gone')))).resolves.toBeUndefined();
    expect(error.mock.calls[0]![0]).toContain(AFTER_RESPONSE_FAILED);
    expect(error.mock.calls[0]![0]).toContain('card watchers');
  });

  it('sends the work as a job to be retried when it fails and a retry job is given', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await afterResponse(noCtx, 'x', async () => Promise.reject(new Error('blip')), {url: noCtx.req.url, list: 'some-list', data: {id: 1}});
    expect(jobs.sent).toEqual([{list: 'some-list', data: {id: 1}}]);
  });

  it('logs E_AFTER_RESPONSE_LOST when the retry job is refused too', async () => {
    jobs.refuse = true;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await afterResponse(noCtx, 'x', async () => Promise.reject(new Error('blip')), {url: noCtx.req.url, list: 'some-list', data: {}});
    expect(error.mock.calls.map(c => c[0]).join('\n')).toContain(AFTER_RESPONSE_LOST);
  });

  it('runs after the answer through waitUntil when there is an execution context', async () => {
    const waited: Promise<unknown>[] = [];
    let ran = false;
    await afterResponse({executionCtx: {waitUntil: p => waited.push(p)}}, 'x', async () => {
      ran = true;
    });
    expect(waited).toHaveLength(1);
    await waited[0];
    expect(ran).toBe(true);
  });
});

describe('flowsAfterResponse (OPS-8)', () => {
  const many = Array.from({length: 50}, (_, i) => event(i + 1));

  it('runs a small batch right here, as before', async () => {
    jobs.local = false;
    await flowsAfterResponse(noCtx, fakeDb(true) as never, many.slice(0, 20));
    expect(jobs.sent).toHaveLength(0);
    expect(flows.runs).toHaveLength(1);
  });

  it('sends a bulk batch to the flow-events job list on the live site, not run inline', async () => {
    jobs.local = false;
    await flowsAfterResponse(noCtx, fakeDb(true) as never, many);
    expect(flows.runs).toHaveLength(0);
    expect(jobs.sent).toHaveLength(1);
    expect(jobs.sent[0]!.list).toBe(FLOW_EVENTS_LIST);
    expect(readFlowEvents(jobs.sent[0]!.data)).toHaveLength(50);
  });

  it('spends no job send when the board has no flow for this trigger', async () => {
    jobs.local = false;
    await flowsAfterResponse(noCtx, fakeDb(false) as never, many);
    expect(jobs.sent).toHaveLength(0);
    expect(flows.runs).toHaveLength(0);
  });

  it('runs the flows here when the job is refused', async () => {
    jobs.local = false;
    jobs.refuse = true;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await flowsAfterResponse(noCtx, fakeDb(true) as never, many);
    expect(flows.runs).toHaveLength(1);
  });

  it('runs inline in the Preview and locally (jobs run there anyway)', async () => {
    await flowsAfterResponse(noCtx, fakeDb(true) as never, many);
    expect(jobs.sent).toHaveLength(0);
    expect(flows.runs[0]).toHaveLength(50);
  });
});

describe('flow-events job data', () => {
  it('accepts ids of one board and kind, and refuses anything else', () => {
    expect(readFlowEvents({events: [event(1), event(2)]})).toHaveLength(2);
    expect(readFlowEvents({events: []})).toBeNull();
    expect(readFlowEvents({events: Array.from({length: 51}, (_, i) => event(i + 1))})).toBeNull();
    expect(readFlowEvents({events: [{...event(1), kind: 'daily_due'}]})).toBeNull();
    expect(readFlowEvents({events: [{...event(1), cardId: '1'}]})).toBeNull();
    expect(readFlowEvents({events: [event(1), {...event(2), boardId: 7}]})).toBeNull();
    expect(readFlowEvents(null)).toBeNull();
  });

  it('the handler runs the engine for valid data and skips bad data', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await runFlowEventsJob({} as never, {events: [event(1)]});
    await runFlowEventsJob({} as never, {events: 'nope'});
    expect(flows.runs).toHaveLength(1);
  });
});
