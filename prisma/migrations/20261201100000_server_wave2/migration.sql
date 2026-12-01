-- Wave-2 server fixes. Expand only, data kept: nothing is dropped.
--   PRIV-3  invite-email cap index by recipient; email_suppressions ("don't email me again", bounces, complaints)
--   OPS-6   digests.emailed_at: a digest email that failed is sent again by the next run, never twice
--   DATA-9  digests.card_ids int[] -> jsonb (the platform driver mishandles Prisma scalar lists); values kept
--   MAP-13  partial index for the grace sweep and the grace-days update
--   API-7   comments.client_id: a repeated comment POST returns the same row
BEGIN;

CREATE INDEX "workspace_invites_email_hash_email_queued_at_idx" ON "workspace_invites"("email_hash", "email_queued_at");

CREATE TABLE "email_suppressions" (
    "email_hash" VARCHAR(64) NOT NULL,
    "reason" VARCHAR(16) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_suppressions_pkey" PRIMARY KEY ("email_hash"),
    CONSTRAINT "email_suppressions_reason_check" CHECK ("reason" IN ('unsubscribed', 'bounced', 'complained'))
);

ALTER TABLE "digests" ALTER COLUMN "card_ids" TYPE JSONB USING to_jsonb("card_ids");
ALTER TABLE "digests" ADD COLUMN "emailed_at" TIMESTAMPTZ(3);
-- Digests made before this change: their email was tried then; never send them again.
UPDATE "digests" SET "emailed_at" = CURRENT_TIMESTAMP WHERE "emailed_at" IS NULL;
-- Only the few rows still to send (the retry read at the start of each run).
CREATE INDEX "digests_unsent_idx" ON "digests"("notification_id") WHERE "emailed_at" IS NULL;

CREATE INDEX "workspaces_grace_until_idx" ON "workspaces"("grace_until") WHERE "grace_until" IS NOT NULL;

ALTER TABLE "comments" ADD COLUMN "client_id" VARCHAR(64);
CREATE UNIQUE INDEX "comments_card_id_client_id_key" ON "comments"("card_id", "client_id");

COMMIT;
