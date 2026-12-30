import {defineBackground} from '../platform/background';
import {config} from '../platform/config';
import {getDb} from '../platform/db';
import {withLiveEvents} from './live';
import {runFlowEventsJob} from './after-response';
import {notifyOrThrow, readNotifyCall} from './notifications';
import {scheduledJobs} from './jobs';
import {runNotificationEmails} from './jobs/notification-email';
import {runDueReminders, runTimedReminder} from './jobs/due-reminders';
import {runDailyFlows} from './jobs/flows';
import {runMorningDigest} from './jobs/morning-digest';
import {runStaleCards} from './jobs/stale-cards';
import {runAccessApprovedEmail} from './jobs/access-request-email';
import {runBillingAlertEmail} from './jobs/billing-alert-email';
import {runRecurringCards} from './jobs/recurring-cards';
import {runWebhookDeliveries} from './webhooks/deliver';
import {runWorkspaceExport} from './workspace-export';

/**
 * This site's BACKGROUND JOBS: one handler per list (docs/agent/background-jobs.md).
 *
 *   send:      sendJob(c.req.url, 'booking-reminders', {bookingId}, {at, key: `remind-${id}`, label})
 *   schedule:  background.json  {"schedules": {"daily-summary": {"every": "day", "at": "07:00", "tz": "Europe/London"}}}
 *
 * A handler gets the job's data (JSON) and returns when done. Throw to try again later;
 * throw `DontRetry` (from ../platform/background) when trying again cannot help. It may run more
 * than once: make it safe to repeat. Load what you need by id from the Site Database here; never
 * put a whole record (or a secret) in the data.
 *
 * Keys are LITERAL list names on purpose: `npm run platform -- jobs` (and the platform at Publish) finds each handler
 * by its name in this file, so a computed key (`[SOME_LIST]`) reads as "no handler". The `*_LIST` constants stay
 * for `sendJob`; tests/background-handlers.test.ts checks both agree with background.json.
 */
/** PERF-1: the boards and bells a job changes are published to the open browsers when it is done (live.ts). */
const live = <T>(work: () => Promise<T>) => withLiveEvents(config.siteUrl, work);

export const background = defineBackground({
  // 'booking-reminders': async ({bookingId}, job) => { ... },
  'access-request-emails': async data => {
    const db = getDb();
    if (!db) throw new Error('The Site Database is off; trying again later.');
    await runAccessApprovedEmail(db, data);
  },
  // REQ-8 follow-up: one email per new billing alert, to the address saved on /dashboard Billing.
  'billing-alert-emails': async data => {
    const db = getDb();
    if (!db) throw new Error('The Site Database is off; trying again later.');
    await runBillingAlertEmail(db, data);
  },
  'notification-emails': async (_data, job) => {
    const db = getDb();
    if (!db) throw new Error('The Site Database is off; trying again later.');
    await runNotificationEmails(db, job);
  },
  'recurring-cards': async () => {
    const db = getDb();
    if (!db) throw new Error('The Site Database is off; trying again later.');
    await live(() => runRecurringCards(db));
  },
  'due-reminders': async () => {
    const db = getDb();
    if (!db) throw new Error('The Site Database is off; trying again later.');
    await runDueReminders(db);
  },
  'due-reminder-at': async data => {
    const db = getDb();
    if (!db) throw new Error('The Site Database is off; trying again later.');
    await runTimedReminder(db, data);
  },
  'morning-digest': async () => {
    const db = getDb();
    if (!db) throw new Error('The Site Database is off; trying again later.');
    await runMorningDigest(db);
  },
  'stale-cards': async () => {
    const db = getDb();
    if (!db) throw new Error('The Site Database is off; trying again later.');
    await runStaleCards(db);
  },
  'flows-daily': async () => {
    const db = getDb();
    if (!db) throw new Error('The Site Database is off; trying again later.');
    await live(() => runDailyFlows(db));
  },
  'flow-events': async data => {
    const db = getDb();
    if (!db) throw new Error('The Site Database is off; trying again later.');
    await live(() => runFlowEventsJob(db, data));
  },
  // OPS-8: one notification fan-out that failed after a route's answer (after-response.ts `notifyAfterResponse`).
  'notify-retry': async data => {
    const call = readNotifyCall(data);
    if (!call) return; // malformed: nothing to do, never retried
    const db = getDb();
    if (!db) throw new Error('The Site Database is off; trying again later.');
    await live(() => notifyOrThrow(db, call.userIds, call.input));
  },
  'plan-sweep': scheduledJobs['plan-sweep'],
  'grace-sweep': scheduledJobs['grace-sweep'],
  // Roadmap item 12: send the outgoing webhooks that are due (webhooks/deliver.ts); armed by card changes, not scheduled.
  'webhook-deliveries': async () => {
    const db = getDb();
    if (!db) throw new Error('The Site Database is off; trying again later.');
    await runWebhookDeliveries(db, config.siteUrl);
  },
  // Roadmap item 18: one workspace export (workspace-export.ts), sent by POST /workspaces/:id/export; not scheduled.
  'workspace-export': async (data, job) => {
    const db = getDb();
    if (!db) throw new Error('The Site Database is off; trying again later.');
    await runWorkspaceExport(db, data, job);
  },
  'old-data-cleanup': scheduledJobs['old-data-cleanup'],
  'file-cleanup': scheduledJobs['file-cleanup'],
});
