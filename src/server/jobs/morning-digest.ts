import type {PrismaClient} from '../../generated/prisma/client';
import {config} from '../../platform/config';
import {frozenWorkspaces} from '../entitlements';
import {renderLocalizedDigestEmail} from '../mail/digest-templates';
import {deliver, EmailHealth, type Send} from '../mail/deliver';
import {MAIL_CONCURRENCY, runPool} from '../mail/pool';

/**
 * MORNING DIGEST: the job behind the schedule `morning-digest` (every 15 minutes, OPS-4) (background.json). One message per person
 * per day: what is due today, what is overdue, and the mentions and assignments they have not read.
 *
 * DESIGN
 *  - Opt-in, default OFF. The person picks a LOCAL hour 5 to 12 in Settings > Notifications (`user_profiles.digest_hour`,
 *    CHECK in the migration) and their browser's IANA time zone is stored with it (`digest_tz`, checked when saved).
 *    No stored zone reads as UTC. The profile's `timezone` column is not used: nothing sets it.
 *  - A person is DUE when their local hour is at least the chosen hour (and at most `LATEST_HOUR`, so a digest never
 *    arrives in the evening) and they have not been handled for their local day (`digest_last_on`). The local hour and
 *    day are worked out here with Intl (an unknown zone falls back to UTC), not in SQL, so a bad zone can never break
 *    a whole page.
 *  - ONE SQL statement per page of people does everything and is atomic: it CLAIMS the day (`UPDATE ... digest_last_on`),
 *    reads the content for the people it claimed, and inserts the `digest` notification (kind `digest`, no board, no
 *    card, system actor) plus its numbers (`digests`). A run that overlaps, or runs twice, claims nothing the second
 *    time. A person with nothing to say has the day claimed and gets NO notification: an empty digest is never made.
 *  - CONTENT (only for cards and notifications the person may still see: active workspace member, a seat on a private
 *    board, only the owner on a personal Inbox, board and workspace not archived, workspace not read-only):
 *      due today    = their cards (assigned or followed, not done, not archived) due on their local day and not overdue yet;
 *      overdue      = the same, past due by the app's one rule (CODE-3: a due time that has passed, else a due day before the local day), due in the 90 days before it (older ones are stale, not "stuck"), and the oldest 5 are listed;
 *      mentions     = their unread `mentioned`, `message_mention` and `assigned` notifications newer than the last digest
 *                     (at most 7 days back), in boards and chats they can still reach.
 *    The notification carries counts and up to 15 card ids (oldest overdue first, then due today). NEVER a title, a
 *    name or an address: the bell and My Day show the details to the person who may see them.
 *  - The notification sits in the workspace where most of the items are (ties: the lowest id).
 *  - EMAIL: only for someone who also turned notification emails on (`email_notify_mode` digest or immediate), still
 *    has the digest on (both re-read right before the batch is mailed), and is active and verified. Through the
 *    platform's email (src/server/mail/deliver.ts), transactional. One email per person per day with COUNTS only (no
 *    names, titles or addresses), in the person's language, with a settings link to turn it off; idempotency key
 *    `digest-<user>-<day>`. Sent MAIL_CONCURRENCY at a time right after each batch is
 *    made; a busy answer is tried again in the same run after a short bounded wait (`RETRY_WAITS_MS`). Email not set up,
 *    no emails left or today's limit: no more sends this run, the claim is given back (RETRY_HOURS), and the owner
 *    sees why on /dashboard. No new batch
 *    is started after `MAKE_BUDGET_MS` and no send after `SEND_DEADLINE_MS`, so the run ends inside the 60 s job limit.
 *    People not reached stay unclaimed and are picked up by the next run.
 *    DURABLE (OPS-6): `digests.emailed_at` is set when the email is sent, or when it is settled that none goes out
 *    (not opted in, or unverified). Each send CLAIMS the row first
 *    (`emailed_at IS NULL` -> now), so no digest is ever mailed twice; a send that fails gives the claim back. Each run
 *    first re-sends up to `RETRY_MAX` digests made in the last `RETRY_HOURS` hours whose email did not go out.
 *  - BOUNDED: only people who are DUE now are read: the time zones in use are read once (at most `MAX_ZONES`), their
 *    local hour and day worked out here, and the people query keeps those whose hour has come and whose day is not yet
 *    claimed (keyset on the user id, 200 a page, at most `MAX_PEOPLE_SCAN` per run). People already handled today
 *    are never read again, so the run never restarts from the same low ids (OPS-12): whoever it did not reach is the
 *    first read of the next run. Due people are handled `BATCH` at a time (one statement per batch).
 */
export const MORNING_DIGEST_LIST = 'morning-digest';
export const MIN_HOUR = 5;
export const MAX_HOUR = 12;
/** A digest is never made after this local hour: a morning digest in the evening is noise. */
export const LATEST_HOUR = 14;
export const PEOPLE_PAGE = 200;
export const MAX_PEOPLE_SCAN = 5000;
export const BATCH = 50;
export const RUN_BUDGET_MS = 40_000;
/** No new batch of digests is made after this: the time left goes to their emails. */
export const MAKE_BUDGET_MS = 25_000;
/** No email send starts after this (the job limit is 60 s). */
export const SEND_DEADLINE_MS = 48_000;
/** Waits before trying a send again that the platform answered busy (or that timed out). */
export const RETRY_WAITS_MS = [1_000, 3_000] as const;
/** A digest whose email failed is tried again by later runs for this long after it was made. */
export const RETRY_HOURS = 6;
/** The most failed digest emails one run tries again (before making new digests). */
export const RETRY_MAX = 100;
/** The most distinct time zones read in one run (IANA has about 600). */
export const MAX_ZONES = 1000;
/** Overdue cards older than this many days are not "stuck", they are forgotten: not counted. */
export const OVERDUE_DAYS = 90;
/** Mentions older than this are never counted, even for a first digest. */
export const MENTION_DAYS = 7;
const DAY = 86_400_000;

export type DigestResult = {scanned: number; due: number; made: number; emailed: number; unsent: number};

export interface DigestDeps {
  send?: Send;
  sleep?: (ms: number) => Promise<void>;
  /** The clock the run budget is measured on (tests). */
  clock?: () => number;
  /** Smaller scan bounds (tests). */
  maxScan?: number;
  page?: number;
}

/** Pure: is `tz` a time zone Intl knows? */
export function validTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz === '' || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', {timeZone: tz});
    return true;
  } catch {
    return false;
  }
}

/** Pure: the local calendar day (`YYYY-MM-DD`) and hour (0 to 23) at `now` in `tz` (UTC when the zone is unknown). */
export function localParts(now: Date, tz: string | null): {day: string; hour: number} {
  const zone = tz && validTimeZone(tz) ? tz : 'UTC';
  const parts = new Intl.DateTimeFormat('en-US', {timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'}).formatToParts(now);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  const hour = Number(get('hour'));
  return {day: `${get('year')}-${get('month')}-${get('day')}`, hour: hour === 24 ? 0 : hour};
}

/** Pure: is this person due a digest now? `lastOn` is the local day last handled (`YYYY-MM-DD`) or null. */
export function digestDue(opts: {hour: number | null; tz: string | null; lastOn: string | null}, now: Date): {due: boolean; day: string} {
  const local = localParts(now, opts.tz);
  if (opts.hour === null || opts.hour < MIN_HOUR || opts.hour > MAX_HOUR) return {due: false, day: local.day};
  if (opts.lastOn !== null && opts.lastOn >= local.day) return {due: false, day: local.day};
  return {due: local.hour >= opts.hour && local.hour <= LATEST_HOUR, day: local.day};
}

type Person = {user_id: number; digest_hour: number | null; digest_tz: string | null; last_on: string | null; sent_at: Date | null};
export type Made = {user_id: number; due: number; overdue: number; mentions: number; day: string};

export async function runMorningDigest(db: PrismaClient, now: Date = new Date(), deps: DigestDeps = {}): Promise<DigestResult> {
  const health = new EmailHealth();
  try {
    return await runDigest(db, now, deps, health);
  } finally {
    // ONE statement at most: the owner's /dashboard notice (email not set up, …), or clearing it after a send went.
    await health.flush(db);
  }
}

async function runDigest(db: PrismaClient, now: Date, deps: DigestDeps, health: EmailHealth): Promise<DigestResult> {
  const clock = deps.clock ?? (() => Date.now());
  const started = clock();
  const result: DigestResult = {scanned: 0, due: 0, made: 0, emailed: 0, unsent: 0};
  const frozenMemo = new Map<number, boolean>();
  const mentionFloor = now.getTime() - MENTION_DAYS * DAY;
  const mailer = digestMailer(db, deps, started, clock, health);

  // OPS-6: the emails earlier runs could not send, first (bounded; partial index digests_unsent_idx).
  const unsent = await db.$queryRaw<Made[]>`
    SELECT d.user_id, d.due_count AS due, d.overdue_count AS overdue, d.mention_count AS mentions, d.day::text AS day
    FROM digests d JOIN notifications n ON n.id = d.notification_id
    WHERE d.emailed_at IS NULL AND n.created_at > ${new Date(now.getTime() - RETRY_HOURS * 3600_000)}
    ORDER BY d.notification_id
    LIMIT ${RETRY_MAX}`;
  if (unsent.length > 0) {
    const mailed = await mailer(unsent);
    result.emailed += mailed.sent;
    result.unsent += mailed.unsent;
  }

  // The zones in use, and which of them are inside the morning window now (an unknown zone reads as UTC, as before).
  const zoneRows = await db.$queryRaw<{tz: string}[]>`
    SELECT DISTINCT COALESCE(p.digest_tz, '') AS tz FROM user_profiles p WHERE p.digest_hour IS NOT NULL LIMIT ${MAX_ZONES}`;
  const zones = zoneRows
    .map(({tz}) => ({tz, ...localParts(now, tz || null)}))
    .filter(z => z.hour >= MIN_HOUR && z.hour <= LATEST_HOUR);
  if (zones.length === 0) return result;
  const tzs = zones.map(z => z.tz);
  const hours = zones.map(z => z.hour);
  const days = zones.map(z => z.day);

  const maxScan = deps.maxScan ?? MAX_PEOPLE_SCAN;
  const pageSize = deps.page ?? PEOPLE_PAGE;
  let cursor = 0;
  while (result.scanned < maxScan && clock() - started < MAKE_BUDGET_MS) {
    // One query per page: opted-in people whose hour has come in their zone and whose local day is not claimed yet.
    const people = await db.$queryRaw<Person[]>`
      SELECT p.user_id, p.digest_hour::int AS digest_hour, p.digest_tz, p.digest_last_on::text AS last_on, p.digest_sent_at AS sent_at
      FROM user_profiles p
      JOIN unnest(${tzs}::text[], ${hours}::int[], ${days}::date[]) AS z(tz, local_hour, local_day) ON COALESCE(p.digest_tz, '') = z.tz
      JOIN users u ON u.id = p.user_id AND u.status = 'active'
      WHERE p.digest_hour IS NOT NULL AND p.digest_hour <= z.local_hour
        AND (p.digest_last_on IS NULL OR p.digest_last_on < z.local_day)
        AND p.user_id > ${cursor}::int
      ORDER BY p.user_id
      LIMIT ${pageSize}`;
    if (people.length === 0) break;
    result.scanned += people.length;
    cursor = people[people.length - 1]!.user_id;
    const due = people
      .map(p => ({p, d: digestDue({hour: p.digest_hour, tz: p.digest_tz, lastOn: p.last_on}, now)}))
      .filter(x => x.d.due);
    result.due += due.length;
    for (let i = 0; i < due.length && clock() - started < MAKE_BUDGET_MS; i += BATCH) {
      const batch = due.slice(i, i + BATCH);
      let made: Made[] = [];
      try {
        made = await makePage(db, batch, now, mentionFloor, frozenMemo);
      } catch (error) {
        // The message only. The statement is atomic, so nothing of this batch was claimed: the next run tries again.
        console.error(`morning-digest batch after user ${cursor}: ${(error as Error).message}`);
      }
      result.made += made.length;
      // Mail this batch now, before making the next one, so every digest made gets its send attempt inside the run.
      const mailed = await mailer(made);
      result.emailed += mailed.sent;
      result.unsent += mailed.unsent;
    }
    if (people.length < pageSize) break;
  }
  if (result.unsent > 0) console.warn(`[morning-digest] ${result.unsent} digest email(s) not accepted by the platform's email this run`);
  return result;
}

/** Most workspaces one batch of people is checked against (bounds the read; see `openIn`). */
const MAX_BATCH_WORKSPACES = 2000;

/**
 * The live workspaces of these people whose plan lets jobs make things (not read-only): ONE bounded read of the
 * workspaces, then ONE entitlements read per 500 of them not already in `memo`. The digest only counts these
 * workspaces, so one beyond the bound (a pathological membership count) is left out rather than let through.
 */
async function openIn(db: PrismaClient, userIds: number[], memo: Map<number, boolean>): Promise<number[]> {
  const rows = await db.$queryRaw<{workspace_id: number}[]>`
    SELECT DISTINCT m.workspace_id
    FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id AND w.archived_at IS NULL
    WHERE m.user_id = ANY(${userIds}::int[])
    ORDER BY m.workspace_id
    LIMIT ${MAX_BATCH_WORKSPACES}`;
  const ids = rows.map(r => r.workspace_id);
  const frozen = await frozenWorkspaces(db, ids, memo);
  return ids.filter(id => !frozen.has(id));
}

/**
 * Claim the day for these people and make the digests of those who have something to say, in ONE statement.
 * Returns who got one, with the counts (for the email).
 */
async function makePage(db: PrismaClient, batch: {p: Person; d: {day: string}}[], now: Date, mentionFloor: number, memo: Map<number, boolean>): Promise<Made[]> {
  const ids = batch.map(x => x.p.user_id);
  const days = batch.map(x => x.d.day);
  const since = batch.map(x => new Date(Math.max(x.p.sent_at?.getTime() ?? 0, mentionFloor)).toISOString());
  const open = await openIn(db, ids, memo);
  const nowIso = now.toISOString();
  return db.$queryRaw<Made[]>`
    WITH input AS (
      SELECT * FROM unnest(${ids}::int[], ${days}::date[], ${since}::timestamptz[]) AS t(user_id, local_day, since)
    ),
    claimed AS (
      UPDATE user_profiles p SET digest_last_on = i.local_day, digest_sent_at = ${nowIso}::timestamptz
      FROM input i JOIN users u ON u.id = i.user_id AND u.status = 'active'
      WHERE p.user_id = i.user_id AND p.digest_hour IS NOT NULL
        AND (p.digest_last_on IS NULL OR p.digest_last_on < i.local_day)
      RETURNING p.user_id, i.local_day, i.since
    ),
    people AS (
      SELECT m.card_id, m.user_id FROM card_members m JOIN claimed cl ON cl.user_id = m.user_id
      UNION
      SELECT w.card_id, w.user_id FROM card_watchers w JOIN claimed cl ON cl.user_id = w.user_id
    ),
    items AS (
      SELECT cl.user_id, c.id AS card_id, c.workspace_id, c.due_date, cl.local_day, o.late,
        row_number() OVER (PARTITION BY cl.user_id, o.late ORDER BY c.due_date, c.due_at, c.id) AS rn
      FROM people p
      JOIN claimed cl ON cl.user_id = p.user_id
      JOIN cards c ON c.id = p.card_id AND c.archived_at IS NULL AND c.completed_at IS NULL
        AND c.due_date IS NOT NULL AND c.due_date <= cl.local_day AND c.due_date >= cl.local_day - ${OVERDUE_DAYS}::int
      -- CODE-3: the one overdue rule (src/app/due.ts isOverdue): a card with a due TIME is overdue once it has passed,
      -- a date-only card from the day after its due day. Everything else here is due today.
      CROSS JOIN LATERAL (SELECT COALESCE(c.due_at < ${nowIso}::timestamptz, c.due_date < cl.local_day) AS late) o
      JOIN boards b ON b.id = c.board_id AND b.workspace_id = c.workspace_id AND b.archived_at IS NULL
      JOIN workspaces w ON w.id = c.workspace_id AND w.archived_at IS NULL AND w.id = ANY(${open}::int[])
      JOIN workspace_members m ON m.workspace_id = c.workspace_id AND m.user_id = cl.user_id
      WHERE (b.inbox_of IS NULL OR b.inbox_of = cl.user_id)
        AND (b.visibility <> 'private' OR m.role IN ('owner', 'admin')
             OR EXISTS (SELECT 1 FROM board_members bm WHERE bm.board_id = b.id AND bm.user_id = cl.user_id))
    ),
    card_sum AS (
      SELECT user_id,
        (count(*) FILTER (WHERE NOT late))::int AS due,
        (count(*) FILTER (WHERE late))::int AS overdue,
        array_agg(card_id ORDER BY (NOT late), due_date, card_id)
          FILTER (WHERE (late AND rn <= 5) OR (NOT late AND rn <= 10)) AS cards
      FROM items GROUP BY user_id
    ),
    mentions AS (
      SELECT n.user_id, n.workspace_id
      FROM notifications n
      JOIN claimed cl ON cl.user_id = n.user_id
      JOIN workspaces w ON w.id = n.workspace_id AND w.archived_at IS NULL AND w.id = ANY(${open}::int[])
      JOIN workspace_members m ON m.workspace_id = n.workspace_id AND m.user_id = n.user_id
      WHERE n.read_at IS NULL AND n.kind IN ('mentioned', 'message_mention', 'assigned') AND n.created_at > cl.since
        AND (n.board_id IS NULL OR EXISTS (
          SELECT 1 FROM boards b
          WHERE b.id = n.board_id AND b.workspace_id = n.workspace_id AND b.archived_at IS NULL
            AND (b.inbox_of IS NULL OR b.inbox_of = n.user_id)
            AND (b.visibility <> 'private' OR m.role IN ('owner', 'admin')
                 OR EXISTS (SELECT 1 FROM board_members bm WHERE bm.board_id = b.id AND bm.user_id = n.user_id))))
        AND (n.conversation_id IS NULL OR EXISTS (
          SELECT 1 FROM conversations cv
          WHERE cv.id = n.conversation_id AND cv.workspace_id = n.workspace_id
            AND (cv.kind = 'channel'
              OR (cv.kind = 'board' AND cv.board_id IS NOT NULL AND EXISTS (
                    SELECT 1 FROM boards b2
                    WHERE b2.id = cv.board_id AND b2.workspace_id = n.workspace_id AND b2.archived_at IS NULL
                      AND (b2.inbox_of IS NULL OR b2.inbox_of = n.user_id)
                      AND (b2.visibility <> 'private' OR m.role IN ('owner', 'admin')
                           OR EXISTS (SELECT 1 FROM board_members bm2 WHERE bm2.board_id = b2.id AND bm2.user_id = n.user_id))))
              OR (cv.kind NOT IN ('channel', 'board')
                  AND EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = cv.id AND cm.user_id = n.user_id)))))
    ),
    mention_sum AS (SELECT user_id, count(*)::int AS c FROM mentions GROUP BY user_id),
    spread AS (
      SELECT user_id, workspace_id, count(*) AS c FROM items GROUP BY user_id, workspace_id
      UNION ALL
      SELECT user_id, workspace_id, count(*) AS c FROM mentions GROUP BY user_id, workspace_id
    ),
    best AS (
      SELECT DISTINCT ON (user_id) user_id, workspace_id
      FROM (SELECT user_id, workspace_id, sum(c) AS total FROM spread GROUP BY user_id, workspace_id) s
      ORDER BY user_id, total DESC, workspace_id
    ),
    summary AS (
      SELECT cl.user_id, cl.local_day, COALESCE(cs.due, 0) AS due, COALESCE(cs.overdue, 0) AS overdue,
        COALESCE(ms.c, 0) AS mentions, COALESCE(cs.cards, ARRAY[]::int[]) AS cards, bt.workspace_id
      FROM claimed cl
      JOIN best bt ON bt.user_id = cl.user_id
      LEFT JOIN card_sum cs ON cs.user_id = cl.user_id
      LEFT JOIN mention_sum ms ON ms.user_id = cl.user_id
    ),
    notif AS (
      INSERT INTO notifications (user_id, workspace_id, kind, actor_id, board_id, card_id)
      SELECT user_id, workspace_id, 'digest', NULL, NULL, NULL FROM summary
      RETURNING id, user_id
    ),
    made AS (
      INSERT INTO digests (notification_id, user_id, day, due_count, overdue_count, mention_count, card_ids)
      SELECT nf.id, s.user_id, s.local_day, s.due, s.overdue, s.mentions, to_jsonb(s.cards)
      FROM notif nf JOIN summary s ON s.user_id = nf.user_id
      ON CONFLICT (user_id, day) DO NOTHING
      RETURNING user_id
    )
    SELECT s.user_id, s.due::int AS due, s.overdue::int AS overdue, s.mentions::int AS mentions, s.local_day::text AS day
    FROM summary s JOIN made ON made.user_id = s.user_id`;
}

/**
 * Pure: the email for one digest, in the person's language (PRIV-7). Counts only: no names, titles or addresses go in.
 * `link` is My Day in the app; the settings link (to turn it off) is worked out from it.
 */
export function renderDigestEmail(
  counts: {due: number; overdue: number; mentions: number},
  link: string,
  locale?: string | null,
): {subject: string; text: string; html: string} {
  return renderLocalizedDigestEmail(counts, {myDay: link, settings: settingsLink(link)}, locale);
}

/** `https://site/app/settings/notifications` from the My Day link. */
function settingsLink(link: string): string {
  try {
    return `${new URL(link).origin}/app/settings/notifications`;
  } catch {
    return link;
  }
}

/**
 * The mailer of one run: mails the people of one batch, MAIL_CONCURRENCY at a time, each with up to `RETRY_WAITS_MS.length` more
 * tries after a busy answer. Who gets one is read at send time (still active and verified, notification emails on,
 * digest still on). After a `stop` answer (email not set up, no emails left, today's limit) it sends nothing more this
 * run. What the run saw is saved for the owner's notice once, by the caller (`health`).
 */
export function digestMailer(db: PrismaClient, deps: DigestDeps, started: number, clock: () => number, health: EmailHealth = new EmailHealth()) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const origin = config.siteUrl?.replace(/\/+$/, '') ?? null;
  let stopped = false;
  return async (made: Made[]): Promise<{sent: number; unsent: number}> => {
    if (!origin || made.length === 0) return {sent: 0, unsent: 0};
    const ids = made.map(m => m.user_id);
    const recipients = await db.$queryRaw<{id: number; email: string; locale: string | null}[]>`
      SELECT u.id, u.email, p.locale
      FROM users u JOIN user_profiles p ON p.user_id = u.id
      WHERE u.id = ANY(${ids}::int[]) AND u.status = 'active' AND u.email_verified_at IS NOT NULL
        AND p.email_notify_mode IN ('digest', 'immediate') AND p.digest_hour IS NOT NULL
      ORDER BY u.id`;
    const to = recipients;
    const toIds = new Set(to.map(r => r.id));
    // Settled: everyone else in this batch gets no email for this digest (never retried).
    const settled = made.filter(m => !toIds.has(m.user_id));
    if (settled.length > 0) {
      await db.$executeRaw`
        UPDATE digests d SET emailed_at = now()
        FROM unnest(${settled.map(m => m.user_id)}::int[], ${settled.map(m => m.day)}::date[]) AS x(user_id, day)
        WHERE d.user_id = x.user_id AND d.day = x.day AND d.emailed_at IS NULL`;
    }
    const byId = new Map(made.map(m => [m.user_id, m]));
    const link = `${origin}/app/my-day`;
    let sent = 0;
    let unsent = 0;
    // OPS-4: MAIL_CONCURRENCY sends at a time (it was one at a time, ~100-250 people an hourly run). Each row is still
    // claimed alone right before its send, so no digest is mailed twice by overlapping or repeated runs.
    const work = to.filter(r => byId.has(r.id));
    const {skipped} = await runPool(work, MAIL_CONCURRENCY, () => !stopped && clock() - started < SEND_DEADLINE_MS, async r => {
      const m = byId.get(r.id)!;
      // Claim the row: a digest whose email went out (or is going out in another run) is never sent again.
      const claimed = await db.$queryRaw<{at: Date}[]>`
        UPDATE digests SET emailed_at = now() WHERE user_id = ${r.id}::int AND day = ${m.day}::date AND emailed_at IS NULL
        RETURNING emailed_at AS at`;
      if (claimed.length === 0) return;
      const mail = renderDigestEmail(m, link, r.locale);
      const message = {to: r.email, ...mail, idempotencyKey: `digest-${r.id}-${m.day}`, tag: 'morning-digest'};
      let out = await deliver(message, deps.send);
      for (const wait of RETRY_WAITS_MS) {
        if (out.outcome !== 'retry' || clock() - started + wait >= SEND_DEADLINE_MS) break;
        await sleep(wait);
        out = await deliver(message, deps.send);
      }
      health.see(out);
      if (out.outcome === 'stop') stopped = true;
      if (out.outcome === 'sent') sent++;
      else {
        unsent++;
        // Give the claim back: a later run tries again (within RETRY_HOURS). One refused for good (`failed`, or a trial
        // recipient: `skip`) is not tried again.
        if (out.outcome === 'retry' || out.outcome === 'stop') {
          await db.$executeRaw`
            UPDATE digests SET emailed_at = NULL WHERE user_id = ${r.id}::int AND day = ${m.day}::date AND emailed_at = ${claimed[0]!.at}`;
        }
        // The user id and the problem only, never the address.
        console.warn('[morning-digest] mail not delivered', r.id, out.problem ?? out.outcome);
      }
    });
    // Not started before SEND_DEADLINE_MS: never claimed, the next run sends them (RETRY_HOURS).
    unsent += skipped;
    return {sent, unsent};
  };
}
