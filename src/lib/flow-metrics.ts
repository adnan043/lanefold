/**
 * What the flow metrics' server (src/server/flow-metrics.ts) and screen (src/app/boards/views/flow.tsx) share
 * (docs/product/features/flow-metrics.md). No imports: safe in the browser bundle.
 */

/** The windows a person may pick, in days. */
export const FLOW_WINDOWS = [14, 30, 90] as const;
export type FlowWindow = (typeof FLOW_WINDOWS)[number];
export const DEFAULT_FLOW_WINDOW: FlowWindow = 30;

/** Histogram buckets in days: [0,1), [1,2), [2,4), [4,7), [7,14), [14,30), [30,∞). */
export const HISTOGRAM_EDGES = [0, 1, 2, 4, 7, 14, 30] as const;

export type FlowSeries = {laneId: number; counts: number[]};
export type TimeSummary = {count: number; median: number | null; p85: number | null; histogram: number[]};

/** `GET /site-api/boards/:id/metrics`. */
export type FlowMetrics = {
  window: FlowWindow;
  from: string;
  to: string;
  tz: string;
  days: string[];
  lanes: {id: number; name: string; color: string | null}[];
  /** One series per list, in board order (counts per day); `done` the Completed band. */
  cfd: {series: FlowSeries[]; done: number[]};
  lead: TimeSummary;
  cycle: TimeSummary & {skipped: number};
  /** More completed cards in the window than the server reads: the times are from the most recent ones. */
  capped: boolean;
  /** When these numbers were worked out (they are cached for a few minutes). */
  computedAt: string;
};
