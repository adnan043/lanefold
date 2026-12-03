-- Audit DATA-1: deleting a card cascades to its checklists by card_id, which led no index: every deleted card scanned
-- the whole checklists table.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "checklists_card_id_idx" ON "checklists" ("card_id");
