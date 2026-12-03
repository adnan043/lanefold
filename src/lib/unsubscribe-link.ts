/**
 * The unsubscribe page's (`/account/unsubscribe/`) own checks of an email link. PURE (no DOM), so it is unit tested.
 *
 * ONE length limit for every token kind an email can carry (SEC-1): the notification / digest token (`n42.<sig>`,
 * src/server/mail/unsubscribe.ts) and the "Don't email me again" token of invite emails (`x<hash>.<sig>`, ~109
 * characters, src/server/email-suppression.ts). The server's limits are both at most this one (a unit test keeps it so).
 */
export const EMAIL_LINK_TOKEN_MAX = 120;

/** True when the page should ask the server about this token at all (it still decides whether it is real). */
export function linkTokenUsable(token: string | null | undefined): token is string {
  return typeof token === 'string' && token.length > 0 && token.length <= EMAIL_LINK_TOKEN_MAX;
}

export type LinkCheck = {state: 'ok'; kind: string; subscribed: boolean} | {state: 'invalid'} | {state: 'retry'};

/**
 * What the page shows after `GET /site-api/email/unsubscribe` (FE-6): only a 404 means the link is not valid. A server
 * error, an outage (503) or no answer at all (`status` null) asks the reader to try again, never "not valid".
 */
export function linkCheckOutcome(status: number | null, data: unknown, kinds: readonly string[]): LinkCheck {
  if (status === 404) return {state: 'invalid'};
  if (status === null || status < 200 || status >= 300) return {state: 'retry'};
  const body = data && typeof data === 'object' ? (data as {kind?: unknown; subscribed?: unknown}) : null;
  if (!body || typeof body.kind !== 'string' || !kinds.includes(body.kind)) return {state: 'retry'};
  return {state: 'ok', kind: body.kind, subscribed: body.subscribed !== false};
}
