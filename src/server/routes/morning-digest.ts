import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {requireAuth, withDb, withViewer} from '../../platform/guards';
import {optBackIn, ownSuppression} from '../email-suppression';
import {MAX_HOUR, MIN_HOUR, validTimeZone} from '../jobs/morning-digest';
import {mailConfigured} from '../mail/send';
import {invalid, objectOf} from '../validation';

/**
 * The signed-in person's own morning digest setting (opt-in, default off). Own row only (`userId` is the viewer's);
 * no address is read or returned.
 *   GET   /morning-digest   {hour, timezone, mailConfigured, emailOn, suppressed}   `hour` null = off; the email part needs mail set up by the owner AND the person's notification emails on
 *   `suppressed` (PRIV-2): null or why the person's own address gets no email (see routes/notification-email.ts)
 *   PATCH /morning-digest   {hour: 5..12 | null, timezone?}    null switches it off; `timezone` is the browser's IANA zone (UTC when missing)
 * Switching it off keeps the last day made, so off and on again cannot make a second digest the same local day.
 */
const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

const body = validator('json', (value, c) => {
  const raw = objectOf(value);
  const hour = raw?.hour;
  if (hour !== null && (typeof hour !== 'number' || !Number.isInteger(hour) || hour < MIN_HOUR || hour > MAX_HOUR)) {
    return invalid(c, {hour: {code: 'invalid', message: `Choose a time between ${MIN_HOUR}:00 and ${MAX_HOUR}:00, or off.`}});
  }
  const tz = raw?.timezone;
  if (tz !== undefined && tz !== null && !validTimeZone(tz)) {
    return invalid(c, {timezone: {code: 'invalid', message: 'That time zone is not valid.'}});
  }
  return {hour: hour as number | null, timezone: typeof tz === 'string' ? tz : null};
});

export const morningDigestRoutes = new Hono()
  .use('/morning-digest', noStore)
  .get('/morning-digest', withViewer, requireAuth, withDb, async c => {
    const [row, suppressed] = await Promise.all([
      c.var.db.userProfile.findUnique({where: {userId: c.var.viewer.id!}, select: {digestHour: true, digestTz: true, emailNotifyMode: true}}),
      ownSuppression(c.var.db, c.var.viewer),
    ]);
    return c.json({hour: row?.digestHour ?? null, timezone: row?.digestTz ?? null, mailConfigured: mailConfigured(), emailOn: (row?.emailNotifyMode ?? 'off') !== 'off', suppressed});
  })
  .patch('/morning-digest', body, withViewer, requireAuth, withDb, async c => {
    const {db, viewer} = c.var;
    const userId = viewer.id!;
    const {hour, timezone} = c.req.valid('json');
    // No zone sent keeps the saved one (a missing zone is UTC only on the first save, never a reset of a stored one).
    const data = hour === null ? {digestHour: null} : timezone ? {digestHour: hour, digestTz: timezone} : {digestHour: hour};
    const row = await db.userProfile.upsert({where: {userId}, create: {userId, ...data}, update: data, select: {digestHour: true, digestTz: true, emailNotifyMode: true}});
    // PRIV-2: choosing the digest by email (notification emails on), signed in with a confirmed address, undoes their
    // own "Don't email me again".
    const suppressed = hour !== null && row.emailNotifyMode !== 'off' ? await optBackIn(db, viewer) : await ownSuppression(db, viewer);
    return c.json({hour: row.digestHour, timezone: row.digestTz, mailConfigured: mailConfigured(), emailOn: row.emailNotifyMode !== 'off', suppressed});
  });
