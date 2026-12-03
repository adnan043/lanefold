-- Audit DATA-1: deleting a custom field cascades to its options by field_id, which led no index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "custom_field_options_field_id_idx" ON "custom_field_options" ("field_id");
