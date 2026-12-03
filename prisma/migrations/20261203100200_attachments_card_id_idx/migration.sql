-- Audit DATA-1: deleting a card cascades to its attachments by card_id, which led no index: every deleted card scanned
-- the whole attachments table.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "attachments_card_id_idx" ON "attachments" ("card_id");
