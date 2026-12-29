-- Outgoing webhooks (roadmap item 12, docs/product/features/webhooks.md). Expand only: three new tables, nothing
-- existing changes meaning, safe for the previous version of the code.
--   webhook_endpoints     a workspace's endpoints (URL, events as a bitmask, one board or all, the salt its signing
--                         secret is derived from; never the secret itself)
--   webhook_deliveries    one event for one endpoint: queue, retries and the delivery log (ids only, never a body)
--   webhook_drain_slots   at most one delivery job per minute and kind
BEGIN;

CREATE TABLE "webhook_endpoints" (
    "id" SERIAL NOT NULL,
    "workspace_id" INTEGER NOT NULL,
    "board_id" INTEGER,
    "url" VARCHAR(2048) NOT NULL,
    "description" VARCHAR(200) NOT NULL DEFAULT '',
    "events" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "secret_salt" VARCHAR(64) NOT NULL,
    "failure_count" INTEGER NOT NULL DEFAULT 0,
    "disabled_reason" VARCHAR(16),
    "created_by" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "webhook_deliveries" (
    "id" BIGSERIAL NOT NULL,
    "endpoint_id" INTEGER NOT NULL,
    "workspace_id" INTEGER NOT NULL,
    "event_id" VARCHAR(40) NOT NULL,
    "event_type" VARCHAR(24) NOT NULL,
    "event" JSONB NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'pending',
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "status_code" SMALLINT,
    "error" VARCHAR(24),
    "duration_ms" INTEGER,
    "attempted_at" TIMESTAMPTZ(3),
    "next_attempt_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "webhook_drain_slots" (
    "slot" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_drain_slots_pkey" PRIMARY KEY ("slot")
);

CREATE INDEX "webhook_endpoints_workspace_id_id_idx" ON "webhook_endpoints"("workspace_id", "id");

CREATE INDEX "webhook_endpoints_board_id_idx" ON "webhook_endpoints"("board_id");

CREATE INDEX "webhook_endpoints_created_by_idx" ON "webhook_endpoints"("created_by");

CREATE INDEX "webhook_deliveries_endpoint_id_id_idx" ON "webhook_deliveries"("endpoint_id", "id" DESC);

CREATE INDEX "webhook_deliveries_next_attempt_at_idx" ON "webhook_deliveries"("next_attempt_at");

CREATE INDEX "webhook_deliveries_created_at_idx" ON "webhook_deliveries"("created_at");

CREATE UNIQUE INDEX "webhook_deliveries_endpoint_id_event_id_key" ON "webhook_deliveries"("endpoint_id", "event_id");

CREATE INDEX "webhook_drain_slots_created_at_idx" ON "webhook_drain_slots"("created_at");

ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_board_id_fkey" FOREIGN KEY ("board_id") REFERENCES "boards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_endpoint_id_fkey" FOREIGN KEY ("endpoint_id") REFERENCES "webhook_endpoints"("id") ON DELETE CASCADE ON UPDATE CASCADE;


COMMIT;
