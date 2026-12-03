import {constantTimeEqual, fromBase64Url, toBase64Url, utf8} from '../../platform/auth/encoding';
import {config} from '../../platform/config';
import {emailKey} from '../email-key';

/**
 * One-click unsubscribe (RFC 8058) for the opt-in emails: notification emails and the morning digest.
 *
 * The link carries `<kind><userId>.<signature>`: an HMAC-SHA256 over a purpose string, the kind and the user id, keyed
 * with the site's email key (OPS-3, ../email-key.ts: a `JWT_SECRET` rotation does not break sent links). Links sent
 * before that were keyed with `JWT_SECRET` and still verify (`verifyUnsubscribeToken` tries both). It needs no sign-in and has no expiry on purpose (an old email must still let its reader stop the
 * next one), and it can do exactly one thing: switch that kind of email OFF for that one person. It never turns
 * anything on, never reads or shows an address, and a token that does not verify is a 404 (no oracle).
 *
 * Links:
 *   page      `/account/unsubscribe/?t=…`               the in-body link: a button, so mail scanners that open links change nothing
 *   one-click `/site-api/email/unsubscribe?t=…` POST  the `List-Unsubscribe` target that Gmail/Yahoo/Apple Mail post to
 */
export type UnsubscribeKind = 'notifications' | 'digest';
const CODE: Record<UnsubscribeKind, string> = {notifications: 'n', digest: 'd'};
const KIND_OF: Record<string, UnsubscribeKind> = {n: 'notifications', d: 'digest'};
const PURPOSE = 'lanefold:email-unsubscribe:v1';
const TOKEN_RE = /^([nd])([1-9]\d{0,9})\.([A-Za-z0-9_-]{43})$/;
export const UNSUBSCRIBE_TOKEN_MAX = 60;

async function signature(secret: string, code: string, userId: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', utf8(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(`${PURPOSE}:${code}:${userId}`)));
}

/** The token for one person and one kind of email, or `null` when the site has no `JWT_SECRET`. */
export async function unsubscribeToken(userId: number, kind: UnsubscribeKind, secret: string | null = config.jwtSecret): Promise<string | null> {
  if (!secret || !Number.isSafeInteger(userId) || userId < 1) return null;
  const code = CODE[kind];
  return `${code}${userId}.${toBase64Url(await signature(secret, code, userId))}`;
}

/** Who and what a token stands for, or `null` when it is malformed or its signature does not match. */
export async function readUnsubscribeToken(token: unknown, secret: string | null = config.jwtSecret): Promise<{userId: number; kind: UnsubscribeKind} | null> {
  if (!secret || typeof token !== 'string' || token.length > UNSUBSCRIBE_TOKEN_MAX) return null;
  const m = TOKEN_RE.exec(token);
  if (!m) return null;
  const userId = Number(m[2]);
  if (!Number.isSafeInteger(userId) || userId > 2_147_483_647) return null;
  const given = fromBase64Url(m[3]!);
  if (!given) return null;
  const expected = await signature(secret, m[1]!, userId);
  if (!constantTimeEqual(given, expected)) return null;
  return {userId, kind: KIND_OF[m[1]!]!};
}

/** Who and what a link token stands for: signed with the email key, or with `JWT_SECRET` (a link sent before OPS-3). */
export async function verifyUnsubscribeToken(token: unknown): Promise<{userId: number; kind: UnsubscribeKind} | null> {
  if (typeof token !== 'string' || token.length > UNSUBSCRIBE_TOKEN_MAX || !TOKEN_RE.test(token)) return null;
  const key = await emailKey();
  return (await readUnsubscribeToken(token, key ?? config.jwtSecret)) ?? (key ? await readUnsubscribeToken(token, config.jwtSecret) : null);
}

/** The page link (for the email body) and the one-click link (for the header) of a token. */
export function unsubscribeUrls(origin: string, token: string): {page: string; oneClick: string} {
  const base = origin.replace(/\/+$/, '');
  const t = encodeURIComponent(token);
  return {page: `${base}/account/unsubscribe/?t=${t}`, oneClick: `${base}/site-api/email/unsubscribe?t=${t}`};
}

/** The RFC 8058 headers for one message. */
export function unsubscribeHeaders(oneClick: string): Record<string, string> {
  return {'List-Unsubscribe': `<${oneClick}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'};
}

/** Everything a sender needs for one person: the body link and the headers. `null` when tokens cannot be made. */
export async function unsubscribeFor(origin: string, userId: number, kind: UnsubscribeKind): Promise<{page: string; headers: Record<string, string>} | null> {
  const token = await unsubscribeToken(userId, kind, (await emailKey()) ?? config.jwtSecret);
  if (!token) return null;
  const urls = unsubscribeUrls(origin, token);
  return {page: urls.page, headers: unsubscribeHeaders(urls.oneClick)};
}
