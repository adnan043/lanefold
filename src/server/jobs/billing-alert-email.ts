import type {PrismaClient} from '../../generated/prisma/client';
import {DontRetry, sendJob} from '../../platform/background';
import {config} from '../../platform/config';
import {type EmailProblem, sendEmail} from '../../platform/email';
import {escapeHtml} from '../mail/templates';

/**
 * REQ-8 follow-up: each NEW billing alert (src/server/billing-alerts.ts) is emailed to the address the site's owners
 * saved on /dashboard Billing (`app_settings.alert_email`; the owner's own sign-in has no address by design,
 * docs/agent/email.md "The owner's team"). Through the platform's own email (`sendEmail`), one job per alert.
 *
 * Payload `{a: alertId}` only (the Jobs tab shows payloads): the handler reads the alert and the address by id when it
 * runs. Ids only in the email: no buyer address, no amount. Idempotency key `billing-alert-<id>`: a retried job (or a
 * second job for the same alert) never sends twice. A send that cannot go (email not set up, no emails left…) is kept
 * on the alert (`email_problem`) for the Billing screen and not retried; `try_later` is retried. The alert itself is
 * already saved: a failed email never fails the payment event that made it.
 */
export const BILLING_ALERT_EMAIL_LIST = 'billing-alert-emails';

export type BillingAlertEmailPayload = {a: number};

/** Problems the Billing screen explains; anything else is stored as `other`. */
const KNOWN_PROBLEMS: readonly EmailProblem[] = [
  'not_set_up',
  'no_emails',
  'domain_not_verified',
  'paused',
  'trial_recipient',
  'daily_limit',
  'invalid',
  'conflict',
];

/** Queues the email of one alert. Never throws: the alert is on /dashboard Billing whatever happens here. */
export async function enqueueBillingAlertEmail(alertId: number): Promise<boolean> {
  try {
    await sendJob(config.siteUrl ?? 'http://localhost', BILLING_ALERT_EMAIL_LIST, {a: alertId} satisfies BillingAlertEmailPayload, {
      key: `billing-alert-${alertId}`,
      label: `Billing alert #${alertId} email`,
    });
    return true;
  } catch (error) {
    console.warn(`[billing] alert ${alertId} notice not queued: ${(error as Error).message}`);
    return false;
  }
}

const KIND_WORDS: Record<string, {subject: string; body: string}> = {
  refund_ambiguous: {
    subject: 'A refund needs you',
    body: 'A full refund arrived, but the workspace has more than one running subscription of that plan, so none was cancelled. Cancel the refunded subscription in the dashboard\'s Payments, then mark the alert resolved.',
  },
  workspace_missing: {
    subject: 'A payment arrived for a deleted workspace',
    body: 'A plan was paid for a workspace that no longer exists, so nothing was applied. Cancel the subscription and refund the buyer in the dashboard\'s Payments, then mark the alert resolved.',
  },
};

type AlertRow = {
  id: number;
  kind: string;
  workspaceId: number | null;
  subscriptionId: string | null;
  checkoutId: string | null;
  priceKey: string | null;
  emailedAt: Date | null;
  resolvedAt: Date | null;
  to: string | null;
};

/** The email of one alert (pure: tests read it). Ids only. */
export function billingAlertEmail(alert: Omit<AlertRow, 'emailedAt' | 'resolvedAt' | 'to'>, origin: string) {
  const words = KIND_WORDS[alert.kind] ?? {subject: 'A billing event needs you', body: 'Check the payments in the dashboard, then mark the alert resolved.'};
  const link = `${origin.replace(/\/+$/, '')}/dashboard/billing`;
  const facts = [
    alert.workspaceId !== null ? `Workspace #${alert.workspaceId}` : null,
    alert.priceKey ? `Plan price ${alert.priceKey}` : null,
    alert.subscriptionId ? `Subscription ${alert.subscriptionId}` : null,
    alert.checkoutId ? `Checkout ${alert.checkoutId}` : null,
  ].filter((line): line is string => line !== null);
  const subject = `Lanefold billing alert: ${words.subject}`;
  const text = [words.body, '', ...facts, '', `Open the Billing screen: ${link}`].join('\n');
  const html =
    `<p>${escapeHtml(words.body)}</p>` +
    (facts.length ? `<ul>${facts.map(f => `<li>${escapeHtml(f)}</li>`).join('')}</ul>` : '') +
    `<p><a href="${escapeHtml(link)}">Open the Billing screen</a></p>`;
  return {subject, text, html};
}

export interface BillingAlertEmailDeps {
  send?: typeof sendEmail;
}

export async function runBillingAlertEmail(db: PrismaClient, data: unknown, deps: BillingAlertEmailDeps = {}): Promise<void> {
  const id = typeof data === 'object' && data !== null ? (data as {a?: unknown}).a : undefined;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) throw new DontRetry('Bad payload.');
  const origin = config.siteUrl;
  if (!origin) return;
  // ONE read: the alert and the saved address.
  const [row] = await db.$queryRaw<AlertRow[]>`
    SELECT a.id, a.kind, a.workspace_id AS "workspaceId", a.subscription_id AS "subscriptionId", a.checkout_id AS "checkoutId",
           a.price_key AS "priceKey", a.emailed_at AS "emailedAt", a.resolved_at AS "resolvedAt",
           (SELECT s.alert_email FROM app_settings s WHERE s.id = 1) AS "to"
    FROM billing_alerts a WHERE a.id = ${id}::int`;
  // Gone, already emailed, already resolved, or nowhere to send it: nothing to do.
  if (!row || row.emailedAt || row.resolvedAt || !row.to) return;
  const mail = billingAlertEmail(row, origin);
  let sent: Awaited<ReturnType<typeof sendEmail>>;
  try {
    sent = await (deps.send ?? sendEmail)(origin, {to: row.to, ...mail, idempotencyKey: `billing-alert-${row.id}`, tags: ['billing-alert']});
  } catch (error) {
    // No Site Key on this machine (SiteKeyMissing): nothing will change by retrying.
    await db.billingAlert.updateMany({where: {id: row.id}, data: {emailProblem: 'not_set_up'}});
    throw new DontRetry(`Billing alert email not sent: ${(error as Error).message}`);
  }
  if (sent.ok) {
    await db.billingAlert.updateMany({where: {id: row.id}, data: {emailedAt: new Date(), emailProblem: null}});
    return;
  }
  if (sent.problem === 'try_later') throw new Error('Email is busy; trying again later.');
  const problem = KNOWN_PROBLEMS.includes(sent.problem) ? sent.problem : 'other';
  await db.billingAlert.updateMany({where: {id: row.id}, data: {emailProblem: problem}});
  // Never the address in a log line: the alert id and the platform's problem and code only.
  console.warn(`[billing] alert ${row.id} notice not sent: ${sent.problem} (${sent.code})`);
}
