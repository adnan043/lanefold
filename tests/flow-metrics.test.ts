import {describe, expect, it} from 'vitest';

import {
  cumulativeFlow,
  days1,
  parseDay,
  parseMetricsQuery,
  parseZone,
  percentile,
  summarize,
  windowDays,
} from '../src/server/flow-metrics';
import {areaPaths, axisTicks, histogramRows, stackFlow} from '../src/app/boards/views/flow-logic';
import {computeEntitlements} from '../src/server/entitlements';

/** The flow metrics math (docs/product/features/flow-metrics.md): validation, day math, running totals, percentiles. */

const NOW = new Date('2026-12-29T10:00:00Z');

describe('parseMetricsQuery', () => {
  it('defaults: 30 days, the server day, UTC', () => {
    expect(parseMetricsQuery({}, NOW)).toEqual({ok: true, value: {window: 30, today: '2026-12-29', tz: 'UTC'}});
  });

  it('takes 14, 30 or 90 and nothing else', () => {
    for (const w of ['14', '30', '90']) expect(parseMetricsQuery({window: w}, NOW)).toMatchObject({ok: true, value: {window: Number(w)}});
    for (const w of ['7', '0', '-30', '30.5', '1e2', 'abc', '300', '0030']) expect(parseMetricsQuery({window: w}, NOW)).toMatchObject({ok: false, error: {field: 'window'}});
  });

  it('takes a real day within two days of the server date', () => {
    for (const d of ['2026-12-27', '2026-12-28', '2026-12-30', '2026-12-31']) expect(parseMetricsQuery({today: d}, NOW)).toMatchObject({ok: true, value: {today: d}});
    for (const d of ['2026-12-26', '2027-01-01', '2026-02-30', '2026-12-29T00:00', '29/12/2026', 'today']) expect(parseMetricsQuery({today: d}, NOW)).toMatchObject({ok: false, error: {field: 'today'}});
  });

  it('takes an IANA zone the runtime knows', () => {
    const canonical = (z: string) => new Intl.DateTimeFormat('en-US', {timeZone: z}).resolvedOptions().timeZone;
    for (const z of ['UTC', 'Europe/Berlin', 'America/Argentina/Buenos_Aires', 'Asia/Dhaka']) expect(parseMetricsQuery({tz: z}, NOW)).toMatchObject({ok: true, value: {tz: canonical(z)}});
    // Case variants become one spelling (one cache entry).
    expect(parseMetricsQuery({tz: 'europe/berlin'}, NOW)).toMatchObject({ok: true, value: {tz: 'Europe/Berlin'}});
    for (const z of ['Mars/Olympus', '../etc/passwd', "UTC'; DROP TABLE cards; --", 'Europe/Berlin/X/Y', 'a'.repeat(65)]) {
      expect(parseMetricsQuery({tz: z}, NOW)).toMatchObject({ok: false, error: {field: 'tz'}});
    }
  });
});

describe('day helpers', () => {
  it('parseDay only accepts real calendar days', () => {
    expect(parseDay('2024-02-29')?.toISOString()).toBe('2024-02-29T00:00:00.000Z');
    expect(parseDay('2026-02-29')).toBeNull();
    expect(parseDay('2026-1-1')).toBeNull();
  });

  it('parseZone refuses anything that is not a zone name', () => {
    expect(parseZone('ASIA/DHAKA')).toBe('Asia/Dhaka');
    expect(parseZone('Etc/GMT+5')).toBe('Etc/GMT+5');
    expect(parseZone('Nowhere/Land')).toBeNull();
  });

  it('windowDays ends on today and crosses months and years', () => {
    const days = windowDays('2027-01-02', 5);
    expect(days).toEqual(['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(windowDays('2026-03-30', 30)).toHaveLength(30);
    expect(windowDays('2026-03-30', 30)[0]).toBe('2026-03-01');
  });
});

describe('cumulativeFlow', () => {
  it('runs the per-day changes into counts per list, in the order given, plus the Completed band', () => {
    const out = cumulativeFlow(5, [10, 20], [
      {day: 0, lane: 10, delta: 3},
      {day: 2, lane: 10, delta: -1},
      {day: 2, lane: 20, delta: 1},
      {day: 3, lane: 20, delta: -1},
      {day: 3, lane: null, delta: 1},
      {day: 4, lane: null, delta: 2},
    ]);
    expect(out.series).toEqual([
      {laneId: 10, counts: [3, 3, 2, 2, 2]},
      {laneId: 20, counts: [0, 0, 1, 0, 0]},
    ]);
    expect(out.done).toEqual([0, 0, 0, 1, 3]);
  });

  it('ignores unknown lists and days outside the window; never goes below 0', () => {
    const out = cumulativeFlow(3, [1], [
      {day: 1, lane: 99, delta: 5},
      {day: -1, lane: 1, delta: 5},
      {day: 3, lane: 1, delta: 5},
      {day: 0, lane: 1, delta: -2},
      {day: 1, lane: 1, delta: 1},
    ]);
    expect(out.series[0]!.counts).toEqual([0, 1, 1]);
  });

  it('an empty board is all zeros', () => {
    expect(cumulativeFlow(2, [], [])).toEqual({series: [], done: [0, 0]});
  });
});

describe('percentiles and the summary', () => {
  it('percentile interpolates between ranks like percentile_cont', () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([4], 0.85)).toBe(4);
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(percentile([1, 6], 0.85)).toBeCloseTo(5.25);
    expect(percentile([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 0.85)).toBeCloseTo(85);
  });

  it('days1 rounds to one decimal', () => {
    expect(days1(86_400)).toBe(1);
    expect(days1(1.25 * 86_400)).toBe(1.3);
    expect(days1(3_600)).toBe(0);
    expect(days1(0.06 * 86_400)).toBe(0.1);
  });

  it('summarize gives count, median, 85th percentile (days) and the histogram', () => {
    const d = 86_400;
    const out = summarize([0.5 * d, 1 * d, 3 * d, 6 * d, 10 * d, 20 * d, 45 * d]);
    expect(out.count).toBe(7);
    expect(out.median).toBe(6);
    expect(out.p85).toBe(22.5); // rank 5.1: between 20 and 45
    expect(out.histogram).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(summarize([])).toEqual({count: 0, median: null, p85: null, histogram: [0, 0, 0, 0, 0, 0, 0]});
    expect(summarize([-5, Number.NaN]).count).toBe(1); // a clock skew counts as 0, not a negative time
  });
});

describe('features.flowMetrics (D6: Pro and Team)', () => {
  const ws = {id: 1, plan: 'pro', memberCount: 1, graceUntil: null};
  const limits = {plan: 'pro', maxMembers: 50, maxBoards: null, maxFileBytes: 1, flowRunsPerMonth: null, auditLog: false};
  it('follows the resolved plan row (ranked at least as high as Pro), not the bare plan name', () => {
    expect(computeEntitlements({limits: {...limits, flowMetrics: true}, workspace: ws, mode: 'PAID'}).features.flowMetrics).toBe(true);
    expect(computeEntitlements({limits: {...limits, plan: 'free', flowMetrics: false}, workspace: {...ws, plan: 'free'}, mode: 'PAID'}).features.flowMetrics).toBe(false);
    // The plan row is missing: the Free fallback applies, whatever the workspace's plan name says.
    expect(computeEntitlements({limits: null, workspace: ws, mode: 'PAID'}).features.flowMetrics).toBe(false);
    expect(computeEntitlements({limits: null, workspace: {...ws, plan: 'free'}, mode: 'FREE_FOR_ALL'}).features.flowMetrics).toBe(true);
  });
});

describe('chart geometry (flow-logic)', () => {
  const series = [
    {key: 'a', counts: [1, 2, 0]},
    {key: 'b', counts: [0, 1, 3]},
  ];

  it('stackFlow piles the bands from the bottom up and gives the top', () => {
    const stacked = stackFlow(series);
    expect(stacked.bands.map(b => [b.lower, b.upper])).toEqual([
      [[0, 0, 0], [1, 2, 0]],
      [[1, 2, 0], [1, 3, 3]],
    ]);
    expect(stacked.max).toBe(3);
  });

  it('areaPaths draws each band as a closed polygon in the box', () => {
    const [first] = areaPaths(stackFlow(series), 200, 100);
    expect(first!.key).toBe('a');
    expect(first!.d.startsWith('M0 ')).toBe(true);
    expect(first!.d.endsWith('Z')).toBe(true);
    // top edge: x = 0, 100, 200; y = 100 - count / max * 100
    expect(first!.d).toContain('M0 66.67 L100 33.33 L200 100');
  });

  it('areaPaths of a single day still spans the box; of nothing is empty', () => {
    const one = areaPaths(stackFlow([{key: 'x', counts: [2]}]), 200, 100);
    expect(one[0]!.d).toContain('L200 0');
    expect(areaPaths(stackFlow([]), 200, 100)).toEqual([]);
  });

  it('axisTicks picks the first, middle and last day', () => {
    expect(axisTicks(30)).toEqual([0, 15, 29]);
    expect(axisTicks(2)).toEqual([0, 1]);
    expect(axisTicks(1)).toEqual([0]);
  });

  it('histogramRows labels each bucket and its share of the largest', () => {
    const rows = histogramRows([0, 2, 4, 0, 0, 0, 1]);
    expect(rows.map(r => [r.from, r.to, r.count])).toEqual([
      [0, 1, 0],
      [1, 2, 2],
      [2, 4, 4],
      [4, 7, 0],
      [7, 14, 0],
      [14, 30, 0],
      [30, null, 1],
    ]);
    expect(rows[2]!.pct).toBe(100);
    expect(rows[1]!.pct).toBe(50);
    expect(rows[0]!.pct).toBe(0);
  });
});
