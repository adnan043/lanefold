-- Audit DATA-1: deleting a board cascades to its custom fields by board_id, which led no index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "custom_fields_board_id_idx" ON "custom_fields" ("board_id");
