import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {createMiddleware} from 'hono/factory';

import {audit} from '../../platform/auth';
import {constantTimeEqual, utf8} from '../../platform/auth/encoding';
import {config} from '../../platform/config';
import {getDb} from '../../platform/db';
import {problem, requireAuth, requirePermission, withViewer} from '../../platform/guards';
import {suppressAddresses} from '../email-suppression';
import {PERMISSIONS} from '../permissions';

/**
 * Resend's bounce and complaint webhook (PRIV-3): an address that bounced for good or marked our email as spam goes on
 * `email_suppressions`, so invites, notification emails and the digest stop going to it (src/server/email-suppression.ts).
 *
 *   POST /site-api/email/resend-webhook      Resend → this site, signed with the owner secret RESEND_WEBHOOK_SECRET
 *   GET  /site-api/email/setup               site owners: `{bounceHandling}`, whether that secret is added (never its value)
 *
 * The owner sets it up in Resend (Webhooks → Add endpoint → this URL, events `email.bounced` and `email.complained`)
 * and adds the endpoint's signing secret (`whsec_…`) as the site secret RESEND_WEBHOOK_SECRET. Without that secret the
 * route answers 404, as if it did not exist.
 *
 * Resend signs with Svix: `svix-signature` holds `v1,<base64 HMAC-SHA256>` entries over `${svix-id}.${svix-timestamp}.${raw body}`,
 * keyed by the base64 part of the secret. Per docs/agent/security.md: its own app, mounted BEFORE `sameOrigin` / `csrf`;
 * the signature is checked over the RAW body (constant time, 5-minute timestamp window) before anything is parsed; and an
 * event is handled once (suppression is an insert that does nothing the second time, so a retried delivery changes nothing).
 */
const MAX_BODY = 64 * 1024;
const TOLERANCE_S = 5 * 60;
/**
 * Hard bounces and spam complaints only: a soft or delayed delivery is not a reason to stop emailing someone (PRIV-5).
 * Resend's `email.bounced` carries `data.bounce.type`: only 'Permanent' suppresses ('Transient' and 'Undetermined' are
 * ignored); an event without a type is taken as permanent.
 */
const REASON = {'email.bounced': 'bounced', 'email.complained': 'complained'} as const;
type HandledType = keyof typeof REASON;
const MAX_RECIPIENTS = 50;

function base64Bytes(text: string): Uint8Array<ArrayBuffer> | null {
  try {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** True when one of the `v1,` signatures matches. Exported for the unit test. */
export async function verifySvix(secret: string, id: string, timestamp: string, header: string, body: string, nowS = Date.now() / 1000): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id) || !/^\d{1,12}$/.test(timestamp) || header.length > 2000) return false;
  if (Math.abs(nowS - Number(timestamp)) > TOLERANCE_S) return false;
  const keyBytes = base64Bytes(secret.startsWith('whsec_') ? secret.slice(6) : secret);
  if (!keyBytes || keyBytes.length < 16) return false;
  const key = await crypto.subtle.importKey('raw', keyBytes, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const expected = new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(`${id}.${timestamp}.${body}`)));
  for (const part of header.split(' ')) {
    const [version, sig] = part.split(',', 2);
    if (version !== 'v1' || !sig) continue;
    const given = base64Bytes(sig);
    if (given && constantTimeEqual(given, expected)) return true;
  }
  return false;
}

/** The addresses of a handled event, or null for anything else (ignored with 200, so Resend does not retry it). */
export function recipientsOf(event: unknown): {type: HandledType; to: string[]} | null {
  if (!event || typeof event !== 'object') return null;
  const {type, data} = event as {type?: unknown; data?: unknown};
  if (typeof type !== 'string' || !(type in REASON) || !data || typeof data !== 'object') return null;
  if (type === 'email.bounced') {
    const bounce = (data as {bounce?: unknown}).bounce;
    const kind = bounce && typeof bounce === 'object' ? (bounce as {type?: unknown}).type : undefined;
    if (kind !== undefined && kind !== null && (typeof kind !== 'string' || kind.toLowerCase() !== 'permanent')) return null;
  }
  const raw = (data as {to?: unknown}).to;
  const list = (Array.isArray(raw) ? raw : [raw]).filter((x): x is string => typeof x === 'string' && x.length <= 320 && x.includes('@'));
  return list.length ? {type: type as HandledType, to: list.slice(0, MAX_RECIPIENTS)} : null;
}

/** Without the owner's secret the route does not exist (before the body is touched). */
const configured = createMiddleware(async (c, next) => {
  if (!config.ownerSecret('RESEND_WEBHOOK_SECRET')) return c.json(problem('not_found', 'No such Site API route.'), 404);
  await next();
});

/**
 * API-2: this route is mounted before the app's global `bodyLimit`, so it has its own. A body over the limit (by its
 * Content-Length, or counted while a chunked body streams in) is refused with 413 the moment it passes the limit,
 * never read to the end.
 */
const limit = bodyLimit({maxSize: MAX_BODY, onError: c => c.json(problem('too_large', 'That request is too large.'), 413)});

export const resendWebhookRoutes = new Hono().post('/email/resend-webhook', configured, limit, async c => {
  const secret = config.ownerSecret('RESEND_WEBHOOK_SECRET');
  if (!secret) return c.json(problem('not_found', 'No such Site API route.'), 404);
  const body = await c.req.text();
  if (body.length > MAX_BODY) return c.json(problem('too_large', 'That request is too large.'), 413);
  const id = c.req.header('svix-id') ?? '';
  const ok = await verifySvix(secret, id, c.req.header('svix-timestamp') ?? '', c.req.header('svix-signature') ?? '', body);
  if (!ok) return c.json(problem('unauthorized', 'The signature does not match.'), 401);

  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return c.json(problem('invalid_input', 'The body is not JSON.'), 400);
  }
  const found = recipientsOf(event);
  if (!found) return c.json({ok: true, handled: false});
  const db = getDb();
  if (!db) return c.json(problem('site_database_unavailable', 'Try again in a moment.'), 503);
  const reason = REASON[found.type];
  const added = await suppressAddresses(db, found.to, reason);
  // Never the address itself: the audit row says what happened and which delivery it was.
  if (added) await audit(db, {actorUserId: null, action: 'email.suppressed', meta: {reason, count: added, delivery: id}});
  return c.json({ok: true, handled: true, added});
});

/**
 * `GET /email/setup` (site owners: the dashboard's "Bounce handling is not set up" notice): ONE boolean, whether the
 * owner secret RESEND_WEBHOOK_SECRET is added. Never the secret, its length or any part of it. Mounted with the other
 * routes (after `sameOrigin` / `csrf`), not with the webhook. No database read.
 */
export const emailSetupRoutes = new Hono().get('/email/setup', withViewer, requireAuth, requirePermission(PERMISSIONS.MAINTENANCE_MANAGE), c => {
  c.header('Cache-Control', 'private, no-store');
  return c.json({bounceHandling: Boolean(config.ownerSecret('RESEND_WEBHOOK_SECRET'))});
});
