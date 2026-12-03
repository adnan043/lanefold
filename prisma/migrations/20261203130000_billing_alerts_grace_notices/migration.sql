-- Audit 2026-12-03, fix group 1.5 (billing honesty). Expand only: nothing existing changes meaning.
--   REQ-8  billing_alerts: money events that need a person (a refund matching several subscriptions, a payment for a
--          workspace that no longer exists), shown on /dashboard Billing until an owner marks them resolved.
--          One row per event (`dedupe_key`), so a retried platform event never adds a second row.
--   REQ-3  workspaces.grace_notice: which in-app notice the running grace clock already sent
--          (0 none, 1 "grace started", 2 "read-only in 3 days"); set back to 0 whenever the clock starts again or ends.
BEGIN;

CREATE TABLE "billing_alerts" (
    "id" SERIAL NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "dedupe_key" VARCHAR(200) NOT NULL,
    -- No foreign key: the alert must outlive the workspace (that is one of the alerts).
    "workspace_id" INTEGER,
    "subscription_id" VARCHAR(128),
    "checkout_id" VARCHAR(80),
    "price_key" VARCHAR(63),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "billing_alerts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "billing_alerts_kind_check" CHECK ("kind" IN ('refund_ambiguous', 'workspace_missing'))
);

CREATE UNIQUE INDEX "billing_alerts_dedupe_key_key" ON "billing_alerts"("dedupe_key");
CREATE INDEX "billing_alerts_resolved_at_id_idx" ON "billing_alerts"("resolved_at", "id" DESC);

ALTER TABLE "workspaces" ADD COLUMN "grace_notice" SMALLINT NOT NULL DEFAULT 0;

COMMIT;
