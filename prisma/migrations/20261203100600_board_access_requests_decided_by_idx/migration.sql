-- Audit DATA-1: deleting a user sets decided_by to NULL on the access requests they decided, which led no index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "board_access_requests_decided_by_idx" ON "board_access_requests" ("decided_by");
