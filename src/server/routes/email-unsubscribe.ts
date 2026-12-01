import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {audit} from '../../platform/auth';
import {problem, withDb} from '../../platform/guards';
import {hashSuppressed, readSuppressionToken, suppress, SUPPRESSION_TOKEN_MAX} from '../email-suppression';
import {readUnsubscribeToken, UNSUBSCRIBE_TOKEN_MAX, type UnsubscribeKind} from '../mail/unsubscribe';

/**
 * One-click unsubscribe from the opt-in emails (RFC 8058), WITHOUT sign-in. The signed token in `?t=` is the whole
 * authentication (src/server/mail/unsubscribe.ts): it names one person and one kind of email and can only switch it OFF.
 *
 *   GET  /email/unsubscribe?t=…   {kind, subscribed}     read only (the page at /account/unsubscribe/ shows which email it is)
 *   POST /email/unsubscribe?t=…   {ok, kind, message}    switches it off; repeating it is harmless
 *
 * Mounted in app.ts BEFORE `csrf`: mail providers post the `List-Unsubscribe` URL from their servers, with no cookie and
 * no CSRF token (`sameOrigin` still runs first and refuses a cross-site browser post). The body (`List-Unsubscribe=One-Click`)
 * is never read. A token that does not verify answers 404, the same as an unknown route.
 *   notifications → `user_profiles.email_notify_mode = 'off'`
 *   digest        → `user_profiles.digest_hour = null` (the morning digest is off; its email with it)
 *   all           → the address goes on `email_suppressions` (PRIV-3, "Don't email me again" in invite emails): no
 *                   invite, notification or digest email to it again (src/server/email-suppression.ts). No account needed.
 */
const noStore = createMiddleware(async (c, next) => {
  await next();
  c.header('Cache-Control', 'private, no-store');
  c.header('Referrer-Policy', 'no-referrer');
});

const tokenQuery = validator('query', (value, c) => {
  const t = typeof value.t === 'string' ? value.t : '';
  if (!t || t.length > Math.max(UNSUBSCRIBE_TOKEN_MAX, SUPPRESSION_TOKEN_MAX)) return c.json(problem('not_found', 'This unsubscribe link is not valid.'), 404);
  return {t};
});

const MESSAGE: Record<UnsubscribeKind | 'all', string> = {
  all: 'Done. This address will get no more emails from this site.',
  notifications: 'Done. You will get no more notification emails. You can switch them on again in Settings > Notifications.',
  digest: 'Done. The morning digest is off. You can switch it on again in Settings > Notifications.',
};

export const emailUnsubscribeRoutes = new Hono()
  .use('/email/unsubscribe', noStore)
  .get('/email/unsubscribe', tokenQuery, withDb, async c => {
    const hash = await readSuppressionToken(c.req.valid('query').t);
    if (hash) return c.json({kind: 'all', subscribed: !(await hashSuppressed(c.var.db, hash))});
    const who = await readUnsubscribeToken(c.req.valid('query').t);
    if (!who) return c.json(problem('not_found', 'This unsubscribe link is not valid.'), 404);
    const row = await c.var.db.userProfile.findUnique({where: {userId: who.userId}, select: {emailNotifyMode: true, digestHour: true}});
    const subscribed = who.kind === 'notifications' ? (row?.emailNotifyMode ?? 'off') !== 'off' : row?.digestHour != null;
    return c.json({kind: who.kind, subscribed});
  })
  .post('/email/unsubscribe', tokenQuery, withDb, async c => {
    const hash = await readSuppressionToken(c.req.valid('query').t);
    if (hash) {
      // Only ever adds the address; a repeat changes nothing. No audit row: there may be no account behind it.
      await suppress(c.var.db, hash, 'unsubscribed');
      return c.json({ok: true, kind: 'all', message: MESSAGE.all});
    }
    const who = await readUnsubscribeToken(c.req.valid('query').t);
    if (!who) return c.json(problem('not_found', 'This unsubscribe link is not valid.'), 404);
    const {db} = c.var;
    // Only ever OFF, only this person's row: one conditional write, so a repeat changes nothing.
    const {count} =
      who.kind === 'notifications'
        ? await db.userProfile.updateMany({where: {userId: who.userId, emailNotifyMode: {not: 'off'}}, data: {emailNotifyMode: 'off'}})
        : await db.userProfile.updateMany({where: {userId: who.userId, digestHour: {not: null}}, data: {digestHour: null}});
    if (count > 0) await audit(db, {actorUserId: who.userId, action: 'email_unsubscribed', meta: {kind: who.kind}});
    return c.json({ok: true, kind: who.kind, message: MESSAGE[who.kind]});
  });
