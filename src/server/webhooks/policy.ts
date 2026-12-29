/**
 * Webhook delivery rules (roadmap item 12, docs/product/features/webhooks.md "Delivery and retries"). Pure: no I/O.
 *
 *  - 2xx is delivered. The response body is never read.
 *  - A network error, a timeout (10 s), 429 or 5xx is tried again later: MAX_ATTEMPTS tries in all, BACKOFF_MINUTES
 *    apart (about a day from the first to the last).
 *  - Any other answer is a failure at once: 3xx (redirects are never followed), 4xx other than 429, an address that no
 *    longer passes the rules.
 *  - A delivery that ends failed adds one to the endpoint's failures in a row; a delivered one sets it back to 0. At
 *    DISABLE_AFTER the endpoint is turned off and its workspace's owners and admins are told in the app.
 */

export const DELIVERY_TIMEOUT_MS = 10_000;
export const MAX_ATTEMPTS = 6;
/** Wait before try 2, 3, 4, 5, 6 (minutes): 2 min, 10 min, 1 h, 4 h, 18 h (about 23 h in all). */
export const BACKOFF_MINUTES = [2, 10, 60, 240, 1080] as const;
export const DISABLE_AFTER = 20;

export type AttemptResult =
  | {kind: 'response'; status: number; durationMs: number}
  | {kind: 'error'; error: 'timeout' | 'network'; durationMs: number}
  | {kind: 'blocked'; durationMs: 0};

export type Verdict = {outcome: 'delivered' | 'retry' | 'failed'; error: string | null; statusCode: number | null};

/** What one try's result means. `attempt` is 1-based (the try just made). */
export function judge(result: AttemptResult, attempt: number): Verdict {
  const last = attempt >= MAX_ATTEMPTS;
  if (result.kind === 'blocked') return {outcome: 'failed', error: 'blocked_url', statusCode: null};
  if (result.kind === 'error') return {outcome: last ? 'failed' : 'retry', error: result.error, statusCode: null};
  const status = result.status;
  if (status >= 200 && status < 300) return {outcome: 'delivered', error: null, statusCode: status};
  if (status === 0) return {outcome: 'failed', error: 'redirect', statusCode: null};
  // `redirect: 'manual'` answers a redirect as itself (a 3xx; an opaque 0 where the runtime hides it): never followed.
  if (status < 200 || (status >= 300 && status < 400)) return {outcome: 'failed', error: 'redirect', statusCode: status};
  if (status === 429 || status >= 500) return {outcome: last ? 'failed' : 'retry', error: status === 429 ? 'rate_limited' : 'server_error', statusCode: status};
  return {outcome: 'failed', error: 'rejected', statusCode: status};
}

/** When try `attempt + 1` may run, after try `attempt` (1-based) asked for a retry. */
export function nextAttemptAt(attempt: number, now: number): Date {
  const minutes = BACKOFF_MINUTES[Math.min(Math.max(attempt, 1), BACKOFF_MINUTES.length) - 1]!;
  return new Date(now + minutes * 60_000);
}

/**
 * The endpoint's failures in a row after a batch of finished deliveries, in the order they finished. `before` is the
 * count before the batch. A delivered one sets it to 0; a failed one adds 1. Retries in between change nothing.
 */
export function failuresAfter(before: number, outcomes: readonly ('delivered' | 'failed')[]): number {
  let count = before;
  for (const outcome of outcomes) count = outcome === 'delivered' ? 0 : count + 1;
  return count;
}

export const shouldDisable = (failures: number) => failures >= DISABLE_AFTER;
