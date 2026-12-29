/**
 * Signing outgoing webhook requests (roadmap item 12, docs/product/features/webhooks.md "Signing").
 *
 * This is OUTGOING-REQUEST signing, so the receiver can tell a delivery came from this app and was not changed. It is
 * not sign-in: no session, cookie, access token or password is made, read or changed here, and the secret grants
 * nothing in this app.
 *
 * The secret is never stored and no new environment secret exists for it: it is derived on the server as
 *   secret = "whsec_" + hex(HMAC-SHA256(key = config.jwtSecret, "webhook:v1:" + endpointId + ":" + salt))
 * where `salt` is the endpoint's random `secret_salt` (newShareToken(), 32 random bytes). "Rotate secret" writes a new
 * salt, so the old secret stops matching at once. The secret is shown to the admin once (create, rotate) and is
 * otherwise only ever used in memory to sign. (A new site JWT secret would change every endpoint's secret: rotate them.)
 *
 * Each delivery carries
 *   Lanefold-Webhook-Id:        the event id
 *   Lanefold-Webhook-Timestamp: unix seconds when it was sent
 *   Lanefold-Webhook-Signature: v1=<hex HMAC-SHA256(key = the secret as UTF-8 text, timestamp + "." + raw body)>
 * Web Crypto only (`crypto.subtle`), as everywhere on the Worker.
 */

export const SECRET_PREFIX = 'whsec_';
export const HEADER_ID = 'Lanefold-Webhook-Id';
export const HEADER_TIMESTAMP = 'Lanefold-Webhook-Timestamp';
export const HEADER_SIGNATURE = 'Lanefold-Webhook-Signature';

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');

async function hmacHex(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', encoder.encode(key), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, encoder.encode(message)));
}

/** The endpoint's signing secret. `siteSecret` is `config.jwtSecret`; refuses to derive from an empty one. */
export async function endpointSecret(siteSecret: string | null | undefined, endpointId: number, salt: string): Promise<string> {
  if (!siteSecret) throw new Error('The site secret is not set: webhook secrets cannot be made.');
  if (!Number.isSafeInteger(endpointId) || endpointId <= 0 || !salt) throw new Error('A webhook secret needs an endpoint and a salt.');
  return SECRET_PREFIX + (await hmacHex(siteSecret, `webhook:v1:${endpointId}:${salt}`));
}

/** `v1=<hex>` for one request: HMAC-SHA256 of `timestamp + "." + body` with the secret. */
export async function signatureOf(secret: string, timestamp: number, body: string): Promise<string> {
  return `v1=${await hmacHex(secret, `${timestamp}.${body}`)}`;
}

/** The three headers of one delivery (plus the JSON content type and a plain user agent). */
export async function signedHeaders(secret: string, eventId: string, body: string, now = Date.now()): Promise<Record<string, string>> {
  const timestamp = Math.floor(now / 1000);
  return {
    'content-type': 'application/json',
    'user-agent': 'Lanefold-Webhooks/1',
    [HEADER_ID]: eventId,
    [HEADER_TIMESTAMP]: String(timestamp),
    [HEADER_SIGNATURE]: await signatureOf(secret, timestamp, body),
  };
}
