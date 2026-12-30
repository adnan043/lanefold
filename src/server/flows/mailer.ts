import {Prisma, type PrismaClient} from '../../generated/prisma/client';
import {config as siteConfig} from '../../platform/config';
import {deliver, EmailHealth, type Send} from '../mail/deliver';
import {readConfig} from './config';
import {dayOf} from './conditions';
import {emailKey, FLOW_EMAILS_PER_DAY, MAX_EMAIL_RECIPIENTS, renderFlowEmail} from './email';
import {eligible, loadBoard, mayRun} from './engine';

/**
 * The Flow email action's sender (A6, docs/product/features/flows-expansion.md "Email action"): the `flow-events` job
 * with `{email: …}` data, queued by the engine (never sent in a request). Everything is read again here, by id:
 *
 *  - the flow (still enabled, still on the board, the action still an email), the card (still on that board), the plan;
 *  - the people: the card's assignees, its watchers, or the one person chosen; never the person who started the flow;
 *    only active workspace members who can see the board, with a verified address, who turned email notifications on
 *    (`user_profiles.email_notify_mode` not `off`, the same consent as notification emails). The address is read here,
 *    used for the send and never stored, logged or put in a job;
 *  - the caps: one email per person per flow per card per hour (`flow_email_sends` claimed before the send) and
 *    FLOW_EMAILS_PER_DAY per workspace per UTC day (`flow_email_days`, one conditional statement).
 *
 * A send the platform asks to retry gives its claims back and the job throws (retried with the same idempotency keys);
 * "stop" (email not set up, daily limit) gives them back and ends quietly.
 */

export type EmailJob = {flowId: number; workspaceId: number; boardId: number; cardId: number; index: number; hour: number; by: number | null};

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 2_147_483_647;

export function readEmailJob(data: unknown): EmailJob | null {
  const e = (data as {email?: unknown} | null)?.email as Record<string, unknown> | undefined;
  if (!e || typeof e !== 'object') return null;
  if (!isId(e.flowId) || !isId(e.workspaceId) || !isId(e.boardId) || !isId(e.cardId) || !isId(e.hour)) return null;
  if (typeof e.index !== 'number' || !Number.isSafeInteger(e.index) || e.index < 0 || e.index > 9) return null;
  if (!(e.by === null || e.by === undefined || isId(e.by))) return null;
  return {flowId: e.flowId, workspaceId: e.workspaceId, boardId: e.boardId, cardId: e.cardId, index: e.index, hour: e.hour, by: (e.by as number | null | undefined) ?? null};
}

/**
 * Reserves up to `want` of the workspace's flow emails for `day`: how many were granted (0 when the day's are spent).
 * The row lock makes a concurrent reservation wait and read the fresh count (as `reserveFlowRuns`).
 */
export async function reserveFlowEmails(db: Pick<PrismaClient, '$executeRaw' | '$queryRaw'>, workspaceId: number, day: string, want: number, limit = FLOW_EMAILS_PER_DAY): Promise<number> {
  if (want <= 0) return 0;
  await db.$executeRaw`
    INSERT INTO flow_email_days (workspace_id, day, sent) VALUES (${workspaceId}::int, ${day}::date, 0)
    ON CONFLICT (workspace_id, day) DO NOTHING`;
  const rows = await db.$queryRaw<{granted: number}[]>`
    WITH cur AS (SELECT sent FROM flow_email_days WHERE workspace_id = ${workspaceId}::int AND day = ${day}::date FOR UPDATE)
    UPDATE flow_email_days f SET sent = f.sent + LEAST(${want}::int, ${limit}::int - cur.sent)
    FROM cur
    WHERE f.workspace_id = ${workspaceId}::int AND f.day = ${day}::date AND cur.sent < ${limit}::int
    RETURNING LEAST(${want}::int, ${limit}::int - cur.sent)::int AS granted`;
  return rows[0]?.granted ?? 0;
}

async function releaseFlowEmails(db: PrismaClient, workspaceId: number, day: string, n: number): Promise<void> {
  if (n <= 0) return;
  await db.$executeRaw`UPDATE flow_email_days SET sent = GREATEST(0, sent - ${n}::int) WHERE workspace_id = ${workspaceId}::int AND day = ${day}::date`;
}

type Recipient = {id: number; email: string; locale: string | null};

/** The `flow-events` email handler. `send` and `now` are for tests. */
export async function runFlowEmail(db: PrismaClient, data: unknown, deps: {send?: Send; now?: Date} = {}): Promise<{sent: number}> {
  const job = readEmailJob(data);
  if (!job) {
    console.warn('flow-events: mail job data is not valid; skipped');
    return {sent: 0};
  }
  const origin = siteConfig.siteUrl?.replace(/\/+$/, '');
  if (!origin) return {sent: 0};
  const [flow, allowed, board] = await Promise.all([
    db.flow.findFirst({where: {id: job.flowId, boardId: job.boardId, workspaceId: job.workspaceId, enabled: true}, select: {id: true, name: true, config: true}}),
    mayRun(db, job.workspaceId),
    loadBoard(db, job.boardId, job.workspaceId),
  ]);
  const config = flow ? readConfig(flow.config) : null;
  const action = config?.actions[job.index];
  if (!flow || !allowed || !board || !action || action.type !== 'email') return {sent: 0};
  const card = await db.card.findFirst({
    where: {id: job.cardId, boardId: board.id, workspaceId: board.workspaceId},
    select: {
      id: true, title: true, lane: {select: {name: true}}, board: {select: {name: true}},
      members: {select: {userId: true}, take: MAX_EMAIL_RECIPIENTS},
      watchers: {select: {userId: true}, take: MAX_EMAIL_RECIPIENTS},
    },
  });
  if (!card) return {sent: 0};
  const wanted = action.to === 'user' ? (action.userId ? [action.userId] : []) : (action.to === 'assignees' ? card.members : card.watchers).map(m => m.userId);
  const seen = (await eligible(db, board, wanted.filter(id => id !== job.by))).slice(0, MAX_EMAIL_RECIPIENTS);
  if (seen.length === 0) return {sent: 0};
  // Consent and a verified address, in one read (the address only lives in this function).
  const people = await db.$queryRaw<Recipient[]>`
    SELECT u.id, u.email, p.locale FROM users u JOIN user_profiles p ON p.user_id = u.id
    WHERE u.id IN (${Prisma.join(seen)}) AND u.status = 'active' AND u.email_verified_at IS NOT NULL AND p.email_notify_mode <> 'off'
    LIMIT ${MAX_EMAIL_RECIPIENTS}`;
  if (people.length === 0) return {sent: 0};

  // The hourly cap: claim (flow, card, person, hour) for everyone at once; only the rows this run inserted are sent.
  const claimed = await db.$queryRaw<{user_id: number}[]>`
    INSERT INTO flow_email_sends (flow_id, card_id, user_id, hour, workspace_id)
    SELECT ${flow.id}::int, ${card.id}::int, x, ${job.hour}::int, ${board.workspaceId}::int FROM unnest(${people.map(p => p.id)}::int[]) AS x
    ON CONFLICT DO NOTHING
    RETURNING user_id`;
  const mine = new Set(claimed.map(r => r.user_id));
  const todo = people.filter(p => mine.has(p.id));
  if (todo.length === 0) return {sent: 0};
  const giveBack = (ids: number[]) =>
    ids.length
      ? db.$executeRaw`DELETE FROM flow_email_sends WHERE flow_id = ${flow.id}::int AND card_id = ${card.id}::int AND hour = ${job.hour}::int AND user_id IN (${Prisma.join(ids)})`
      : Promise.resolve(0);
  // The daily cap for the workspace: what is not granted is dropped (and its claims given back).
  const day = dayOf(deps.now ?? new Date());
  const granted = await reserveFlowEmails(db, board.workspaceId, day, todo.length);
  const go = todo.slice(0, granted);
  const dropped = todo.slice(granted);
  if (dropped.length) {
    await giveBack(dropped.map(p => p.id));
    console.warn(`[flow-mail] workspace ${board.workspaceId} reached its daily flow mail cap (${FLOW_EMAILS_PER_DAY}); ${dropped.length} not sent (flow ${flow.id})`);
  }
  const link = `${origin}/app/b/${board.id}/c/${card.id}`;
  const health = new EmailHealth();
  let sent = 0;
  let retry = false;
  const unsent: number[] = [];
  try {
    for (const [i, person] of go.entries()) {
      if (retry) {
        unsent.push(...go.slice(i).map(p => p.id));
        break;
      }
      const mail = renderFlowEmail({
        subject: action.subject, body: action.body, flowName: flow.name, card: card.title, list: card.lane.name, board: card.board.name,
        link, appLink: `${origin}/app/`, locale: person.locale,
      });
      const result = await deliver({to: person.email, ...mail, idempotencyKey: emailKey(flow.id, card.id, person.id, job.hour), tag: 'flow-email'}, deps.send);
      health.see(result);
      if (result.outcome === 'sent' || result.outcome === 'skip') {
        sent++;
        continue;
      }
      if (result.outcome === 'retry' || result.outcome === 'stop') {
        unsent.push(person.id);
        if (result.outcome === 'retry') retry = true;
        else {
          unsent.push(...go.slice(i + 1).map(p => p.id));
          break;
        }
        continue;
      }
      // Refused for good: settled, never retried. Ids only, never the address.
      console.warn('[flow-mail] not delivered', flow.id, person.id, result.problem ?? result.outcome);
    }
  } finally {
    if (unsent.length) {
      await giveBack(unsent);
      await releaseFlowEmails(db, board.workspaceId, day, unsent.length);
    }
    await health.flush(db);
  }
  if (retry) throw new Error('Some flow emails were not accepted yet; trying again later.');
  return {sent};
}
