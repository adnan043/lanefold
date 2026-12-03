-- Audit DATA-1: deleting a board cascades to its labels by board_id, which led no index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "labels_board_id_idx" ON "labels" ("board_id");
