import {Prisma, type PrismaClient} from '../generated/prisma/client';
import {cache, userKey} from '../platform/cache';
import {config} from '../platform/config';

/**
 * Soft per-user rate limits on the Site Cache (no table, no migration), a counter per user, name and window.
 *
 * LIMITATION: the Site Cache offers get/set/del only, no atomic increment, so read-then-write can lose
 * a count under a burst (a few extra requests slip through) and everything fails open when the cache is
 * unreachable. Fine as a cost/abuse guard; NOT a security boundary. Switch to an atomic `incr` if the
 * platform ever adds one.
 */

const key = (userId: number, name: string, windowSec: number) => userKey(userId, `rl:${name}:${Math.floor(Date.now() / (windowSec * 1000))}`);

/** Hits so far in the current window. */
export async function softCount(userId: number, name: string, windowSec: number): Promise<number> {
  return (await cache.get<number>(key(userId, name, windowSec))) ?? 0;
}

/** Records one hit (the key lives a little past its window; TTL is at least the cache's 60 s minimum). */
export async function softHit(userId: number, name: string, windowSec: number): Promise<void> {
  const k = key(userId, name, windowSec);
  const used = (await cache.get<number>(k)) ?? 0;
  await cache.set(k, used + 1, Math.max(60, windowSec));
}

/** True when over `max` for this window; otherwise counts this call (one cache read, one write). */
export async function softLimited(userId: number, name: string, max: number, windowSec: number): Promise<boolean> {
  const k = key(userId, name, windowSec);
  const used = (await cache.get<number>(k)) ?? 0;
  if (used >= max) return true;
  await cache.set(k, used + 1, Math.max(60, windowSec));
  return false;
}

/** softLimited() for `n` calls at once: how many of them fit (0..n), counted with ONE cache read and ONE write. */
export async function softTake(userId: number, name: string, max: number, windowSec: number, n: number): Promise<number> {
  if (n <= 0) return 0;
  const k = key(userId, name, windowSec);
  const used = (await cache.get<number>(k)) ?? 0;
  const take = Math.max(0, Math.min(n, max - used));
  if (take > 0) await cache.set(k, used + take, Math.max(60, windowSec));
  return take;
}

/**
 * The same soft limit for callers who are not signed in, keyed by their address (Cloudflare's `cf-connecting-ip`),
 * hashed with the site secret so the raw address is never a cache key. Same LIMITATION as above: a cost guard only.
 */
export async function ipLimited(ip: string | undefined, name: string, max: number, windowSec: number): Promise<boolean> {
  const bytes = new TextEncoder().encode(`${config.jwtSecret ?? ''}|soft-ip|${ip ?? 'local'}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  // 16 hex digits: the Site Cache refuses a longer hex segment as token-like, which would switch the limit off.
  const hash = Array.from(digest.slice(0, 8), b => b.toString(16).padStart(2, '0')).join('');
  const k = `rl:ip:${name}:${hash}:${Math.floor(Date.now() / (windowSec * 1000))}`;
  const used = (await cache.get<number>(k)) ?? 0;
  if (used >= max) return true;
  await cache.set(k, used + 1, Math.max(60, windowSec));
  return false;
}

/**
 * softLimited() split in two, for a route that wants the cache read beside its own first read and the write after
 * its answer: `limited` is true when over `max` (nothing to record then); otherwise `record()` counts this call
 * (hand it to `afterResponse`). Same key, window and TTL as softLimited().
 */
export async function softCheck(
  userId: number,
  name: string,
  max: number,
  windowSec: number
): Promise<{limited: boolean; record: () => Promise<void>}> {
  const k = key(userId, name, windowSec);
  const used = (await cache.get<number>(k)) ?? 0;
  return {
    limited: used >= max,
    record: async () => {
      await cache.set(k, used + 1, Math.max(60, windowSec));
    },
  };
}

/**
 * An EXACT per-user limit that holds under a parallel burst (API-3 / MAP-11), for writes and costly reads that must not
 * slip past their cap. True when over `max` in the last `windowSec` seconds; otherwise this call is counted.
 *
 * One short transaction: a transaction-scoped advisory lock per user and name, then ONE statement that inserts this
 * call's row only while fewer than `max` rows sit in the window. The lock makes concurrent calls of the same person
 * take turns, and the statement after it sees every row they committed, so a burst of 40 gets exactly `max` through.
 * The rows live in `login_attempts` (the site's rate-limit table: kind `rl:<name>`, the user as a hash in `ip_hash`),
 * swept after a day with the sign-in rows (jobs/sweeps.ts); the auth core never counts these kinds.
 *
 * Costs a billed transaction per call: keep it for limits that guard something worth more than that (a message other
 * people receive, an edit that every open chat reloads, a costly search), not for cheap idempotent writes.
 */
export async function dbLimited(db: PrismaClient, userId: number, name: string, max: number, windowSec: number): Promise<boolean> {
  const kind = `rl:${name}`.slice(0, 16);
  const subject = await userSubject(userId);
  const since = new Date(Date.now() - windowSec * 1000);
  const [, taken] = await db.$transaction([
    db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${kind}|${userId}`}, 0))`,
    db.$queryRaw<{id: bigint}[]>`
      INSERT INTO login_attempts (kind, ip_hash, succeeded, created_at)
      SELECT ${kind}, ${subject}, true, ${new Date()}::timestamp
      WHERE (SELECT count(*) FROM (
        SELECT 1 FROM login_attempts WHERE kind = ${kind} AND ip_hash = ${subject} AND created_at > ${since}::timestamp LIMIT ${max}
      ) recent) < ${max}
      RETURNING id`,
  ]);
  return taken.length === 0;
}

/**
 * Transaction-scoped advisory locks on named keys (`'<what>|<id>'`), all taken by ONE statement, left to right, for the
 * rest of the transaction. The shared way to make a cap hold under a parallel burst when the count lives in the
 * feature's own table (DATA-4 invite emails, API-4 comments): lock, count, insert, all in the same transaction, so
 * every request that waited on the lock sees the rows the ones before it committed.
 *
 * Keys are hashed with `hashtextextended` into the one-bigint lock space (never the two-int one the routes' numeric
 * locks use). Deadlock-free only when every caller takes its keys in the same order: callers list them broad to
 * narrow (a target address before an inviter) and take them AFTER any per-workspace lock and BEFORE a board lock.
 */
export async function lockNamed(tx: Pick<Prisma.TransactionClient, '$executeRaw'>, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await tx.$executeRaw`SELECT ${Prisma.join(keys.map(k => Prisma.sql`pg_advisory_xact_lock(hashtextextended(${k}, 0))`))}`;
}

/** The user as a 64-hex value for `login_attempts.ip_hash` (not a secret: it only keys the user's own count). */
async function userSubject(userId: number): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`rl-user|${userId}`)));
  return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
}
