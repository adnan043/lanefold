-- attachments_unsent_idx again, without `message_id` (dropped with chat in 20261225100000_drop_chat): files on no card
-- (a board photo picked and not applied, the tab lost) by uploader and age, for the daily sweep (jobs/sweeps.ts).
-- Only the few rows in flight are in it. CONCURRENTLY, alone in its migration (docs/agent/database.md › Indexes).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "attachments_unsent_idx" ON "attachments"("uploaded_by", "created_at")
  WHERE "card_id" IS NULL AND "file_id" IS NOT NULL;
