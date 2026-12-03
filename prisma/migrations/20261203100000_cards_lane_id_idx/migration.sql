-- Audit DATA-1: deleting a lane (a board, a workspace, an Inbox, an account) cascades to its cards by lane_id, which led
-- no index: every deleted lane scanned the whole cards table.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "cards_lane_id_idx" ON "cards" ("lane_id");
