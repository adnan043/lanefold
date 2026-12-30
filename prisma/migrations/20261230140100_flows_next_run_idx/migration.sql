-- The hourly job's read of due schedules: trigger_kind = 'schedule' AND next_run_at <= now, by next_run_at then id.
-- CONCURRENTLY, alone in its migration (docs/agent/database.md › Indexes).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "flows_trigger_kind_next_run_at_id_idx" ON "flows" ("trigger_kind", "next_run_at", "id");
