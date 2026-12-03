import type {PrismaClient} from '../generated/prisma/client';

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
 * No email to the owner yet: the site has no owner address setting (follow-up, docs/agent/email.md).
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

/** One statement. Throws on a database failure, so the platform sends the event again (the alert must not be lost). */
export async function recordBillingAlert(db: Pick<PrismaClient, '$queryRaw'>, alert: BillingAlertInput): Promise<{created: boolean}> {
  const rows = await db.$queryRaw<{created: boolean}[]>`
    INSERT INTO billing_alerts (kind, dedupe_key, workspace_id, subscription_id, checkout_id, price_key)
    VALUES (${alert.kind}, ${alert.dedupeKey.slice(0, 200)}, ${alert.workspaceId ?? null}::int, ${cut(alert.subscriptionId, 128)},
      ${cut(alert.checkoutId, 80)}, ${cut(alert.priceKey, 63)})
    ON CONFLICT (dedupe_key) DO UPDATE SET last_seen_at = now()
    RETURNING (xmax = 0) AS created`;
  const created = rows[0]?.created === true;
  // Still in the Worker log too (ids only), for whoever reads it.
  if (created) console.error(`[payments] billing alert ${alert.kind} (workspace ${alert.workspaceId ?? '-'}): see /dashboard/billing`);
  return {created};
}
