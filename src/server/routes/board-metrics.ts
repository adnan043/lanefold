import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {cache} from '../../platform/cache';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {getEntitlements} from '../entitlements';
import {FLOW_CACHE_TTL, loadFlowMetrics, parseMetricsQuery} from '../flow-metrics';
import {idOf, invalid} from '../validation';
import {noStore} from './card-detail';
import {boardFor, refused} from './boards';

/**
 * Flow metrics of ONE board (roadmap item 17, docs/product/features/flow-metrics.md):
 *
 *   GET /boards/:id/metrics?window=14|30|90&today=YYYY-MM-DD&tz=<IANA zone>
 *
 * Answer: FlowMetrics (src/server/flow-metrics.ts): the cumulative flow per list and day, the Completed band, and the lead
 * and cycle times (median, 85th percentile, count, histogram) of the cards completed in the window.
 *
 * Rules (server side):
 *  - Signed in, READ access to the board (boardFor 'read': another workspace, a private board without a seat, somebody
 *    else's Inbox are all 404, never 403: no oracle). Viewers and guests with a seat may read it.
 *  - A plan feature (D6: `entitlements.features.flowMetrics`: a plan ranking at least as high as Pro, or every workspace
 *    while the app is free for all), checked AFTER access: otherwise 403 `plan_feature` (+ `upgradeAvailable`) and
 *    nothing is computed.
 *  - `window` from a fixed set, `today` within 2 days of the server's date, `tz` an IANA zone: anything else is a 422.
 *  - Three reads in ONE round trip on a miss (flow-metrics.ts), never the board's whole history.
 *  - Cached in the Site Cache for 10 minutes under `flow:<board>:<window>:<today>:<tz>` (a `+` in a zone name is spelled `.plus.`: keys allow no `+`). The answer is the same for
 *    everyone who may read the board (no viewer data in it: list names and counts only), and access and the plan are
 *    checked from the database BEFORE the cache, on every request. Nothing clears it: a move, a completion or a list
 *    rename shows within 10 minutes, which is fine for a trend chart (the screen says "updated every few minutes").
 */

const metricsQuery = validator('query', (value, c) => {
  const q = value as Record<string, string | undefined>;
  const parsed = parseMetricsQuery({window: q.window, today: q.today, tz: q.tz});
  if (!parsed.ok) return invalid(c, {[parsed.error.field]: {code: 'invalid', message: parsed.error.message}});
  return parsed.value;
});

/** Postgres refused the zone (a name the runtime knows but the database's zone list does not). */
const badZone = (err: unknown) => err instanceof Error && /time zone/i.test(err.message);

export const boardMetricsRoutes = new Hono().get('/boards/:id/metrics', metricsQuery, withViewer, requireAuth, withDb, noStore, async c => {
  const db = c.var.db;
  const ctx = await boardFor(db, c.var.viewer.id!, idOf(c.req.param('id')), 'read');
  if (refused(ctx)) return c.json(ctx.body, ctx.status);
  const {boardId} = ctx;
  const {workspaceId} = ctx.access;
  const entitlements = await getEntitlements(db, workspaceId);
  if (!entitlements) return c.json(problem('not_found', 'No such board.'), 404);
  if (!entitlements.features.flowMetrics) {
    return c.json({...problem('plan_feature', 'Flow metrics come with the Pro and Team plans.'), upgradeAvailable: entitlements.upgradeAvailable}, 403);
  }
  const query = c.req.valid('query');
  try {
    const metrics = await cache.getOrSet(`flow:${boardId}:${query.window}:${query.today}:${query.tz.replace(/\+/g, '.plus.')}`, FLOW_CACHE_TTL, () =>
      loadFlowMetrics(db, {workspaceId, boardId, ...query})
    );
    return c.json(metrics);
  } catch (err) {
    if (badZone(err)) return invalid(c, {tz: {code: 'invalid', message: 'Unknown time zone.'}});
    throw err;
  }
});
