import {Prisma, type PrismaClient} from '../generated/prisma/client';
import {DEFAULT_FLOW_WINDOW, FLOW_WINDOWS, type FlowMetrics, type FlowSeries, type FlowWindow, HISTOGRAM_EDGES, type TimeSummary} from '../lib/flow-metrics';

export {FLOW_WINDOWS, HISTOGRAM_EDGES, type FlowMetrics};

/**
 * Flow metrics of ONE board (roadmap item 17, docs/product/features/flow-metrics.md): the cumulative flow diagram and the
 * cycle and lead times of the cards completed in a window. The pure parts (validation, day math, the running totals,
 * percentiles, the histogram) are unit tested in tests/flow-metrics.test.ts; the two statements in
 * tests/integration/flow-metrics.test.ts.
 *
 * Where the numbers come from (no snapshot table, no job):
 *  - Where each card was: every way a card changes list writes a `card.moved` row {from, to} (the single move, bulk
 *    move, "move all cards", Flow actions, move to another board) and every archive / restore a `card.archived` /
 *    `card.restored` row. A card's list at a moment is the `to` of its last move before it, else the `from` of its first
 *    move after it, else the list it is in now. So only the rows INSIDE the window are read (by the partial index
 *    activity_board_flow_idx), never the board's whole history.
 *  - Created: `cards.created_at`. Completed: `cards.completed_at` (the card's tick; its latest completion).
 *  - Open in a list on a day = created, not archived, not completed, in that (open) list at the END of that day, in the
 *    viewer's time zone. Cards completed in the window form a separate "Completed" band that only grows (completed since
 *    the window began, archived or not).
 *  - Lead time = created → completed. Cycle time = first move out of the board's first list → completed. A card created
 *    straight into a later list starts at its creation; a card completed without ever leaving the first list has no
 *    cycle time (counted apart, `cycle.skipped`).
 */

/** Completed cards read for the times, most recent first; more and the answer says `capped`. */
export const MAX_DONE_CARDS = 2000;
/** Lists shown (a board holds at most this many open lists in practice; the board load uses the same bound). */
export const MAX_FLOW_LANES = 200;
/** How far `today` may be from the server's own date (time zones span about ±14 hours; a day either side to spare). */
export const TODAY_SLACK_DAYS = 2;
/** Site Cache TTL (seconds): metrics may be a few minutes behind; nothing clears the key (see the route). */
export const FLOW_CACHE_TTL = 600;

const DAY_MS = 86_400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ZONE = /^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+){0,2}$/;

/* ------------------------------------------------------------------ input */

export type MetricsQuery = {window: FlowWindow; today: string; tz: string};
export type QueryError = {field: 'window' | 'today' | 'tz'; message: string};

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** `YYYY-MM-DD` that is a real calendar day, or null. */
export function parseDay(raw: string): Date | null {
  if (!ISO_DAY.test(raw)) return null;
  const d = new Date(`${raw}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || dayOf(d) !== raw ? null : d;
}

/** An IANA time zone name the runtime knows, in its canonical spelling (`europe/berlin` → `Europe/Berlin`), or null. */
export function parseZone(raw: string): string | null {
  if (raw.length > 64 || !ZONE.test(raw)) return null;
  try {
    // Canonical, so case variants share one cache entry and Postgres gets the spelling it knows.
    return new Intl.DateTimeFormat('en-US', {timeZone: raw}).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/**
 * Pure: the query string as a MetricsQuery, or the first field error. `window` from FLOW_WINDOWS (default 30); `today`
 * the caller's own calendar day, within TODAY_SLACK_DAYS of the server's (default the server's UTC day); `tz` an IANA
 * zone (default UTC). Nothing the caller types reaches SQL as text except a validated zone name, bound as a value.
 */
export function parseMetricsQuery(q: Record<string, string | undefined>, now: Date = new Date()): {ok: true; value: MetricsQuery} | {ok: false; error: QueryError} {
  let window: FlowWindow = DEFAULT_FLOW_WINDOW;
  if (q.window !== undefined && q.window !== '') {
    const n = /^\d{1,3}$/.test(q.window) ? Number(q.window) : NaN;
    if (!(FLOW_WINDOWS as readonly number[]).includes(n)) return {ok: false, error: {field: 'window', message: 'Choose 14, 30 or 90 days.'}};
    window = n as FlowWindow;
  }
  const serverDay = dayOf(now);
  let today = serverDay;
  if (q.today !== undefined && q.today !== '') {
    const d = parseDay(q.today);
    const serverStart = new Date(`${serverDay}T00:00:00Z`).getTime();
    if (!d || Math.abs(d.getTime() - serverStart) > TODAY_SLACK_DAYS * DAY_MS) return {ok: false, error: {field: 'today', message: 'Use today\'s date, like 2026-12-29.'}};
    today = q.today;
  }
  let tz = 'UTC';
  if (q.tz !== undefined && q.tz !== '') {
    const zone = parseZone(q.tz);
    if (!zone) return {ok: false, error: {field: 'tz', message: 'Unknown time zone.'}};
    tz = zone;
  }
  return {ok: true, value: {window, today, tz}};
}

/** The window's days, oldest first, ending on `today` (inclusive): `window` ISO days. */
export function windowDays(today: string, window: number): string[] {
  const end = new Date(`${today}T00:00:00Z`).getTime();
  return Array.from({length: window}, (_, i) => dayOf(new Date(end - (window - 1 - i) * DAY_MS)));
}

/* ------------------------------------------------------------------ math */

/** One change of a day's count: `lane` null = the Completed band. Day 0 = the window's first day. */
export type DeltaRow = {day: number; lane: number | null; delta: number};

/**
 * Pure: running totals of the per-day changes, per list in `laneIds` order, plus the Completed band. A change on a day counts
 * at the end of that day; rows for an unknown list or outside the window are ignored; a count never goes below 0.
 */
export function cumulativeFlow(days: number, laneIds: number[], rows: DeltaRow[]): {series: FlowSeries[]; done: number[]} {
  const at = new Map(laneIds.map((id, i) => [id, i]));
  const deltas = laneIds.map(() => new Array<number>(days).fill(0));
  const doneDelta = new Array<number>(days).fill(0);
  for (const r of rows) {
    if (!Number.isInteger(r.day) || r.day < 0 || r.day >= days) continue;
    if (r.lane === null) doneDelta[r.day]! += r.delta;
    else {
      const i = at.get(r.lane);
      if (i !== undefined) deltas[i]![r.day]! += r.delta;
    }
  }
  const run = (d: number[]) => {
    let sum = 0;
    return d.map(v => (sum = Math.max(0, sum + v)));
  };
  return {series: laneIds.map((laneId, i) => ({laneId, counts: run(deltas[i]!)})), done: run(doneDelta)};
}

/** Pure: the p-th percentile (0..1) of SORTED values, linear between ranks (Postgres percentile_cont); null when empty. */
export function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const rank = (sorted.length - 1) * Math.min(1, Math.max(0, p));
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (rank - lo);
}

/** Days with one decimal. */
export const days1 = (seconds: number): number => Math.round((seconds / 86_400) * 10) / 10;

/** Pure: median, 85th percentile (days, one decimal), count and the histogram (HISTOGRAM_EDGES buckets) of durations in seconds. */
export function summarize(seconds: number[]): TimeSummary {
  const sorted = seconds.filter(s => Number.isFinite(s)).map(s => Math.max(0, s)).sort((a, b) => a - b);
  const histogram = HISTOGRAM_EDGES.map(() => 0);
  for (const s of sorted) {
    const d = s / 86_400;
    let i = HISTOGRAM_EDGES.length - 1;
    while (i > 0 && d < HISTOGRAM_EDGES[i]!) i--;
    histogram[i]!++;
  }
  const med = percentile(sorted, 0.5);
  const p85 = percentile(sorted, 0.85);
  return {count: sorted.length, median: med === null ? null : days1(med), p85: p85 === null ? null : days1(p85), histogram};
}

/* ------------------------------------------------------------------ the answer */

type TimeRow = {lead_s: number; cycle_s: number | null};
const HEX = /^#[0-9a-fA-F]{6}$/;

export type FlowInput = {workspaceId: number; boardId: number} & MetricsQuery;

/** The window as instants in the viewer's zone, [start of its first day, end of today), and a moment's day index. */
function windowSql({today, window, tz}: MetricsQuery) {
  const from = windowDays(today, window)[0]!;
  return {
    from,
    last: window - 1,
    startAt: Prisma.sql`(${from}::date::timestamp AT TIME ZONE ${tz})`,
    endAt: Prisma.sql`((${today}::date + 1)::timestamp AT TIME ZONE ${tz})`,
    dayIndex: (col: Prisma.Sql) => Prisma.sql`((${col} AT TIME ZONE ${tz})::date - ${from}::date)`,
  };
}

/**
 * ONE aggregate statement: per day and list, how the count of open cards changed (+1 a card came in, -1 it left), and
 * per day the cards completed (lane null). Its plan and timings are in docs/product/features/flow-metrics.md.
 */
export function flowDeltasSql({workspaceId, boardId, ...q}: FlowInput): Prisma.Sql {
  const {last, startAt, endAt, dayIndex} = windowSql(q);
  return Prisma.sql`
      WITH open_lanes AS (
        SELECT id FROM lanes WHERE board_id = ${boardId}::int AND workspace_id = ${workspaceId}::int AND archived_at IS NULL
      ), ev AS (
        -- This board's list and archive changes inside the window (index activity_board_flow_idx: same predicate).
        SELECT a.id, a.card_id, a.created_at AS t, a.kind,
               CASE WHEN a.kind = 'card.moved' AND (a.meta->>'from') ~ '^[0-9]{1,9}$' THEN (a.meta->>'from')::int END AS from_lane,
               CASE WHEN a.kind = 'card.moved' AND (a.meta->>'to') ~ '^[0-9]{1,9}$' THEN (a.meta->>'to')::int END AS to_lane
        FROM activity a
        WHERE a.workspace_id = ${workspaceId}::int AND a.board_id = ${boardId}::int
          AND a.kind IN ('card.moved', 'card.archived', 'card.restored') AND a.card_id IS NOT NULL
          AND a.created_at >= ${startAt}
      ), cs AS (
        -- Cards that can be open on some day of the window: on the board now (not archived before it, not completed
        -- before it), or moved / archived / restored on it inside the window (a card that left for another board).
        SELECT c.id, c.created_at, c.completed_at,
               CASE WHEN c.board_id = ${boardId}::int THEN c.lane_id END AS lane_now,
               CASE WHEN c.board_id = ${boardId}::int THEN c.archived_at END AS archived_at
        FROM cards c
        WHERE c.workspace_id = ${workspaceId}::int AND c.board_id = ${boardId}::int
          AND c.created_at < ${endAt} AND (c.completed_at IS NULL OR c.completed_at >= ${startAt})
          AND (c.archived_at IS NULL OR c.archived_at >= ${startAt})
        UNION
        SELECT c.id, c.created_at, c.completed_at,
               CASE WHEN c.board_id = ${boardId}::int THEN c.lane_id END,
               CASE WHEN c.board_id = ${boardId}::int THEN c.archived_at END
        FROM cards c
        WHERE c.id = ANY(ARRAY(SELECT DISTINCT card_id FROM ev)) AND c.workspace_id = ${workspaceId}::int
          AND c.created_at < ${endAt} AND (c.completed_at IS NULL OR c.completed_at >= ${startAt})
      ), fm AS (
        SELECT card_id,
               (array_agg(from_lane ORDER BY t, id) FILTER (WHERE kind = 'card.moved'))[1] AS first_from,
               (array_agg(kind ORDER BY t, id) FILTER (WHERE kind <> 'card.moved'))[1] AS first_arch
        FROM ev GROUP BY card_id
      ), base AS (
        SELECT cs.*, fm.first_from,
               -- Archived when the window began: the first archive row inside it says (archived → was not, restored →
               -- was); none: archived before the window began. An archive with no row (written before rows existed)
               -- counts at cards.archived_at.
               CASE fm.first_arch WHEN 'card.archived' THEN false WHEN 'card.restored' THEN true
                    ELSE cs.archived_at IS NOT NULL AND cs.archived_at < ${startAt} END AS arch_start,
               (fm.first_arch IS NULL AND cs.archived_at IS NOT NULL AND cs.archived_at >= ${startAt}) AS arch_implicit
        FROM cs LEFT JOIN fm ON fm.card_id = cs.id
      ), pts AS (
        -- Every moment a card's state can change: the window's start, its creation, each row, its completion. Only the
        -- start row carries the card's own columns (g spreads them with first_value): no join back to base, so the
        -- planner's row estimate stays the real size.
        SELECT id AS card_id, ${startAt} AS t, 0 AS ord, 0::bigint AS aid, NULL::int AS to_lane, NULL::boolean AS arch_set,
               created_at, completed_at, COALESCE(first_from, lane_now) AS lane_start, arch_start
        FROM base
        UNION ALL
        SELECT id, created_at, 1, 0::bigint, NULL::int, NULL::boolean, NULL::timestamptz, NULL::timestamptz, NULL::int, NULL::boolean
        FROM base WHERE created_at >= ${startAt}
        UNION ALL
        SELECT ev.card_id, ev.t, 2, ev.id, ev.to_lane, CASE ev.kind WHEN 'card.archived' THEN true WHEN 'card.restored' THEN false END,
               NULL::timestamptz, NULL::timestamptz, NULL::int, NULL::boolean
        FROM ev WHERE ev.card_id IN (SELECT id FROM base)
        UNION ALL
        SELECT id, archived_at, 2, 0::bigint, NULL::int, true, NULL::timestamptz, NULL::timestamptz, NULL::int, NULL::boolean
        FROM base WHERE arch_implicit
        UNION ALL
        SELECT id, completed_at, 3, 0::bigint, NULL::int, NULL::boolean, NULL::timestamptz, NULL::timestamptz, NULL::int, NULL::boolean
        FROM base WHERE completed_at >= ${startAt}
      ), g AS (
        -- mg / ag: how many moves / archive changes up to and including this moment (groups for "the last one").
        SELECT p.card_id, p.t, p.ord, p.aid, p.to_lane, p.arch_set,
               count(p.to_lane) OVER w AS mg, count(p.arch_set) OVER w AS ag,
               first_value(p.created_at) OVER w AS created_at, first_value(p.completed_at) OVER w AS completed_at,
               first_value(p.lane_start) OVER w AS lane_start, first_value(p.arch_start) OVER w AS arch_start
        FROM pts p
        WINDOW w AS (PARTITION BY p.card_id ORDER BY p.t, p.ord, p.aid ROWS UNBOUNDED PRECEDING)
      ), s AS (
        SELECT g.card_id, g.t, g.ord, g.aid,
               CASE WHEN g.mg = 0 THEN g.lane_start ELSE max(g.to_lane) OVER (PARTITION BY g.card_id, g.mg) END AS lane,
               CASE WHEN g.ag = 0 THEN g.arch_start ELSE bool_or(g.arch_set) OVER (PARTITION BY g.card_id, g.ag) END AS arch,
               g.created_at <= g.t AS alive,
               (g.completed_at IS NOT NULL AND g.completed_at <= g.t) AS done
        FROM g
      ), k AS (
        SELECT s.card_id, s.t, s.ord, s.aid,
               CASE WHEN s.alive AND NOT s.arch AND NOT s.done THEN ol.id END AS lane
        FROM s LEFT JOIN open_lanes ol ON ol.id = s.lane
      ), d AS (
        SELECT k.t, k.lane, lag(k.lane) OVER (PARTITION BY k.card_id ORDER BY k.t, k.ord, k.aid) AS prev FROM k
      ), x AS (
        SELECT ${dayIndex(Prisma.sql`d.t`)} AS day, d.lane, 1 AS delta FROM d WHERE d.lane IS NOT NULL AND d.lane IS DISTINCT FROM d.prev
        UNION ALL
        SELECT ${dayIndex(Prisma.sql`d.t`)}, d.prev, -1 FROM d WHERE d.prev IS NOT NULL AND d.lane IS DISTINCT FROM d.prev
        UNION ALL
        -- The Completed band: cards of this board completed inside the window, on their completion day.
        SELECT ${dayIndex(Prisma.sql`c.completed_at`)}, NULL::int, 1 FROM cards c
        WHERE c.workspace_id = ${workspaceId}::int AND c.board_id = ${boardId}::int
          AND c.completed_at >= ${startAt} AND c.completed_at < ${endAt}
      )
      SELECT GREATEST(day, 0)::int AS day, lane, sum(delta)::int AS delta
      FROM x WHERE day <= ${last}::int
      GROUP BY 1, 2`;
}

/** ONE statement: lead and cycle time (seconds) of each card of the board completed in the window, newest first, bounded. */
export function flowTimesSql({workspaceId, boardId, ...q}: FlowInput): Prisma.Sql {
  const {startAt, endAt} = windowSql(q);
  return Prisma.sql`
      WITH first_lane AS (
        SELECT id FROM lanes WHERE board_id = ${boardId}::int AND workspace_id = ${workspaceId}::int AND archived_at IS NULL
        ORDER BY position, id LIMIT 1
      ), done AS (
        SELECT c.id, c.lane_id, c.created_at, c.completed_at FROM cards c
        WHERE c.workspace_id = ${workspaceId}::int AND c.board_id = ${boardId}::int
          AND c.completed_at >= ${startAt} AND c.completed_at < ${endAt}
        ORDER BY c.completed_at DESC, c.id DESC
        LIMIT ${MAX_DONE_CARDS + 1}
      )
      SELECT EXTRACT(EPOCH FROM (d.completed_at - d.created_at))::float8 AS lead_s,
             EXTRACT(EPOCH FROM (d.completed_at - CASE
               WHEN mv.left_first IS NOT NULL THEN mv.left_first
               WHEN mv.first_from IS NOT NULL AND mv.first_from <> fl.id THEN d.created_at
               WHEN mv.first_from IS NULL AND d.lane_id <> fl.id THEN d.created_at
             END))::float8 AS cycle_s
      FROM done d
      CROSS JOIN first_lane fl
      -- The card's moves on THIS board up to its completion (index activity (workspace_id, card_id, id DESC)).
      LEFT JOIN LATERAL (
        SELECT (array_agg(CASE WHEN (a.meta->>'from') ~ '^[0-9]{1,9}$' THEN (a.meta->>'from')::int END ORDER BY a.id))[1] AS first_from,
               -- A reorder inside the first list ({from: X, to: X}) is not leaving it.
               min(a.created_at) FILTER (WHERE (a.meta->>'from') = fl.id::text AND (a.meta->>'to') IS DISTINCT FROM fl.id::text) AS left_first
        FROM activity a
        WHERE a.workspace_id = ${workspaceId}::int AND a.card_id = d.id AND a.board_id = ${boardId}::int
          AND a.kind = 'card.moved' AND a.created_at <= d.completed_at
      ) mv ON true`;
}

/**
 * The metrics, from three reads side by side (one round trip): the open lists, the per-day changes (ONE aggregate
 * statement), the completed cards' times (ONE statement). Access and the plan are checked by the caller BEFORE this.
 */
export async function loadFlowMetrics(db: PrismaClient, input: FlowInput): Promise<FlowMetrics> {
  const {workspaceId, boardId, window, today} = input;
  const days = windowDays(today, window);
  const [lanes, deltas, times] = await Promise.all([
    db.lane.findMany({
      where: {boardId, workspaceId, archivedAt: null},
      orderBy: [{position: 'asc'}, {id: 'asc'}],
      select: {id: true, name: true, colorHex: true},
      take: MAX_FLOW_LANES,
    }),
    db.$queryRaw<DeltaRow[]>`${flowDeltasSql(input)}`,
    db.$queryRaw<TimeRow[]>`${flowTimesSql(input)}`,
  ]);

  const laneIds = lanes.map(l => l.id);
  const capped = times.length > MAX_DONE_CARDS;
  const rows = capped ? times.slice(0, MAX_DONE_CARDS) : times;
  const cycles = rows.map(r => r.cycle_s).filter((s): s is number => s !== null);
  return {
    window,
    from: days[0]!,
    to: today,
    tz: input.tz,
    days,
    lanes: lanes.map(l => ({id: l.id, name: l.name, color: l.colorHex && HEX.test(l.colorHex) ? l.colorHex : null})),
    cfd: cumulativeFlow(days.length, laneIds, deltas),
    lead: summarize(rows.map(r => r.lead_s)),
    cycle: {...summarize(cycles), skipped: rows.length - cycles.length},
    capped,
    computedAt: new Date().toISOString(),
  };
}
