/**
 * How many emails one job run has in flight at once (OPS-4). One at a time capped a run at ~3 sends a second (a
 * provider round trip is 150-400 ms); a few in parallel lifts that without flooding the provider. Each send has its own
 * timeout (`MAIL_TIMEOUT_MS` in send.ts). A provider that answers 429 stops the run from starting more (`stop`).
 */
export const MAIL_CONCURRENCY = 6;

/**
 * Runs `work` over `items` with at most `limit` in flight. Before taking the next item a worker asks `canStart()`:
 * false (the run's time budget is spent, the provider said slow down) leaves the rest untouched, and their indexes are
 * returned so the caller can count them. `work` must not throw (a throw still rejects, after the others settle).
 */
export async function runPool<T>(
  items: readonly T[],
  limit: number,
  canStart: () => boolean,
  work: (item: T) => Promise<void>,
): Promise<{skipped: number}> {
  let next = 0;
  let skipped = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      if (!canStart()) {
        skipped++;
        continue;
      }
      await work(items[i]!);
    }
  };
  const results = await Promise.allSettled(Array.from({length: Math.max(1, Math.min(limit, items.length))}, worker));
  const failed = results.find(r => r.status === 'rejected');
  if (failed) throw (failed as PromiseRejectedResult).reason;
  return {skipped};
}
