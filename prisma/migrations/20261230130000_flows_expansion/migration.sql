-- Flows expansion (roadmap item 11, docs/product/features/flows-expansion.md). Expand only: one nullable column and a
-- wider trigger-kind check on the small `flows` table (at most 30 rows per board), and three new tables; nothing existing changes meaning, safe for
-- the previous version of the code.
--   flows.sweep_at      heartbeat of a running board-button or schedule sweep (resume_after is its cursor)
--   flow_runs           the run log: ids and codes only, the last 50 per flow, 30 days
--   flow_email_sends    the email action's hourly cap: one email per person per flow per card per hour
--   flow_email_days     the email action's daily cap per workspace
BEGIN;

ALTER TABLE "flows" ADD COLUMN "sweep_at" TIMESTAMPTZ(3);

-- The new trigger kinds (src/server/flows/config.ts TRIGGER_KINDS). `flows` is small (at most 30 rows per board), so the
-- check is replaced in place; the old code only ever writes the first three kinds, which stay allowed.
ALTER TABLE "flows" DROP CONSTRAINT IF EXISTS "flows_trigger_kind_check";
ALTER TABLE "flows" ADD CONSTRAINT "flows_trigger_kind_check" CHECK ("trigger_kind" IN (
    'card_created', 'card_moved', 'daily_due', 'card_completed', 'label_added', 'member_added', 'comment_posted', 'due_set',
    'checklist_done', 'card_archived', 'card_button', 'board_button', 'schedule'));

CREATE TABLE "flow_runs" (
    "id" BIGSERIAL NOT NULL,
    "workspace_id" INTEGER NOT NULL,
    "board_id" INTEGER NOT NULL,
    "flow_id" INTEGER NOT NULL,
    "card_id" INTEGER,
    "status" VARCHAR(8) NOT NULL,
    "reason" VARCHAR(16),
    "actions_done" SMALLINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "flow_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "flow_runs_status_check" CHECK ("status" IN ('ok', 'skipped', 'failed', 'limit'))
);

CREATE TABLE "flow_email_sends" (
    "flow_id" INTEGER NOT NULL,
    "card_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "hour" INTEGER NOT NULL,
    "workspace_id" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "flow_email_sends_pkey" PRIMARY KEY ("flow_id", "card_id", "user_id", "hour")
);

CREATE TABLE "flow_email_days" (
    "workspace_id" INTEGER NOT NULL,
    "day" DATE NOT NULL,
    "sent" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "flow_email_days_pkey" PRIMARY KEY ("workspace_id", "day")
);

CREATE INDEX "flow_runs_workspace_id_flow_id_id_idx" ON "flow_runs"("workspace_id", "flow_id", "id");

CREATE INDEX "flow_runs_flow_id_idx" ON "flow_runs"("flow_id");

CREATE INDEX "flow_runs_created_at_idx" ON "flow_runs"("created_at");

CREATE INDEX "flow_email_sends_created_at_idx" ON "flow_email_sends"("created_at");

CREATE INDEX "flow_email_sends_user_id_idx" ON "flow_email_sends"("user_id");

CREATE INDEX "flow_email_days_day_idx" ON "flow_email_days"("day");

ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_flow_id_fkey" FOREIGN KEY ("flow_id") REFERENCES "flows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "flow_email_sends" ADD CONSTRAINT "flow_email_sends_flow_id_fkey" FOREIGN KEY ("flow_id") REFERENCES "flows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "flow_email_sends" ADD CONSTRAINT "flow_email_sends_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "flow_email_days" ADD CONSTRAINT "flow_email_days_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
