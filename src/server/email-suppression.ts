import type {PrismaClient} from '../generated/prisma/client';
import {constantTimeEqual, fromBase64Url, sha256Hex, toBase64Url, toHex, utf8} from '../platform/auth/encoding';
import {config} from '../platform/config';
import {unsubscribeHeaders, unsubscribeUrls} from './mail/unsubscribe';

/**
 * PRIV-3: "Don't email me again". An address on `email_suppressions` gets NO email from this site's own senders again:
 * invites (jobs/invite-email.ts), notification emails (jobs/notification-email.ts) and the morning digest
 * (jobs/morning-digest.ts). Account emails (sign-in codes, password reset) are the platform's and are not affected.
 *
 * Only a keyed hash of the address is kept: HMAC-SHA256 with `JWT_SECRET` over a purpose string and the trimmed,
 * lower-cased address (the plain SHA-256 when the site has no secret, as for invite hashes).
 *
 * The link (kind `all`) carries `x<hash>.<signature>`: an HMAC over a purpose string and the hash. It needs no sign-in
 * and does not expire, and it can do one thing: put that address on the list. Its reader sees nothing of the address.
 * It is served by routes/email-unsubscribe.ts on the same URLs as the other unsubscribe links.
 */
export type SuppressionReason = 'unsubscribed' | 'bounced' | 'complained';
const HASH_PURPOSE = 'lanefold:email-suppress-hash:v1';
const TOKEN_PURPOSE = 'lanefold:email-suppress:v1';
const TOKEN_RE = /^x([0-9a-f]{64})\.([A-Za-z0-9_-]{43})$/;
export const SUPPRESSION_TOKEN_MAX = 120;
/** At most this many addresses checked in one read. */
const MAX_CHECK = 500;

async function hmac(secret: string, text: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', utf8(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(text)));
}

/** The stored hash of an address. */
export async function suppressionHash(email: string, secret: string | null = config.jwtSecret): Promise<string> {
  const normal = email.trim().toLowerCase();
  return secret ? toHex(await hmac(secret, `${HASH_PURPOSE}:${normal}`)) : sha256Hex(`${HASH_PURPOSE}:${normal}`);
}

/** The link token for one address, or `null` when the site has no `JWT_SECRET`. */
export async function suppressionToken(email: string, secret: string | null = config.jwtSecret): Promise<string | null> {
  if (!secret) return null;
  const hash = await suppressionHash(email, secret);
  return `x${hash}.${toBase64Url(await hmac(secret, `${TOKEN_PURPOSE}:${hash}`))}`;
}

/** The address hash a token stands for, or `null` when it is malformed or its signature does not match. */
export async function readSuppressionToken(token: unknown, secret: string | null = config.jwtSecret): Promise<string | null> {
  if (!secret || typeof token !== 'string' || token.length > SUPPRESSION_TOKEN_MAX) return null;
  const m = TOKEN_RE.exec(token);
  if (!m) return null;
  const given = fromBase64Url(m[2]!);
  if (!given) return null;
  return constantTimeEqual(given, await hmac(secret, `${TOKEN_PURPOSE}:${m[1]}`)) ? m[1]! : null;
}

/** The body link and the RFC 8058 headers for one address, or `null` when tokens cannot be made. */
export async function suppressionLinkFor(origin: string, email: string): Promise<{page: string; headers: Record<string, string>} | null> {
  const token = await suppressionToken(email);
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

/** Is this address hash on the list? */
export async function hashSuppressed(db: Pick<PrismaClient, 'emailSuppression'>, emailHash: string): Promise<boolean> {
  return (await db.emailSuppression.findUnique({where: {emailHash}, select: {emailHash: true}})) !== null;
}

/** Which of these addresses are on the list: ONE read, keyed by the address as given. */
export async function suppressedAddresses(db: Pick<PrismaClient, 'emailSuppression'>, emails: string[]): Promise<Set<string>> {
  const list = [...new Set(emails)].slice(0, MAX_CHECK);
  if (list.length === 0) return new Set();
  const hashes = await Promise.all(list.map(e => suppressionHash(e)));
  const rows = await db.emailSuppression.findMany({where: {emailHash: {in: hashes}}, select: {emailHash: true}, take: MAX_CHECK});
  const found = new Set(rows.map(r => r.emailHash));
  return new Set(list.filter((_, i) => found.has(hashes[i]!)));
}
