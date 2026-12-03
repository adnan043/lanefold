import type {PrismaClient} from '../generated/prisma/client';
import {enqueueBillingAlertEmail} from './jobs/billing-alert-email';

/**
 * REQ-8: money events that need a person (orders-and-stock.md: never ignore money that arrived). The payment hooks
 * record them here instead of only logging; the site's owners see the open ones on /dashboard Billing
 * (`GET /site-api/billing/alerts`, `site:billing:manage`) and mark them resolved there.
 *
 *  - `refund_ambiguous`: a full refund of a plan checkout matches several running subscriptions of that workspace and
 *    price, so none was cancelled (a guess could stop the wrong one). Cancel the refunded one in the payment dashboard.
 *  - `workspace_missing`: a plan payment (a start or a renewal) arrived for a workspace that no longer exists. Cancel
 *    the subscription and refund the buyer in the payment dashboard.
 *
 * Ids only: no email, no amount. Idempotent: one row per `dedupeKey` (a retried event only moves `last_seen_at`).
 * Each alert not yet emailed is also emailed to the address saved on /dashboard Billing (jobs/billing-alert-email.ts):
 * one job per alert, keyed by its id, so a retried event never mails twice and a failed email never fails the event.
 */
export const BILLING_ALERT_KINDS = ['refund_ambiguous', 'workspace_missing'] as const;
export type BillingAlertKind = (typeof BILLING_ALERT_KINDS)[number];

export type BillingAlertInput = {
  kind: BillingAlertKind;
  /** The event's identity: the same event again (a retry, the thanks-page confirm) is the same key. */
  dedupeKey: string;
  workspaceId?: number | null;
  subscriptionId?: string | null;
  checkoutId?: string | null;
  priceKey?: string | null;
};

const cut = (value: string | null | undefined, max: number) => (value ? value.slice(0, max) : null);

/**
 * One statement. Throws on a database failure, so the platform sends the event again (the alert must not be lost).
 * Then queues the alert's email while it has not gone yet (never throws: the alert is saved either way).
 */
export async function recordBillingAlert(
  db: Pick<PrismaClient, '$queryRaw'>,
  alert: BillingAlertInput,
  deps: {enqueue?: (alertId: number) => Promise<boolean>} = {}
): Promise<{created: boolean; id: number | null}> {
  const rows = await db.$queryRaw<{id: number; created: boolean; emailed: boolean}[]>`
    INSERT INTO billing_alerts (kind, dedupe_key, workspace_id, subscription_id, checkout_id, price_key)
    VALUES (${alert.kind}, ${alert.dedupeKey.slice(0, 200)}, ${alert.workspaceId ?? null}::int, ${cut(alert.subscriptionId, 128)},
      ${cut(alert.checkoutId, 80)}, ${cut(alert.priceKey, 63)})
    ON CONFLICT (dedupe_key) DO UPDATE SET last_seen_at = now()
    RETURNING id, (xmax = 0) AS created, (emailed_at IS NOT NULL OR resolved_at IS NOT NULL) AS emailed`;
  const row = rows[0];
  const created = row?.created === true;
  // Still in the Worker log too (ids only), for whoever reads it.
  if (created) console.error(`[payments] billing alert ${alert.kind} (workspace ${alert.workspaceId ?? '-'}): see /dashboard/billing`);
  // A retried event re-queues an alert whose email has not gone yet: the job key makes that a no-op while one waits.
  if (row && !row.emailed) await (deps.enqueue ?? enqueueBillingAlertEmail)(row.id);
  return {created, id: row?.id ?? null};
}
