import type {PrismaClient} from '../generated/prisma/client';
import {EMAIL_LINK_TOKEN_MAX} from '../lib/unsubscribe-link';
import {constantTimeEqual, fromBase64Url, sha256Hex, toBase64Url, toHex, utf8} from '../platform/auth/encoding';
import {config} from '../platform/config';
import {emailKey} from './email-key';
import {unsubscribeHeaders, unsubscribeUrls} from './mail/unsubscribe';

/**
 * PRIV-3: "Don't email me again". An address on `email_suppressions` gets NO email from this site's own senders again:
 * invites (jobs/invite-email.ts), access-approved emails (jobs/access-request-email.ts), notification emails
 * (jobs/notification-email.ts) and the morning digest (jobs/morning-digest.ts). Account emails (sign-in codes, password
 * reset) are the platform's and are not affected.
 *
 * Only a keyed hash of the address is kept: HMAC-SHA256 over a purpose string and the trimmed, lower-cased address.
 * OPS-3: keyed with the site's own email key (email-key.ts), which a `JWT_SECRET` rotation does not change. Rows and
 * links made before that were keyed with `JWT_SECRET` (the plain SHA-256 when the site had no secret): every lookup
 * also tries that "legacy" hash, and a row found only by it is re-keyed on the spot.
 *
 * The link (kind `all`) carries `x<hash>.<signature>`: an HMAC over a purpose string and the hash. It needs no sign-in
 * and does not expire, and it can do one thing: put that address on the list. Its reader sees nothing of the address.
 * It is served by routes/email-unsubscribe.ts on the same URLs as the other unsubscribe links.
 *
 * A signed-in, verified person who switches an email back on in Settings takes their own `unsubscribed` row off
 * (PRIV-2, `liftOwnUnsubscribe`); a bounce or a complaint stays, and Settings says so (`suppressionOf`).
 */
export type SuppressionReason = 'unsubscribed' | 'bounced' | 'complained';
const HASH_PURPOSE = 'lanefold:email-suppress-hash:v1';
const TOKEN_PURPOSE = 'lanefold:email-suppress:v1';
const TOKEN_RE = /^x([0-9a-f]{64})\.([A-Za-z0-9_-]{43})$/;
/** `x` + 64 + `.` + 43 = 109 characters; the page and the route share EMAIL_LINK_TOKEN_MAX (SEC-1). */
export const SUPPRESSION_TOKEN_MAX = EMAIL_LINK_TOKEN_MAX;
/** At most this many addresses checked in one read. */
const MAX_CHECK = 500;

type Db = Pick<PrismaClient, 'emailSuppression' | '$executeRaw'>;

async function hmac(secret: string, text: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', utf8(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(text)));
}

/** The hash of an address under one key (the plain SHA-256 when there is none, as for the oldest rows). */
export async function suppressionHash(email: string, secret: string | null = config.jwtSecret): Promise<string> {
  const normal = email.trim().toLowerCase();
  return secret ? toHex(await hmac(secret, `${HASH_PURPOSE}:${normal}`)) : sha256Hex(`${HASH_PURPOSE}:${normal}`);
}

/** The keys in use: `current` makes new hashes and links; `legacy` (`JWT_SECRET`, before OPS-3) is only read. */
async function keys(): Promise<{current: string | null; legacy: string | null; hasKey: boolean}> {
  const key = await emailKey();
  return key ? {current: key, legacy: config.jwtSecret, hasKey: true} : {current: config.jwtSecret, legacy: null, hasKey: false};
}

/** The hash to store for an address now, and the older hash it may still be stored under (null when none). */
export async function addressHashes(email: string): Promise<{current: string; legacy: string | null}> {
  const k = await keys();
  const current = await suppressionHash(email, k.current);
  const legacy = k.hasKey ? await suppressionHash(email, k.legacy) : null;
  return {current, legacy: legacy === current ? null : legacy};
}

/** The link token for one address under one key, or `null` without a key. */
export async function suppressionToken(email: string, secret: string | null = config.jwtSecret): Promise<string | null> {
  if (!secret) return null;
  const hash = await suppressionHash(email, secret);
  return `x${hash}.${toBase64Url(await hmac(secret, `${TOKEN_PURPOSE}:${hash}`))}`;
}

/** The address hash a token stands for under one key, or `null` when it is malformed or its signature does not match. */
export async function readSuppressionToken(token: unknown, secret: string | null = config.jwtSecret): Promise<string | null> {
  if (!secret || typeof token !== 'string' || token.length > SUPPRESSION_TOKEN_MAX) return null;
  const m = TOKEN_RE.exec(token);
  if (!m) return null;
  const given = fromBase64Url(m[2]!);
  if (!given) return null;
  return constantTimeEqual(given, await hmac(secret, `${TOKEN_PURPOSE}:${m[1]}`)) ? m[1]! : null;
}

/** The address hash of a link token signed with the email key, or with `JWT_SECRET` (a link sent before OPS-3). */
export async function verifySuppressionToken(token: unknown): Promise<string | null> {
  if (typeof token !== 'string' || token.length > SUPPRESSION_TOKEN_MAX || !TOKEN_RE.test(token)) return null;
  const k = await keys();
  return (await readSuppressionToken(token, k.current)) ?? (k.legacy ? await readSuppressionToken(token, k.legacy) : null);
}

/** The body link and the RFC 8058 headers for one address, or `null` when tokens cannot be made. */
export async function suppressionLinkFor(origin: string, email: string): Promise<{page: string; headers: Record<string, string>} | null> {
  const token = await suppressionToken(email, (await keys()).current);
  if (!token) return null;
  const urls = unsubscribeUrls(origin, token);
  return {page: urls.page, headers: unsubscribeHeaders(urls.oneClick)};
}

/** Puts an address hash on the list (a repeat changes nothing). True when it was newly added. */
export async function suppress(db: Pick<PrismaClient, '$executeRaw'>, emailHash: string, reason: SuppressionReason): Promise<boolean> {
  const n = await db.$executeRaw`
    INSERT INTO email_suppressions (email_hash, reason) VALUES (${emailHash}, ${reason}) ON CONFLICT (email_hash) DO NOTHING`;
  return n > 0;
}

/**
 * Puts these addresses on the list under the current key: ONE statement. A bounce or a complaint replaces an
 * 'unsubscribed' row (so lifting an unsubscribe never lifts a bounce); a repeat changes nothing. Answers how many rows
 * were added or changed.
 */
export async function suppressAddresses(db: Pick<PrismaClient, '$executeRaw'>, emails: string[], reason: SuppressionReason): Promise<number> {
  const list = [...new Set(emails)].slice(0, MAX_CHECK);
  if (list.length === 0) return 0;
  const hashes = [...new Set(await Promise.all(list.map(async e => (await addressHashes(e)).current)))];
  return db.$executeRaw`
    INSERT INTO email_suppressions (email_hash, reason)
    SELECT h, ${reason} FROM unnest(${hashes}::text[]) AS h
    ON CONFLICT (email_hash) DO UPDATE SET reason = EXCLUDED.reason
    WHERE email_suppressions.reason = 'unsubscribed' AND EXCLUDED.reason <> 'unsubscribed'`;
}

/** Is this address hash on the list? */
export async function hashSuppressed(db: Pick<PrismaClient, 'emailSuppression'>, emailHash: string): Promise<boolean> {
  return (await db.emailSuppression.findUnique({where: {emailHash}, select: {emailHash: true}})) !== null;
}

/**
 * Moves rows found only under their legacy hash to the current one: ONE statement for all of them; a repeat, or a row
 * already there under the current hash, changes nothing. Best effort: the caller already has its answer.
 */
async function rekey(db: Pick<PrismaClient, '$executeRaw'>, pairs: {legacy: string; current: string}[]): Promise<void> {
  if (pairs.length === 0) return;
  try {
    await db.$executeRaw`
      WITH pairs AS (
        SELECT * FROM unnest(${pairs.map(p => p.legacy)}::text[], ${pairs.map(p => p.current)}::text[]) AS p(old_hash, new_hash)
      ), moved AS (
        DELETE FROM email_suppressions s USING pairs WHERE s.email_hash = pairs.old_hash
        RETURNING pairs.new_hash, s.reason, s.created_at
      )
      INSERT INTO email_suppressions (email_hash, reason, created_at)
      SELECT new_hash, reason, created_at FROM moved ON CONFLICT (email_hash) DO NOTHING`;
  } catch (error) {
    console.warn('[opt-out] re-key skipped', (error as Error).message);
  }
}

/** Why this address is on the list, or null when it is not. ONE read (under either key); a legacy row is re-keyed. */
export async function suppressionOf(db: Db, email: string): Promise<SuppressionReason | null> {
  const {current, legacy} = await addressHashes(email);
  const rows = await db.emailSuppression.findMany({
    where: {emailHash: {in: legacy ? [current, legacy] : [current]}},
    select: {emailHash: true, reason: true},
    take: 2,
  });
  if (rows.length === 0) return null;
  if (legacy && !rows.some(r => r.emailHash === current)) await rekey(db, [{legacy, current}]);
  // A bounce or a complaint wins over an unsubscribe when both rows are there.
  const reasons = rows.map(r => r.reason as SuppressionReason);
  return reasons.find(r => r !== 'unsubscribed') ?? reasons[0]!;
}

/** Is this address on the list (under either key)? */
export async function isSuppressed(db: Db, email: string): Promise<boolean> {
  return (await suppressionOf(db, email)) !== null;
}

/**
 * PRIV-2: the person switched an email back on in Settings, signed in with this (verified) address: their own
 * "Don't email me again" goes. A bounce or a complaint stays (the address does not take mail, or they marked it spam).
 * True when a row was removed.
 */
export async function liftOwnUnsubscribe(db: Pick<PrismaClient, 'emailSuppression'>, email: string): Promise<boolean> {
  const {current, legacy} = await addressHashes(email);
  const {count} = await db.emailSuppression.deleteMany({
    where: {emailHash: {in: legacy ? [current, legacy] : [current]}, reason: 'unsubscribed'},
  });
  return count > 0;
}

/** The signed-in viewer's own address, as the settings routes see it (they never touch the address themselves). */
type OwnViewer = {email: string | null; emailVerified: boolean};

/** Why the viewer's OWN address is on the list (null: it is not, or there is no address, as for the owner). */
export async function ownSuppression(db: Db, viewer: OwnViewer): Promise<SuppressionReason | null> {
  return viewer.email ? suppressionOf(db, viewer.email) : null;
}

/**
 * PRIV-2 for the settings routes: the viewer switched an email back on; with a confirmed address, their own
 * 'unsubscribed' row goes. Answers why their address is still on the list (a bounce or a complaint), or null.
 */
export async function optBackIn(db: Db, viewer: OwnViewer): Promise<SuppressionReason | null> {
  if (viewer.email && viewer.emailVerified) await liftOwnUnsubscribe(db, viewer.email);
  return ownSuppression(db, viewer);
}

/** Which of these addresses are on the list: ONE read (under either key), keyed by the address as given. */
export async function suppressedAddresses(db: Db, emails: string[]): Promise<Set<string>> {
  const list = [...new Set(emails)].slice(0, MAX_CHECK);
  if (list.length === 0) return new Set();
  const hashes = await Promise.all(list.map(e => addressHashes(e)));
  const wanted = hashes.flatMap(h => (h.legacy ? [h.current, h.legacy] : [h.current]));
  const rows = await db.emailSuppression.findMany({where: {emailHash: {in: wanted}}, select: {emailHash: true}, take: MAX_CHECK * 2});
  const found = new Set(rows.map(r => r.emailHash));
  const hit = (h: {current: string; legacy: string | null}) => found.has(h.current) || (h.legacy !== null && found.has(h.legacy));
  await rekey(
    db,
    hashes.flatMap(h => (h.legacy !== null && found.has(h.legacy) && !found.has(h.current) ? [{legacy: h.legacy, current: h.current}] : []))
  );
  return new Set(list.filter((_, i) => hit(hashes[i]!)));
}
