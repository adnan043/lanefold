import {HISTOGRAM_EDGES} from '../../../lib/flow-metrics';
import {barPct} from './dashboard-logic';

/** Pure geometry behind the Flow section of the Dashboard view: no React, no network (tests/flow-metrics.test.ts). */

export type Band = {key: string; lower: number[]; upper: number[]};

/** Piles the series from the bottom up (the first one at the bottom); `max` is the highest top (at least 1). */
export function stackFlow(series: {key: string; counts: number[]}[]): {bands: Band[]; max: number; days: number} {
  const days = Math.max(0, ...series.map(s => s.counts.length));
  let base = new Array<number>(days).fill(0);
  const bands = series.map(s => {
    const upper = base.map((v, i) => v + (s.counts[i] ?? 0));
    const band = {key: s.key, lower: base, upper};
    base = upper;
    return band;
  });
  return {bands, max: Math.max(1, ...base), days};
}

const num = (n: number) => String(Math.round(n * 100) / 100);

/**
 * SVG path data per band, in a `width` × `height` box (y grows down): the top edge left to right, the bottom edge back,
 * closed. One day is drawn across the whole width. Geometry goes in the `d` attribute only (no style="", CSP).
 */
export function areaPaths(stacked: ReturnType<typeof stackFlow>, width: number, height: number): {key: string; d: string}[] {
  const {bands, max, days} = stacked;
  if (!days) return [];
  const xs = days === 1 ? [0, width] : Array.from({length: days}, (_, i) => (i * width) / (days - 1));
  const at = (values: number[], i: number) => values[days === 1 ? 0 : i] ?? 0;
  const y = (v: number) => height - (v / max) * height;
  return bands.map(b => {
    const top = xs.map((x, i) => `${i === 0 ? 'M' : 'L'}${num(x)} ${num(y(at(b.upper, i)))}`);
    const bottom = xs.map((x, i) => `L${num(x)} ${num(y(at(b.lower, i)))}`).reverse();
    return {key: b.key, d: `${top.join(' ')} ${bottom.join(' ')} Z`};
  });
}

/** Day indexes to label under the chart: the first, the middle and the last. */
export const axisTicks = (days: number): number[] => (days <= 0 ? [] : days === 1 ? [0] : days === 2 ? [0, 1] : [0, Math.floor(days / 2), days - 1]);

export type HistogramRow = {from: number; to: number | null; count: number; pct: number};

/** The histogram's buckets with their bounds in days (`to` null = and more) and bar length against the largest. */
export function histogramRows(histogram: number[]): HistogramRow[] {
  const max = Math.max(0, ...histogram);
  return HISTOGRAM_EDGES.map((from, i) => {
    const count = histogram[i] ?? 0;
    return {from, to: HISTOGRAM_EDGES[i + 1] ?? null, count, pct: barPct(count, max)};
  });
}
