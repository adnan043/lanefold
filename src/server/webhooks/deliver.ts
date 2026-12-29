import type {PrismaClient} from '../../generated/prisma/client';
import {JobRejected, runsJobsLocally, sendJob} from '../../platform/background';
import {config} from '../../platform/config';
import {afterResponse, type WithExecutionCtx} from '../after-response';
import {type Entitlements, getEntitlements, getEntitlementsMany} from '../entitlements';
import {newShareToken} from '../routes/board-share';
import {buildPayload, readEvent, TEST_EVENT, WEBHOOK_EVENTS, type WebhookEvent, type WebhookEventInput} from './events';
import {type AttemptResult, DELIVERY_TIMEOUT_MS, DISABLE_AFTER, failuresAfter, judge, MAX_ATTEMPTS, nextAttemptAt, type Verdict} from './policy';
import {endpointSecret, signedHeaders} from './signing';
import {checkWebhookUrl, hostOf} from '../../lib/webhook-url';

/**
 * Outgoing webhook delivery (roadmap item 12, docs/product/features/webhooks.md "Delivery and retries").
 *
 * 1. A card write commits, answers, and AFTER the answer (`webhooksAfterResponse`, `afterResponse`) reads the workspace's
 *    matching endpoints (ONE indexed read; nothing more when there are none) and adds one `webhook_deliveries` row per
 *    event and endpoint (unique (endpoint_id, event_id): a repeat adds nothing). No outgoing request is ever made in
 *    the visitor's request.
 * 2. It then makes sure ONE background job (`webhook-deliveries`) will send what is due (`armDrain`). The platform lets
 *    a site add few jobs a minute (background-jobs.md: 10 by default) and the product rule is "never one job per card"
 *    (feature-gap report, platform constraints), so changes share jobs: at most one job "now" and one "in two minutes"
 *    per minute for the whole site, claimed by a row in `webhook_drain_slots`. A retry due later arms a job for its
 *    minute the same way.
 * 3. The job (`runWebhookDeliveries`) leases due rows (FOR UPDATE SKIP LOCKED, a short lease), builds each payload from
 *    the card as it is now, signs it, POSTs it (10 s timeout, redirects never followed, response body never read),
 *    records the try, and plans the next try or the end (policy.ts). Failures in a row turn an endpoint off at 20 and
 *    tell the workspace's owners and admins in the app.
 *
 * Locally (the Preview, tests) a job runs at once in this process (platform/background.ts), so a change is sent before
 * the write's after-work ends; a retry waits for Redeliver there (nothing waits locally).
 */

export const WEBHOOK_LIST = 'webhook-deliveries';
/** Endpoints a workspace may have. */
export const MAX_ENDPOINTS = 5;
/** Rows the delivery log keeps per endpoint (the newest), and how long any row is kept. */
export const LOG_SIZE = 50;
export const KEEP_DAYS = 14;
/** Rows leased per round, requests in flight at once, rounds per job and the time after which no new round starts. */
export const ROUND_SIZE = 12;
const CONCURRENCY = 6;
const MAX_ROUNDS = 10;
const ROUND_BUDGET_MS = 30_000;
/** A leased row comes back after this if its job died mid-way (the platform retries the job; the hourly sweep re-arms). */
const LEASE_MS = 120_000;
/** A job picks rows due within this much of its start (job times are kept to the minute). */
const EARLY_MS = 60_000;

const DAY_MS = 86_400_000;
/** Jobs run by the platform get the site's address (`config.siteUrl`); with none (a bare local run) this stands in. */
const LOCAL_URL = 'http://localhost/';

/**
 * Webhooks are a Pro-and-up feature (ROADMAP D6), by the plan's RANK (entitlements.ts PRO_TIER_SQL), so a new higher
 * plan has them too; with "free for all" billing every workspace has them.
 */
export function webhooksAllowed(ent: Pick<Entitlements, 'features'> | null | undefined): boolean {
  return !!ent && ent.features.webhooks === true;
}

/** A new event id: `evt_` + 24 random URL-safe characters (from `newShareToken()`, 32 random bytes). */
export const newEventId = () => `evt_${newShareToken().slice(0, 24)}`;

/* ------------------------------------------------------------------ enqueue */

/**
 * Called by a card write route after its commit with what changed. All events of one call belong to ONE workspace.
 * After the answer and never failing the request; a failure is logged with the after-response code.
 */
export async function webhooksAfterResponse(
  c: WithExecutionCtx & {readonly req: {readonly url: string}},
  db: PrismaClient,
  events: readonly WebhookEventInput[],
): Promise<void> {
  if (events.length === 0) return;
  const occurredAt = new Date().toISOString();
  const stamped: WebhookEvent[] = events.map(event => ({...event, id: newEventId(), occurredAt}));
  const url = c.req.url;
  await afterResponse(c, 'webhooks', () => queueWebhookEvents(db, url, stamped));
}

/**
 * The same for a write whose events cost a read to list (archive all cards of a list): after the answer, ONE indexed
 * read asks whether the workspace has an enabled webhook for this board; only then `load` lists the events. A write in
 * a workspace without webhooks costs nothing more.
 */
export async function webhooksAfterResponseFor(
  c: WithExecutionCtx & {readonly req: {readonly url: string}},
  db: PrismaClient,
  scope: {workspaceId: number; boardId: number},
  load: () => Promise<WebhookEventInput[]>,
): Promise<void> {
  const url = c.req.url;
  await afterResponse(c, 'webhooks', async () => {
    const any = await db.webhookEndpoint.findFirst({
      where: {workspaceId: scope.workspaceId, enabled: true, OR: [{boardId: null}, {boardId: scope.boardId}]},
      select: {id: true},
    });
    if (!any) return;
    const occurredAt = new Date().toISOString();
    const events = (await load()).map(event => ({...event, id: newEventId(), occurredAt}));
    await queueWebhookEvents(db, url, events);
  });
}

/** Adds the deliveries of these events (one workspace) and arms the sender. Returns how many rows were added. */
export async function queueWebhookEvents(db: PrismaClient, requestUrl: string, events: readonly WebhookEvent[]): Promise<number> {
  const first = events[0];
  if (!first) return 0;
  const workspaceId = first.workspaceId;
  const boardIds = [...new Set(events.map(e => e.boardId))];
  // Index webhook_endpoints(workspace_id, id): at most MAX_ENDPOINTS rows exist per workspace.
  const endpoints = await db.webhookEndpoint.findMany({
    where: {workspaceId, enabled: true, OR: [{boardId: null}, {boardId: {in: boardIds}}]},
    select: {id: true, boardId: true, events: true},
    take: MAX_ENDPOINTS * 2,
  });
  if (endpoints.length === 0) return 0;
  // A person's own Inbox is never sent (it is theirs alone, not the workspace's): only shared boards of this workspace.
  const [ent, shared] = await Promise.all([
    getEntitlements(db, workspaceId),
    db.board.findMany({where: {id: {in: boardIds}, workspaceId, inboxOf: null}, select: {id: true}, take: boardIds.length}),
  ]);
  if (!webhooksAllowed(ent)) return 0;
  const sharedIds = new Set(shared.map(b => b.id));
  const now = new Date();
  const rows = [];
  for (const event of events) {
    if (event.workspaceId !== workspaceId || event.type === TEST_EVENT || !sharedIds.has(event.boardId)) continue;
    for (const endpoint of endpoints) {
      if (endpoint.boardId !== null && endpoint.boardId !== event.boardId) continue;
      if ((endpoint.events & WEBHOOK_EVENTS[event.type]) === 0) continue;
      rows.push({endpointId: endpoint.id, workspaceId, eventId: event.id, eventType: event.type, event: event as object, nextAttemptAt: now});
    }
  }
  if (rows.length === 0) return 0;
  const {count} = await db.webhookDelivery.createMany({data: rows, skipDuplicates: true});
  await armDrain(db, requestUrl);
  return count;
}

/**
 * For background work that is not a request (the recurring-cards job, a Flow's actions): it already runs after the
 * write, so it queues at once. Events of several workspaces are fine (one queue call per workspace). Never throws.
 */
export async function queueWebhookInputs(db: PrismaClient, inputs: readonly WebhookEventInput[], siteUrl: string | null = config.siteUrl): Promise<void> {
  if (inputs.length === 0) return;
  const occurredAt = new Date().toISOString();
  const byWorkspace = new Map<number, WebhookEvent[]>();
  for (const input of inputs) {
    const list = byWorkspace.get(input.workspaceId) ?? [];
    list.push({...input, id: newEventId(), occurredAt});
    byWorkspace.set(input.workspaceId, list);
  }
  for (const [workspaceId, events] of byWorkspace) {
    try {
      await queueWebhookEvents(db, siteUrl || LOCAL_URL, events);
    } catch (err) {
      // Ids only, never the error's detail (it can carry query parameters).
      console.warn(`[webhooks] events of workspace ${workspaceId} not queued (${(err as {name?: string}).name ?? 'error'})`);
    }
  }
}

/* ------------------------------------------------------------------ the job, armed */

const claim = async (db: PrismaClient, slot: string) => (await db.webhookDrainSlot.createMany({data: [{slot}], skipDuplicates: true})).count === 1;

async function sendDrain(db: PrismaClient, requestUrl: string, slot: string | null, at?: Date): Promise<boolean> {
  try {
    await sendJob(requestUrl, WEBHOOK_LIST, {}, {
      ...(at ? {at} : {}),
      ...(slot ? {key: `webhooks-${slot.replace(':', '-')}`} : {}),
      label: 'Webhooks · send due deliveries',
    });
    return true;
  } catch (err) {
    // Not sent: free the slot so the next change (or the hourly sweep) arms one. Never a secret in the log.
    if (slot) await db.webhookDrainSlot.deleteMany({where: {slot}}).catch(() => undefined);
    console.warn(`[webhooks] delivery job not sent (${err instanceof JobRejected ? err.code : 'error'})`);
    return false;
  }
}

/**
 * Makes sure a `webhook-deliveries` job will run at or after `dueAt` (default: now). One INSERT claims the minute; only
 * the claimer sends the job. For "now": the minute's "now" job, else one two minutes ahead (a job already ran this
 * minute may have missed the new rows). For a later retry: a job at the start of its minute (it picks rows due within
 * a minute of its start; retries are at least 2 minutes ahead, so it is never sent early).
 */
export async function armDrain(db: PrismaClient, requestUrl: string, dueAt?: Date): Promise<void> {
  const now = Date.now();
  if (runsJobsLocally()) {
    // Locally the job runs at once, here: only for work due now (nothing waits locally).
    if (!dueAt || dueAt.getTime() <= now + EARLY_MS) await sendDrain(db, requestUrl, null);
    return;
  }
  const minute = Math.floor(now / 60_000);
  if (!dueAt || dueAt.getTime() <= now + EARLY_MS) {
    if (await claim(db, `now:${minute}`)) {
      await sendDrain(db, requestUrl, `now:${minute}`);
      return;
    }
    const later = minute + 2;
    if (await claim(db, `at:${later}`)) await sendDrain(db, requestUrl, `at:${later}`, new Date(later * 60_000));
    return;
  }
  const at = Math.floor(dueAt.getTime() / 60_000);
  if (await claim(db, `at:${at}`)) await sendDrain(db, requestUrl, `at:${at}`, new Date(at * 60_000));
}

/* ------------------------------------------------------------------ the job, running */

type Leased = {id: bigint; endpoint_id: number; workspace_id: number; event_id: string; event_type: string; event: unknown; attempts: number};
type Outcome = {
  id: bigint;
  status: 'delivered' | 'retrying' | 'failed' | 'skipped';
  attempts: number;
  statusCode: number | null;
  error: string | null;
  durationMs: number | null;
  next: Date | null;
};

/** One POST. The response body is never read (cancelled at once); a 3xx is answered as it is (never followed). */
export async function postOnce(url: string, body: string, headers: Record<string, string>): Promise<AttemptResult> {
  const started = Date.now();
  try {
    const res = await fetch(url, {method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS)});
    await res.body?.cancel().catch(() => undefined);
    return {kind: 'response', status: res.status, durationMs: Date.now() - started};
  } catch (err) {
    const name = (err as {name?: unknown} | null)?.name;
    return {kind: 'error', error: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network', durationMs: Date.now() - started};
  }
}

async function pool<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const lanes = Array.from({length: Math.min(size, items.length)}, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]!);
    }
  });
  await Promise.all(lanes);
  return out;
}

/** One round: lease up to ROUND_SIZE due rows, send them, record the results. Returns how many rows it leased. */
export async function deliverRound(db: PrismaClient, requestUrl: string, now = Date.now()): Promise<{leased: number; retryAt: Date | null}> {
  const leaseUntil = new Date(now + LEASE_MS);
  const dueBy = new Date(now + EARLY_MS);
  // Index webhook_deliveries(next_attempt_at): finished rows have none, so this reads only the queue. The try is
  // counted HERE, at the lease, so a row whose send kills the Worker still runs out of tries; `leaseUntil` is this
  // run's lease token (the final UPDATE writes only rows still holding it).
  const rows = await db.$queryRaw<Leased[]>`
    UPDATE webhook_deliveries d SET next_attempt_at = ${leaseUntil}::timestamptz, attempts = d.attempts + 1
    WHERE d.id IN (
      SELECT id FROM webhook_deliveries
      WHERE next_attempt_at <= ${dueBy}::timestamptz AND status IN ('pending', 'retrying')
      ORDER BY next_attempt_at, id
      LIMIT ${ROUND_SIZE}::int
      FOR UPDATE SKIP LOCKED)
    RETURNING d.id, d.endpoint_id, d.workspace_id, d.event_id, d.event_type, d.event, d.attempts`;
  if (rows.length === 0) return {leased: 0, retryAt: null};

  const events = new Map(rows.map(row => [row.id, readEvent(row.event)]));
  const endpointIds = [...new Set(rows.map(r => r.endpoint_id))];
  const workspaceIds = [...new Set(rows.map(r => r.workspace_id))];
  const cardIds = [...new Set([...events.values()].flatMap(e => (e && e.cardId > 0 ? [e.cardId] : [])))];
  const actorIds = [...new Set([...events.values()].flatMap(e => (e?.actorId ? [e.actorId] : [])))];
  // Four batched reads side by side (no read per row), plus the plans of the workspaces in ONE read.
  const [endpoints, cards, actors, workspaces, plans] = await Promise.all([
    db.webhookEndpoint.findMany({
      where: {id: {in: endpointIds}},
      select: {id: true, workspaceId: true, boardId: true, url: true, enabled: true, secretSalt: true},
      take: endpointIds.length,
    }),
    cardIds.length
      ? db.card.findMany({
          where: {id: {in: cardIds}},
          select: {
            id: true, number: true, title: true, workspaceId: true, boardId: true, dueDate: true, dueAt: true, completedAt: true, archivedAt: true,
            lane: {select: {id: true, name: true}},
            board: {select: {id: true, name: true, inboxOf: true}},
          },
          take: cardIds.length,
        })
      : [],
    actorIds.length ? db.user.findMany({where: {id: {in: actorIds}}, select: {id: true, name: true}, take: actorIds.length}) : [],
    db.workspace.findMany({where: {id: {in: workspaceIds}}, select: {id: true, name: true, archivedAt: true}, take: workspaceIds.length}),
    getEntitlementsMany(db, workspaceIds),
  ]);
  const endpointOf = new Map(endpoints.map(e => [e.id, e]));
  const cardOf = new Map(cards.map(card => [card.id, card]));
  const actorOf = new Map(actors.map(a => [a.id, a]));
  const workspaceOf = new Map(workspaces.map(w => [w.id, w]));
  const origin = (config.siteUrl || new URL(requestUrl).origin).replace(/\/+$/, '');
  const ownHost = hostOf(config.siteUrl);
  const secrets = new Map<number, Promise<string>>();
  const secretOf = (id: number, salt: string) => {
    let s = secrets.get(id);
    if (!s) secrets.set(id, (s = endpointSecret(config.jwtSecret, id, salt)));
    return s;
  };

  // `row.attempts` already counts this lease; a skipped row was never tried, so it keeps the count from before.
  const skip = (row: Leased, error: string): Outcome => ({id: row.id, status: 'skipped', attempts: row.attempts - 1, statusCode: null, error, durationMs: null, next: null});

  const outcomes = await pool(rows, CONCURRENCY, async (row): Promise<Outcome> => {
    const event = events.get(row.id) ?? null;
    const endpoint = endpointOf.get(row.endpoint_id);
    const workspace = workspaceOf.get(row.workspace_id);
    if (!event || event.workspaceId !== row.workspace_id) return skip(row, 'bad_event');
    if (!endpoint || endpoint.workspaceId !== row.workspace_id || !workspace || workspace.archivedAt) return skip(row, 'gone');
    if (!endpoint.enabled) return skip(row, 'disabled');
    // Deliveries stop while the plan has no webhooks; new changes are not queued either. They resume with the plan.
    if (!webhooksAllowed(plans.get(row.workspace_id))) return skip(row, 'plan');
    const test = event.type === TEST_EVENT;
    const card = test ? null : (cardOf.get(event.cardId) ?? null);
    // A card deleted since, or now in another workspace: nothing to tell.
    if (!test && (!card || card.workspaceId !== row.workspace_id)) return skip(row, 'card_gone');
    // A retry or redelivery reads the card as it is NOW: one that has left the endpoint's board, or gone into a
    // person's Inbox, since the event is not this endpoint's to see any more.
    if (card && ((endpoint.boardId !== null && card.boardId !== endpoint.boardId) || card.board.inboxOf !== null)) return skip(row, 'out_of_scope');
    const attempt = row.attempts;
    // Leased this many times without a result: the send itself keeps killing the run. Ends failed, never sent again.
    if (attempt > MAX_ATTEMPTS) {
      return {id: row.id, status: 'failed', attempts: MAX_ATTEMPTS, statusCode: null, error: 'abandoned', durationMs: null, next: null};
    }
    const target = checkWebhookUrl(endpoint.url, ownHost);
    let result: AttemptResult;
    if (!target.ok) {
      result = {kind: 'blocked', durationMs: 0};
    } else {
      const actor = event.actorId ? actorOf.get(event.actorId) : undefined;
      const body = JSON.stringify(
        buildPayload(event, {
          workspace: {id: workspace.id, name: workspace.name},
          board: card ? {id: card.board.id, name: card.board.name} : null,
          card: card
            ? {
                id: card.id, number: card.number, title: card.title, list: card.lane, dueDate: card.dueDate, dueAt: card.dueAt,
                completedAt: card.completedAt, archivedAt: card.archivedAt,
              }
            : null,
          actor: actor ? {id: actor.id, name: actor.name ?? ''} : null,
          origin,
        }),
      );
      const headers = await signedHeaders(await secretOf(endpoint.id, endpoint.secretSalt), event.id, body);
      result = await postOnce(target.url, body, headers);
    }
    const verdict: Verdict = judge(result, attempt);
    return {
      id: row.id,
      status: verdict.outcome === 'retry' ? 'retrying' : verdict.outcome,
      attempts: attempt,
      statusCode: verdict.statusCode,
      error: verdict.error,
      durationMs: result.durationMs,
      next: verdict.outcome === 'retry' ? nextAttemptAt(attempt, Date.now()) : null,
    };
  });

  // ONE statement records every row of the round, only rows still under THIS run's lease (a row whose lease ran out
  // and that another run picked up is that run's to record).
  const at = new Date().toISOString();
  const written = await db.$queryRaw<{id: bigint}[]>`
    UPDATE webhook_deliveries d SET
      status = u.status, attempts = u.attempts, status_code = u.code, error = u.error, duration_ms = u.ms,
      attempted_at = CASE WHEN u.status = 'skipped' THEN d.attempted_at ELSE ${at}::timestamptz END,
      next_attempt_at = u.next
    FROM unnest(
      ${outcomes.map(o => o.id.toString())}::bigint[], ${outcomes.map(o => o.status)}::text[], ${outcomes.map(o => o.attempts)}::int[],
      ${outcomes.map(o => o.statusCode)}::int[], ${outcomes.map(o => o.error)}::text[], ${outcomes.map(o => o.durationMs)}::int[],
      ${outcomes.map(o => (o.next ? o.next.toISOString() : null))}::timestamptz[]
    ) AS u(id, status, attempts, code, error, ms, next)
    WHERE d.id = u.id AND d.next_attempt_at = ${leaseUntil}::timestamptz
    RETURNING d.id`;
  const mine = new Set(written.map(w => w.id.toString()));

  // Failures in a row, per endpoint (test events never count), in the order the rows were sent.
  const finals = new Map<number, ('delivered' | 'failed')[]>();
  rows.forEach((row, i) => {
    const o = outcomes[i]!;
    if (!mine.has(row.id.toString())) return;
    if (row.event_type === TEST_EVENT || (o.status !== 'delivered' && o.status !== 'failed')) return;
    finals.set(row.endpoint_id, [...(finals.get(row.endpoint_id) ?? []), o.status]);
  });
  for (const [endpointId, list] of finals) await recordFailures(db, endpointId, list);

  // The log keeps the newest LOG_SIZE rows per endpoint: older FINISHED rows of the endpoints just sent to go.
  await db.$executeRaw`
    DELETE FROM webhook_deliveries d
    USING (
      SELECT e.id AS ep,
             (SELECT CASE WHEN count(*) = ${LOG_SIZE}::int THEN min(t.id) END
                FROM (SELECT x.id FROM webhook_deliveries x WHERE x.endpoint_id = e.id ORDER BY x.id DESC LIMIT ${LOG_SIZE}::int) t) AS cut
      FROM unnest(${endpointIds}::int[]) AS e(id)
    ) c
    WHERE d.endpoint_id = c.ep AND c.cut IS NOT NULL AND d.id < c.cut AND d.next_attempt_at IS NULL`;

  const retries = outcomes.flatMap(o => (o.next ? [o.next.getTime()] : []));
  return {leased: rows.length, retryAt: retries.length ? new Date(Math.min(...retries)) : null};
}

/**
 * Adds a batch's finished deliveries to the endpoint's failures in a row (a delivered one resets it), and at
 * DISABLE_AFTER turns the endpoint off and tells the workspace's owners and admins in the app (`webhook_disabled`).
 * ONE statement: the row lock, the update, and the notices only when THIS update turned it off.
 */
async function recordFailures(db: PrismaClient, endpointId: number, list: readonly ('delivered' | 'failed')[]): Promise<boolean> {
  const reset = list.includes('delivered');
  const trailing = failuresAfter(0, list);
  const rows = await db.$queryRaw<{turned_off: boolean | null}[]>`
    WITH old AS (
      SELECT id, enabled AS was, CASE WHEN ${reset}::boolean THEN ${trailing}::int ELSE failure_count + ${trailing}::int END AS n
      FROM webhook_endpoints WHERE id = ${endpointId}::int FOR UPDATE
    ), e AS (
      UPDATE webhook_endpoints w SET
        failure_count = old.n,
        enabled = w.enabled AND old.n < ${DISABLE_AFTER}::int,
        disabled_reason = CASE WHEN w.enabled AND old.n >= ${DISABLE_AFTER}::int THEN 'failing' ELSE w.disabled_reason END,
        updated_at = now()
      FROM old WHERE w.id = old.id
      RETURNING w.id, w.workspace_id, (old.was AND NOT w.enabled) AS turned_off
    ), n AS (
      INSERT INTO notifications (user_id, workspace_id, kind)
      SELECT m.user_id, m.workspace_id, 'webhook_disabled'
      FROM workspace_members m JOIN e ON e.workspace_id = m.workspace_id
      WHERE e.turned_off AND m.role IN ('owner', 'admin')
      RETURNING 1
    )
    SELECT (SELECT bool_or(turned_off) FROM e) AS turned_off, (SELECT count(*) FROM n)::int AS notices`;
  return rows[0]?.turned_off === true;
}

/**
 * The `webhook-deliveries` job: rounds of ROUND_SIZE until nothing is due, MAX_ROUNDS ran, or ROUND_BUDGET_MS passed
 * (a round's worst case is two waves of 10 s timeouts, well inside the job's 60 s). Then it arms the next job: at once
 * when rows are still due, else at the earliest retry.
 */
export async function runWebhookDeliveries(db: PrismaClient, siteUrl: string | null): Promise<{sent: number}> {
  const requestUrl = siteUrl || LOCAL_URL;
  const started = Date.now();
  let sent = 0;
  let full = false;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const {leased} = await deliverRound(db, requestUrl);
    sent += leased;
    full = leased === ROUND_SIZE;
    if (!full || Date.now() - started > ROUND_BUDGET_MS) break;
  }
  if (full) {
    // More is due: a follow-up job now (its own key, so it is never merged into a job that already ran). Refused (the
    // site's job limit): the usual slots, in two minutes.
    const key = `more:${Date.now()}`;
    if (runsJobsLocally() || !(await sendDrain(db, requestUrl, key))) await armDrain(db, requestUrl, new Date(Date.now() + 2 * EARLY_MS));
    return {sent};
  }
  // The earliest row still waiting (a retry, or a row leased by a job that died): arm a job for it.
  const next = await db.webhookDelivery.findFirst({
    where: {nextAttemptAt: {gt: new Date(Date.now() + EARLY_MS)}},
    orderBy: {nextAttemptAt: 'asc'},
    select: {nextAttemptAt: true},
  });
  if (next?.nextAttemptAt) await armDrain(db, requestUrl, next.nextAttemptAt);
  return {sent};
}

/* ------------------------------------------------------------------ hourly sweep */

/**
 * Part of the hourly `old-data-cleanup` job: deliveries older than KEEP_DAYS and drain slots older than an hour go
 * (bounded deletes on their `created_at` indexes), and rows overdue by more than five minutes (a job that was refused
 * or died) get a job.
 */
export async function sweepWebhooks(db: PrismaClient, siteUrl: string | null, now = Date.now()): Promise<{deliveries: number; slots: number}> {
  const requestUrl = siteUrl || LOCAL_URL;
  const keepAfter = new Date(now - KEEP_DAYS * DAY_MS);
  const [deliveries, slots] = await Promise.all([
    db.$executeRaw`
      DELETE FROM webhook_deliveries WHERE id IN (
        SELECT id FROM webhook_deliveries
        WHERE created_at < ${keepAfter}::timestamptz AND next_attempt_at IS NULL
        ORDER BY created_at LIMIT 5000)`,
    db.$executeRaw`DELETE FROM webhook_drain_slots WHERE created_at < ${new Date(now - 3600_000)}::timestamptz`,
  ]);
  const overdue = await db.webhookDelivery.findFirst({where: {nextAttemptAt: {lt: new Date(now - 5 * 60_000)}}, select: {id: true}});
  if (overdue) await armDrain(db, requestUrl);
  return {deliveries, slots};
}
