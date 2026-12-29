-- Flow metrics (src/server/flow-metrics.ts, roadmap item 17): one board's list and archive changes inside a window
-- (`created_at >= window start`). Without it the statement reads every activity row of the workspace and filters.
-- Partial on exactly the query's kinds, so it holds only those rows. The predicate must stay identical to the query.
-- CONCURRENTLY, alone, no BEGIN (database.md: activity is a big live table).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "activity_board_flow_idx" ON "activity" ("workspace_id", "board_id", "created_at") WHERE "kind" IN ('card.moved', 'card.archived', 'card.restored') AND "card_id" IS NOT NULL;
